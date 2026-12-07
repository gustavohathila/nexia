import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "../src/config.js";
import { openDb, closeDb, resolveDbPath, defaultDbPath } from "../src/services/agenda/db.js";
import * as store from "../src/services/agenda/store.js";

/**
 * Testes da camada de domínio da agenda interna — Fase 6.
 * 100% offline: SQLite em arquivo temporário (AGENDA_DB_FILE), nenhuma rede.
 *
 * Cobre: criação, consulta, busca, edição, exclusão, persistência após
 * reinício, datas relativas/fuso, horários inválidos, conflitos, ordenação,
 * atrasados, concluído × pendente e ids únicos.
 */

let TMP_DIR = null;
let savedDbFile = null;

before(() => {
  savedDbFile = config.agenda.dbFile;
  TMP_DIR = mkdtempSync(path.join(os.tmpdir(), "jarvis-agenda-"));
  config.agenda.dbFile = path.join(TMP_DIR, "agenda.db");
  openDb(config.agenda.dbFile);
});

after(() => {
  closeDb();
  config.agenda.dbFile = savedDbFile;
  if (TMP_DIR) rmSync(TMP_DIR, { recursive: true, force: true });
});

beforeEach(() => {
  // Banco limpo por teste (mesmo arquivo: garante que o schema persiste).
  const db = openDb();
  db.exec("DELETE FROM events;");
});

