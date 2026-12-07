import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "../src/config.js";
import { openDb, closeDb } from "../src/services/agenda/db.js";
import { resetPendingOps } from "../src/services/pending.js";
import { seedDemoEvents, DEMO_EVENTS } from "../src/services/agenda/seed.js";
import { resolveAgendaContext } from "../src/services/agenda/agendaContext.js";
import * as store from "../src/services/agenda/store.js";

/**
 * Testes do seed de demonstração FEPROTEC + as 7 perguntas-exemplo — Fase 6.
 * 100% offline: SQLite em arquivo temporário, relógio fixo, sem rede.
 *
 * Cobre: os 4 eventos exatos, idempotência (2 execuções), não-interferência
 * com eventos pré-existentes, persistência após "reinício" do backend, as 7
 * perguntas respondendo com dados REAIS do SQLite (não texto fixo), separação
 * dos dois compromissos do dia 18 e compatibilidade com America/Fortaleza.
 */

let TMP_DIR = null;
let savedDbFile = null;
let savedEnabled = null;

// 11/11/2026 12:00 em America/Fortaleza (UTC-03:00) — antes da FEPROTEC.
const NOW = Date.UTC(2026, 10, 11, 15, 0, 0);

const EXPECTED = [
  { title: "FEPROTEC", day: "2026-11-17", startTime: "13:00", endTime: "17:00" },
  { title: "FEPROTEC - DIA 2", day: "2026-11-18", startTime: "08:00", endTime: "11:00" },
  { title: "FEPROTEC - DIA 2", day: "2026-11-18", startTime: "13:00", endTime: "17:00" },
  { title: "FEPROTEC - DIA 3", day: "2026-11-19", startTime: "08:00", endTime: "11:00" },
];

before(() => {
  savedDbFile = config.agenda.dbFile;
  savedEnabled = config.agenda.enabled;
  TMP_DIR = mkdtempSync(path.join(os.tmpdir(), "jarvis-agenda-seed-"));
  config.agenda.dbFile = path.join(TMP_DIR, "agenda.db");
  config.agenda.enabled = true;
  openDb(config.agenda.dbFile);
});

after(() => {
  closeDb();
  config.agenda.dbFile = savedDbFile;
  config.agenda.enabled = savedEnabled;
  if (TMP_DIR) rmSync(TMP_DIR, { recursive: true, force: true });
});

beforeEach(() => {
  openDb().exec("DELETE FROM events;");
  resetPendingOps();
});

// ---------------------------------------------------------------------------
// Seed: os 4 eventos exatos, idempotência e não-interferência
// ---------------------------------------------------------------------------

test("seed: cria exatamente os 4 eventos FEPROTEC com os dados especificados", () => {
  const result = seedDemoEvents({ now: NOW });
  assert.equal(result.created, 4);
  assert.equal(result.total, 4);

  const events = store.listEvents({}, { now: NOW });
  assert.equal(events.length, 4, "exatamente 4 compromissos");

  for (const want of EXPECTED) {
    const found = events.find(
      (e) => e.title === want.title && e.day === want.day && e.startTime === want.startTime
    );
    assert.ok(found, `evento ${want.title} · ${want.day} · ${want.startTime}`);
    assert.equal(found.endTime, want.endTime);
    assert.equal(found.status, "pendente", "status padrão da agenda");
    assert.equal(found.done, false);
    assert.equal(found.overdue, false, "FEPROTEC ainda não aconteceu em 11/11");
    assert.equal(found.allDay, false);
    assert.ok(!found.location, "nenhum local inventado");
    assert.ok(!found.description, "nenhuma descrição inventada");
    assert.equal(found.category, "geral");
    assert.match(found.day, /^\d{4}-\d{2}-\d{2}$/, "dia civil YYYY-MM-DD");
  }

  // Ordem cronológica (dia 18: manhã antes da tarde).
  assert.deepEqual(
    events.map((e) => [e.day, e.startTime]),
    [
      ["2026-11-17", "13:00"],
      ["2026-11-18", "08:00"],
      ["2026-11-18", "13:00"],
      ["2026-11-19", "08:00"],
    ]
  );
  assert.equal(DEMO_EVENTS.length, 4, "constante do módulo também tem 4");
});

test("seed: idempotente — 2ª e 3ª execuções não duplicam nada", () => {
  assert.equal(seedDemoEvents({ now: NOW }).created, 4);

  const second = seedDemoEvents({ now: NOW });
  assert.equal(second.created, 0, "nada a inserir na 2ª execução");
  assert.equal(second.existing, 4);

  const third = seedDemoEvents({ now: NOW });
  assert.equal(third.created, 0);

  assert.equal(store.listEvents({}, { now: NOW }).length, 4, "continua com 4 eventos");
});