/** Evento mínimo válido. */
function ev(overrides = {}) {
  return {
    title: "Reunião de planejamento",
    day: "2026-11-10",
    startTime: "14:00",
    endTime: "15:00",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Criação e validação
// ---------------------------------------------------------------------------

test("createEvent: cria com id único e devolve evento normalizado", () => {
  // Relógio fixo: o evento é 10/11 14:00; sem fixar o "now", um passe de
  // calendário tornaria o evento passado e mudaria `overdue`.
  const { event, conflicts } = store.createEvent(ev(), { now: Date.UTC(2026, 10, 10, 15, 0, 0) });
  assert.ok(event.id && /^[A-Za-z0-9_-]+$/.test(event.id));
  assert.equal(event.day, "2026-11-10");
  assert.equal(event.startTime, "14:00");
  assert.equal(event.status, "pendente");
  assert.equal(event.done, false);
  assert.equal(event.overdue, false);
  assert.equal(event.category, "geral");
  assert.equal(event.priority, "media");
  assert.equal(conflicts.length, 0);
  assert.ok(event.dayLabel, "dayLabel deve vir preenchido");
});

test("createEvent: dois eventos nunca compartilham id", () => {
  const a = store.createEvent(ev()).event;
  const b = store.createEvent(ev({ title: "Outra reunião" })).event;
  assert.notEqual(a.id, b.id);
});

test("createEvent: horário inicial ausente em evento datado → erro", () => {
  assert.throws(
    () => store.createEvent({ title: "Sem hora", day: "2026-11-10", allDay: false }),
    (err) => err.code === "AGENDA_BAD_REQUEST"
  );
});

test("createEvent: horário final antes do inicial → erro", () => {
  assert.throws(
    () => store.createEvent(ev({ startTime: "15:00", endTime: "14:00" })),
    (err) => err.code === "AGENDA_BAD_REQUEST" && /final/.test(err.message)
  );
});

test("createEvent: horário inválido (25:00, 14:75, lixo) → erro", () => {
  for (const bad of ["25:00", "14:75", "abc", "14h"]) {
    assert.throws(
      () => store.createEvent(ev({ startTime: bad })),
      (err) => err.code === "AGENDA_BAD_REQUEST",
      `startTime=${bad} deveria ser recusado`
    );
  }
});

test("createEvent: data inválida (2026-02-31, formato errado) → erro", () => {
  for (const bad of ["2026-02-31", "10/11/2026", "2026-13-01", "ontem"]) {
    assert.throws(
      () => store.createEvent(ev({ day: bad })),
      (err) => err.code === "AGENDA_BAD_REQUEST",
      `day=${bad} deveria ser recusado`
    );
  }
});

test("createEvent: categoria/prioridade fora da lista → erro", () => {
  assert.throws(
    () => store.createEvent(ev({ category: "hackeado" })),
    (err) => err.code === "AGENDA_BAD_REQUEST"
  );
  assert.throws(
    () => store.createEvent(ev({ priority: "urgente" })),
    (err) => err.code === "AGENDA_BAD_REQUEST"
  );
});

test("createEvent: dia inteiro não aceita horário", () => {
  assert.throws(
    () => store.createEvent(ev({ allDay: true, startTime: "14:00" })),
    (err) => err.code === "AGENDA_BAD_REQUEST"
  );
  const { event } = store.createEvent({
    title: "Aniversário da Ana",
    day: "2026-11-12",
    allDay: true,
    startTime: null,
    endTime: null,
  });
  assert.equal(event.allDay, true);
  assert.equal(event.startTime, null);
});

test("createEvent: título longo demais → erro", () => {
  assert.throws(
    () => store.createEvent(ev({ title: "x".repeat(200) })),
    (err) => err.code === "AGENDA_BAD_REQUEST"
  );
});

// ---------------------------------------------------------------------------
// Consulta, busca e ordenação
// ---------------------------------------------------------------------------

test("listEvents: janela por dia devolve só aquele dia", () => {
  store.createEvent(ev({ title: "Amanhã", day: "2026-11-11" }));
  store.createEvent(ev({ title: "Hoje", day: "2026-11-10" }));
  const list = store.listEvents({ from: "2026-11-10", to: "2026-11-10" });
  assert.equal(list.length, 1);
  assert.equal(list[0].title, "Hoje");
});

test("listEvents: busca por título é case/acentos-insensitive (LIKE)", () => {
  store.createEvent(ev({ title: "Reunião com o João" }));
  store.createEvent(ev({ title: "Consulta ao médico", day: "2026-11-11" }));
  const byTitle = store.listEvents({ q: "reuniao" });
  assert.equal(byTitle.length, 1);
  assert.match(byTitle[0].title, /Reunião/);
  const byNone = store.listEvents({ q: "inexistente-xyz" });
  assert.equal(byNone.length, 0);
});

test("listEvents: busca casa em descrição e local", () => {
  store.createEvent(ev({ description: "Trazer o relatório anual", location: "Sala 3" }));
  assert.equal(store.listEvents({ q: "relatorio" }).length, 1);
  assert.equal(store.listEvents({ q: "sala 3" }).length, 1);
});

test("listEvents: ordenação é cronológica (dia e horário)", () => {
  store.createEvent(ev({ title: "Tarde", day: "2026-11-10", startTime: "15:00", endTime: "16:00" }));
  store.createEvent(ev({ title: "Manhã", day: "2026-11-10", startTime: "09:00", endTime: "10:00" }));
  store.createEvent(ev({ title: "Amanhã", day: "2026-11-11", startTime: "08:00", endTime: "09:00" }));
  const list = store.listEvents({ from: "2026-11-10", to: "2026-11-11" });
  assert.deepEqual(
    list.map((e) => e.title),
    ["Manhã", "Tarde", "Amanhã"]
  );
});

test("listEvents: filtro por status (pendente × concluído)", () => {
  const a = store.createEvent(ev({ title: "Feito" })).event;
  store.createEvent(ev({ title: "Pendente", day: "2026-11-11" }));
  store.setStatus(a.id, "concluido");
  assert.equal(store.listEvents({ status: "concluido" }).length, 1);
  assert.equal(store.listEvents({ status: "pendente" }).length, 1);
});

test("listEvents: filtro upcoming esconde concluídos", () => {
  const a = store.createEvent(ev()).event;
  store.setStatus(a.id, "concluido");
  store.createEvent(ev({ title: "Depois", day: "2026-11-11" }));
  const upcoming = store.listEvents({ from: "2026-11-10", upcoming: true });
  assert.equal(upcoming.length, 1);
  assert.equal(upcoming[0].title, "Depois");
});

test("listEvents: filtro por categoria", () => {
  store.createEvent(ev({ category: "trabalho" }));
  store.createEvent(ev({ title: "Academia", category: "saude", day: "2026-11-11" }));
  assert.equal(store.listEvents({ category: "trabalho" }).length, 1);
  assert.equal(store.listEvents({ category: "saude" }).length, 1);
});

test("listEvents: janela vazia devolve lista vazia (nunca inventa)", () => {
  assert.deepEqual(store.listEvents({ from: "2030-01-01", to: "2030-01-02" }), []);
});

// ---------------------------------------------------------------------------
// Edição e exclusão
// ---------------------------------------------------------------------------

test("updateEvent: patch parcial mantém os demais campos", () => {
  const { event } = store.createEvent(ev({ description: "Original", location: "Sala 1" }));
  const { event: updated } = store.updateEvent(event.id, { startTime: "16:00", endTime: "17:00" });
  assert.equal(updated.startTime, "16:00");
  assert.equal(updated.endTime, "17:00");
  assert.equal(updated.description, "Original");
  assert.equal(updated.location, "Sala 1");
  assert.equal(updated.title, event.title);
});

test("updateEvent: mover para horário inválido → erro e nada muda", () => {
  const { event } = store.createEvent(ev());
  assert.throws(
    () => store.updateEvent(event.id, { startTime: "99:00" }),
    (err) => err.code === "AGENDA_BAD_REQUEST"
  );
  assert.equal(store.getEvent(event.id).startTime, "14:00");
});

test("updateEvent: id inexistente → 404 AGENDA_NOT_FOUND", () => {
  assert.throws(
    () => store.updateEvent("nao-existe", { title: "X" }),
    (err) => err.code === "AGENDA_NOT_FOUND" && err.status === 404
  );
});

test("deleteEvent: remove e devolve o evento que era", () => {
  const { event } = store.createEvent(ev());
  const removed = store.deleteEvent(event.id);
  assert.equal(removed.id, event.id);
  assert.equal(store.getEvent(event.id), null);
});

test("deleteEvent: id inexistente → 404", () => {
  assert.throws(
    () => store.deleteEvent("nao-existe"),
    (err) => err.code === "AGENDA_NOT_FOUND"
  );
});

test("setStatus: só aceita status da lista", () => {
  const { event } = store.createEvent(ev());
  assert.throws(
    () => store.setStatus(event.id, "cancelado"),
    (err) => err.code === "AGENDA_BAD_REQUEST"
  );
  const { event: done } = store.setStatus(event.id, "concluido");
  assert.equal(done.done, true);
});

// ---------------------------------------------------------------------------
// Persistência (reinício do processo = novo openDb no mesmo arquivo)
// ---------------------------------------------------------------------------

test("persistência: eventos sobrevivem a closeDb + openDb (reinício)", () => {
  const { event } = store.createEvent(
    ev({ title: "Sobrevive ao reinício", description: "dados importantes" })
  );
  closeDb();
  openDb(config.agenda.dbFile); // mesmo caminho = nova "sessão"
  const found = store.getEvent(event.id);
  assert.ok(found, "evento deve persistir após reinício do banco");
  assert.equal(found.title, "Sobrevive ao reinício");
  assert.equal(found.description, "dados importantes");
  assert.equal(found.day, "2026-11-10");
  assert.equal(found.startTime, "14:00");
});

// ---------------------------------------------------------------------------
// Fuso e datas relativas (America/Fortaleza, sem deslocamento UTC)
// ---------------------------------------------------------------------------

test("timezone: eventos às 20:00 de amanhã permanecem em amanhã", () => {
  // Fixa "agora" em 2026-11-10 21:00 local (Fortaleza).
  const now = Date.UTC(2026, 10, 11, 0, 0, 0); // 2026-11-10 21:00 em -03:00
  const today = store.listEvents({ from: "2026-11-10", to: "2026-11-10" });
  assert.ok(Array.isArray(today));
  const { event } = store.createEvent(
    ev({ title: "Jantar", day: "2026-11-11", startTime: "20:00", endTime: "21:00" })
  );
  // Sem passar por UTC: a data civil é exatamente a gravada.
  assert.equal(event.day, "2026-11-11");
  const tomorrow = store.listEvents(
    { from: "2026-11-11", to: "2026-11-11" },
    { now }
  );
  assert.equal(tomorrow.length, 1);
  assert.equal(tomorrow[0].startTime, "20:00");
});

test("timezone: dayLabel usa America/Fortaleza (sem virar outro dia)", () => {
  const { event } = store.createEvent(ev({ day: "2026-12-25" }));
  // 25/12/2026 é uma sexta-feira; dayLabel devolve dd/mm/aaaa.
  assert.equal(event.dayLabel, "25/12/2026");
});

test("atrasado: evento pendente no passado fica overdue; futuro não", () => {
  const now = Date.UTC(2026, 10, 10, 15, 0, 0); // 2026-11-10 12:00 local
  const past = store.createEvent(
    ev({ title: "Atrasado", day: "2026-11-09", startTime: "10:00", endTime: "11:00" })
  ).event;
  const future = store.createEvent(
    ev({ title: "Futuro", day: "2026-11-10", startTime: "18:00", endTime: "19:00" })
  ).event;
  const pastList = store.listEvents({ from: "2026-11-09", to: "2026-11-10" }, { now });
  const foundPast = pastList.find((e) => e.id === past.id);
  const foundFuture = pastList.find((e) => e.id === future.id);
  assert.equal(foundPast.overdue, true, "evento passado pendente deve ser atrasado");
  assert.equal(foundFuture.overdue, false, "evento de hoje à noite não é atrasado");
  // Concluído nunca é atrasado.
  store.setStatus(past.id, "concluido");
  const after = store.getEvent(past.id, { now });
  assert.equal(after.overdue, false);
  assert.equal(after.done, true);
});

test("atrasado: evento de dia inteiro de hoje só vira atrasado no dia seguinte", () => {
  const now = Date.UTC(2026, 10, 10, 23, 0, 0); // 2026-11-10 20:00 local
  const today = store
    .createEvent(ev({ title: "Dia todo", day: "2026-11-10", allDay: true, startTime: null, endTime: null }))
    .event;
  const found = store.getEvent(today.id, { now });
  assert.equal(found.overdue, false, "dia inteiro de hoje ainda não é atrasado");
  const nextDay = store.getEvent(today.id, { now: Date.UTC(2026, 10, 11, 4, 0, 0) });
  assert.equal(nextDay.overdue, true, "dia inteiro vira atrasado depois do dia");
});

// ---------------------------------------------------------------------------
// Conflitos
// ---------------------------------------------------------------------------

test("conflitos: criação sobre horário ocupado devolve conflito no card", () => {
  store.createEvent(ev({ title: "Original", startTime: "14:00", endTime: "15:00" }));
  const { conflicts } = store.createEvent(
    ev({ title: "Conflitante", startTime: "14:30", endTime: "15:30" })
  );
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].title, "Original");
});

test("conflitos: horários que não se sobrepõem não conflitam", () => {
  store.createEvent(ev({ title: "Manhã", startTime: "09:00", endTime: "10:00" }));
  const { conflicts } = store.createEvent(
    ev({ title: "Meio-dia", startTime: "10:00", endTime: "11:00" })
  );
  assert.equal(conflicts.length, 0);
});

test("conflitos: eventos de dias diferentes nunca conflitam", () => {
  store.createEvent(ev({ title: "Segunda", day: "2026-11-10", startTime: "14:00", endTime: "15:00" }));
  const { conflicts } = store.createEvent(
    ev({ title: "Terça", day: "2026-11-11", startTime: "14:00", endTime: "15:00" })
  );
  assert.equal(conflicts.length, 0);
});

test("conflitos: dia inteiro conflita apenas com outro dia inteiro no mesmo dia", () => {
  store.createEvent(
    ev({ title: "Feriado", day: "2026-11-15", allDay: true, startTime: null, endTime: null })
  );
  const { conflicts } = store.createEvent(
    ev({ title: "Outro todo-dia", day: "2026-11-15", allDay: true, startTime: null, endTime: null })
  );
  assert.equal(conflicts.length, 1);
  const { conflicts: timed } = store.createEvent(
    ev({ title: "Com hora", day: "2026-11-15", startTime: "10:00", endTime: "11:00" })
  );
  assert.equal(timed.length, 0, "evento com hora não conflita com dia inteiro");
});