test("seed: não apaga nem modifica eventos pré-existentes do usuário", () => {
  const { event: mine } = store.createEvent(
    { title: "Minha reunião", day: "2026-11-10", startTime: "09:00", endTime: "10:00" },
    { now: NOW }
  );

  const result = seedDemoEvents({ now: NOW });
  assert.equal(result.created, 4);

  const all = store.listEvents({}, { now: NOW });
  assert.equal(all.length, 5, "1 do usuário + 4 do seed");

  const kept = store.getEvent(mine.id, { now: NOW });
  assert.ok(kept, "evento do usuário continua no banco");
  assert.equal(kept.title, "Minha reunião");
  assert.equal(kept.day, "2026-11-10");
  assert.equal(kept.startTime, "09:00");
  assert.equal(kept.status, "pendente");
});

test("seed: evento já existente com mesmo título/dia/início é pulado", () => {
  store.createEvent(
    { title: "FEPROTEC", day: "2026-11-17", startTime: "13:00", endTime: "17:00" },
    { now: NOW }
  );

  const result = seedDemoEvents({ now: NOW });
  assert.equal(result.created, 3, "só os 3 que faltavam");
  assert.equal(store.listEvents({}, { now: NOW }).length, 4, "sem duplicata do que já existia");
});

test("seed: persiste após reinício do backend (closeDb → openDb)", () => {
  seedDemoEvents({ now: NOW });
  closeDb();
  openDb(); // mesmo arquivo: simula novo processo

  const events = store.listEvents({}, { now: NOW });
  assert.equal(events.length, 4, "4 eventos persistidos no SQLite");

  // Reinício de novo: nada é duplicado.
  assert.equal(seedDemoEvents({ now: NOW }).created, 0);
  assert.equal(store.listEvents({}, { now: NOW }).length, 4);
});

// ---------------------------------------------------------------------------
// As 7 perguntas-exemplo: bloco vem do SQLite, nunca de texto fixo
// ---------------------------------------------------------------------------