test("conflitos: updateEvent detecta conflito com o novo horário", () => {
  const a = store.createEvent(ev({ title: "A", day: "2026-11-20", startTime: "10:00", endTime: "11:00" })).event;
  store.createEvent(ev({ title: "B", day: "2026-11-20", startTime: "14:00", endTime: "15:00" }));
  const { conflicts } = store.updateEvent(a.id, { startTime: "14:30", endTime: "15:30" });
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].title, "B");
});

// ---------------------------------------------------------------------------
// Estatísticas
// ---------------------------------------------------------------------------

test("agendaStats: conta pendentes, concluídos, hoje e conflitos", () => {
  const now = Date.UTC(2026, 10, 10, 12, 0, 0);
  const a = store.createEvent(ev({ title: "Hoje A", day: "2026-11-10", startTime: "14:00", endTime: "15:00" })).event;
  store.createEvent(ev({ title: "Hoje B (conflito)", day: "2026-11-10", startTime: "14:30", endTime: "15:30" }));
  store.createEvent(ev({ title: "Amanhã", day: "2026-11-11" }));
  store.setStatus(a.id, "concluido");

  const stats = store.agendaStats({ now });
  assert.equal(stats.today, 2);
  assert.equal(stats.done, 1);
  assert.equal(stats.pending, 2);
  assert.equal(stats.conflicts, 1);
});

test("whenLabel: formata dia inteiro e horário", () => {
  const timed = store.createEvent(ev()).event;
  const allDay = store.createEvent(
    ev({ title: "Feriado", day: "2026-11-15", allDay: true, startTime: null, endTime: null })
  ).event;
  assert.match(store.whenLabel(timed), /14:00/);
  assert.match(store.whenLabel(allDay), /dia inteiro/);
});

// ---------------------------------------------------------------------------
// Caminho do banco
// ---------------------------------------------------------------------------

test("resolveDbPath: usa AGENDA_DB_FILE quando definido; padrão fora do repo", () => {
  assert.equal(resolveDbPath(), config.agenda.dbFile);
  const previous = config.agenda.dbFile;
  config.agenda.dbFile = "";
  const def = defaultDbPath();
  assert.ok(!def.includes("PROJETO-IA"), "banco padrão fica fora do repositório");
  assert.match(def, /agenda\.db$/);
  config.agenda.dbFile = previous;
});