async function ask(question) {
  const { block, operation } = await resolveAgendaContext(question, { now: NOW });
  assert.equal(operation, null, `${question} → leitura, sem operação pendente`);
  assert.match(block, /\[DADOS DA AGENDA INTERNA FORNECIDOS PELO BACKEND/, question);
  assert.ok(!block.includes("[AGENDA INDISPONÍVEL]"), question);
  assert.ok(!block.includes("Nenhum compromisso encontrado"), `${question} não pode ser "nenhum"`);
  return block;
}

test("perguntas: as 7 consultam os dados reais do SQLite (sem resposta fixa)", async () => {
  seedDemoEvents({ now: NOW });

  const questions = [
    "Quais são meus compromissos de novembro?",
    "O que tenho no dia 17?",
    "O que tenho no dia 18?",
    "Tenho algum compromisso no dia 19?",
    "Quais são os horários da FEPROTEC?",
    "Estou livre na manhã do dia 17?",
    "Quando termina a FEPROTEC?",
  ];
  for (const question of questions) await ask(question);

  // Prova de que é dado real (e não texto gravado): remover um evento do
  // banco muda imediatamente a resposta da consulta.
  const day18 = store.listEvents({ from: "2026-11-18", to: "2026-11-18" }, { now: NOW });
  assert.equal(day18.length, 2);
  store.deleteEvent(day18[0].id, { now: NOW });

  const afterDelete = await resolveAgendaContext("O que tenho no dia 18?", { now: NOW });
  assert.match(afterDelete.block, /Compromissos \(1\)/, "resposta reflete o banco, não um fixo");
});

test("pergunta 1: 'compromissos de novembro' → os 4 eventos do mês", async () => {
  seedDemoEvents({ now: NOW });
  const block = await ask("Quais são meus compromissos de novembro?");
  assert.match(block, /Consulta: período=novembro de 2026/);
  assert.match(block, /Compromissos \(4\)/);
  assert.match(block, /17\/11\/2026 13:00–17:00 \| FEPROTEC \| id:/);
  assert.match(block, /18\/11\/2026 08:00–11:00 \| FEPROTEC - DIA 2 \| id:/);
  assert.match(block, /18\/11\/2026 13:00–17:00 \| FEPROTEC - DIA 2 \| id:/);
  assert.match(block, /19\/11\/2026 08:00–11:00 \| FEPROTEC - DIA 3 \| id:/);
});

test("pergunta 2: 'o que tenho no dia 17' → só o compromisso do dia 17", async () => {
  seedDemoEvents({ now: NOW });
  const block = await ask("O que tenho no dia 17?");
  assert.match(block, /Consulta: período=dia 17/);
  assert.match(block, /Compromissos \(1\)/);
  assert.match(block, /17\/11\/2026 13:00–17:00 \| FEPROTEC \| id:/);
  assert.ok(!block.includes("DIA 2"), "dia 18 não pode vazar");
  assert.ok(!block.includes("DIA 3"), "dia 19 não pode vazar");
});

test("pergunta 3: 'o que tenho no dia 18' → os 2 compromissos separados", async () => {
  seedDemoEvents({ now: NOW });
  const block = await ask("O que tenho no dia 18?");
  assert.match(block, /Consulta: período=dia 18/);
  assert.match(block, /Compromissos \(2\)/);

  const lines = block.split("\n").filter((line) => line.startsWith("- "));
  assert.equal(lines.length, 2, "duas linhas distintas");
  assert.match(lines[0], /^- 18\/11\/2026 08:00–11:00 \| FEPROTEC - DIA 2 \| id:/);
  assert.match(lines[1], /^- 18\/11\/2026 13:00–17:00 \| FEPROTEC - DIA 2 \| id:/);
  assert.notEqual(lines[0], lines[1], "manhã e tarde como eventos separados");
});

test("pergunta 4: 'algum compromisso no dia 19' → o DIA 3", async () => {
  seedDemoEvents({ now: NOW });
  const block = await ask("Tenho algum compromisso no dia 19?");
  assert.match(block, /Consulta: período=dia 19/);
  assert.match(block, /Compromissos \(1\)/);
  assert.match(block, /19\/11\/2026 08:00–11:00 \| FEPROTEC - DIA 3 \| id:/);
});

test("pergunta 5: 'horários da FEPROTEC' → busca por termo nos 4 eventos", async () => {
  seedDemoEvents({ now: NOW });
  const block = await ask("Quais são os horários da FEPROTEC?");
  assert.match(block, /Consulta: todos os períodos · termo="FEPROTEC"/);
  assert.match(block, /Compromissos \(4\)/);
  assert.match(block, /13:00–17:00/);
  assert.match(block, /08:00–11:00/);
});

test("pergunta 6: 'livre na manhã do dia 17' → só evento da tarde (manhã livre)", async () => {
  seedDemoEvents({ now: NOW });
  const block = await ask("Estou livre na manhã do dia 17?");
  assert.match(block, /Consulta: período=dia 17/);
  assert.match(block, /Compromissos \(1\)/);
  assert.match(block, /17\/11\/2026 13:00–17:00 \| FEPROTEC/);
  assert.ok(!block.includes("08:00–11:00"), "nenhum compromisso de manhã no dia 17");
});

test("pergunta 7: 'quando termina a FEPROTEC' → todos os horários de fim", async () => {
  seedDemoEvents({ now: NOW });
  const block = await ask("Quando termina a FEPROTEC?");
  assert.match(block, /Consulta: todos os períodos · termo="FEPROTEC"/);
  assert.match(block, /Compromissos \(4\)/);
  assert.match(block, /17\/11\/2026 13:00–17:00/);
  assert.match(block, /19\/11\/2026 08:00–11:00/);
  assert.match(block, /17:00/, "fim dos dias 17 e 18");
  assert.match(block, /11:00/, "fim dos dias 18 (manhã) e 19");
});

// ---------------------------------------------------------------------------
// Fuso horário America/Fortaleza
// ---------------------------------------------------------------------------

test("fuso: datas permanecem civis em Fortaleza (sem deslocamento de dia)", async () => {
  seedDemoEvents({ now: NOW });
  const events = store.listEvents({}, { now: NOW });
  for (const event of events) {
    assert.match(event.day, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(event.startTime, /^\d{2}:\d{2}$/);
    assert.match(event.endTime, /^\d{2}:\d{2}$/);
  }
  // dayLabel deriva do dia civil (America/Fortaleza), não de Date(UTC).
  const block = await ask("Quais são meus compromissos de novembro?");
  assert.match(block, /17\/11\/2026/, "rótulo dd/mm/aaaa do dia 17");
  assert.match(block, /19\/11\/2026/, "rótulo dd/mm/aaaa do dia 19");
});
