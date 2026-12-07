import test from "node:test";
import assert from "node:assert/strict";

import {
  OP_STATES,
  OP_STATE_LABEL,
  opState,
  canConfirm,
  canCancel,
  serviceLabel,
  actionLabel,
  detailRows,
  expiresInLabel,
  resultSummary,
  agendaErrorMessage,
  parseIsoDay,
  shortDay,
  dayTitle,
  todayIso,
  addDays,
  eventTimeLabel,
  eventState,
  sortChronological,
  groupByDay,
  dayMarker,
  monthCells,
  monthTitle,
  upcomingEvents,
  eventsOfDay,
  agendaCounts,
} from "../src/components/Agenda/agendaModel.js";

/**
 * Testes da lógica pura da agenda no frontend — Fase 6.
 * 100% offline: nenhum efeito colateral, nenhuma chamada de rede.
 */

// ---------------------------------------------------------------------------
// Operações pendentes: estados, expiração local e ações permitidas
// ---------------------------------------------------------------------------

const NOW = Date.UTC(2026, 10, 10, 15, 0, 0);

function op(overrides = {}) {
  return {
    id: "op-1",
    service: "agenda",
    action: "agenda.create_event",
    title: "Criar compromisso",
    details: [{ label: "Título", value: "Reunião" }],
    status: "pending",
    createdAt: NOW,
    expiresAt: NOW + 300000,
    ...overrides,
  };
}

test("opState: estados conhecidos espelhados; desconhecido vira failed", () => {
  for (const state of OP_STATES) {
    assert.equal(opState(op({ status: state }), NOW), state === "pending" ? "pending" : state);
    assert.ok(OP_STATE_LABEL[state], `rótulo para ${state}`);
  }
  // Estado novo vindo do backend → exige ação humana, nunca confirma.
  assert.equal(opState(op({ status: "qualquer-coisa" })), "failed");
  assert.equal(opState(null), null);
  assert.equal(opState(undefined), null);
});

test("opState: pendente com expiresAt vencido → expired na hora (sem esperar sweep)", () => {
  const stale = op({ expiresAt: NOW - 1 });
  assert.equal(opState(stale, NOW), "expired");
  assert.equal(canConfirm(stale, NOW), false);
  assert.equal(canCancel(stale, NOW), false);
});

test("canConfirm/canCancel: só pending vivo; done/cancelled bloqueados", () => {
  const fresh = op();
  assert.equal(canConfirm(fresh, NOW), true);
  assert.equal(canCancel(fresh, NOW), true);

  for (const status of ["done", "cancelled", "expired", "failed", "executing"]) {
    const blocked = op({ status });
    assert.equal(canConfirm(blocked, NOW), false, `${status} não confirma`);
    assert.equal(canCancel(blocked, NOW), false, `${status} não cancela`);
  }
});

test("serviceLabel/actionLabel: rótulos em pt-BR sem inventar", () => {
  assert.equal(serviceLabel("agenda"), "Agenda");
  assert.equal(serviceLabel(null), "Agenda");
  assert.equal(serviceLabel("  "), "Agenda");
  assert.equal(actionLabel(op()), "Criar compromisso");
  assert.equal(actionLabel(null), "Operação");
  assert.equal(actionLabel({ title: "   ", service: "agenda" }), "Agenda");
});

test("detailRows: trunca valor longo, limita linhas e descarta vazias", () => {
  const rows = detailRows(
    op({
      details: [
        { label: "Título", value: "Reunião" },
        { label: "Descrição", value: "x".repeat(300) },
        { label: "", value: "" }, // descartada
        { label: "Local", value: "Sala 3" },
      ],
    }),
    { max: 2, maxLen: 10 }
  );
  assert.equal(rows.length, 2, "máximo de linhas respeitado");
  assert.equal(rows[0].value, "Reunião");
  assert.equal(rows[1].truncated, true);
  assert.equal(rows[1].value, "xxxxxxxxxx…");
  assert.equal(rows[1].full.length, 300, "texto completo fica no title");
});

test("detailRows: sem details → lista vazia (nunca lança)", () => {
  assert.deepEqual(detailRows(null), []);
  assert.deepEqual(detailRows({}), []);
  assert.deepEqual(detailRows({ details: "lixo" }), []);
});

test("expiresInLabel: restante em mm:ss / s / expirada; inválido → null", () => {
  assert.equal(expiresInLabel(NOW + 90000, NOW), "1:30");
  assert.equal(expiresInLabel(NOW + 45000, NOW), "45s");
  assert.equal(expiresInLabel(NOW, NOW), "expirada");
  assert.equal(expiresInLabel(NOW - 5000, NOW), "expirada");
  assert.equal(expiresInLabel("abc", NOW), null);
});

test("resultSummary: resume o resultado do backend sem inventar", () => {
  assert.equal(resultSummary(null), null);
  assert.equal(resultSummary({}), null);
  assert.equal(
    resultSummary({
      title: "Dentista",
      day: "2026-11-11",
      startTime: "10:00",
      endTime: "11:00",
      allDay: false,
      conflictCount: 2,
    }),
    "Dentista · 2026-11-11 10:00–11:00 · 2 conflito(s) de horário"
  );
  assert.equal(
    resultSummary({ title: "Feriado", day: "2026-12-25", allDay: true }),
    "Feriado · 2026-12-25 (dia inteiro)"
  );
  assert.match(resultSummary({ title: "X", deleted: true }), /excluído/);
  assert.match(resultSummary({ title: "X", status: "concluido" }), /marcado como concluído/);
});

test("agendaErrorMessage: código estável → pt-BR; desconhecido → fallback", () => {
  assert.match(agendaErrorMessage("OPERATION_CONSUMED"), /já foi utilizada/);
  assert.match(agendaErrorMessage("OPERATION_EXPIRED"), /expirou/);
  assert.match(agendaErrorMessage("BACKEND_UNREACHABLE"), /servidor local/);
  assert.equal(agendaErrorMessage("CODIGO_NOVO", "X"), "X");
  assert.equal(agendaErrorMessage(undefined, "Y"), "Y");
});

// ---------------------------------------------------------------------------
// Datas civis: NUNCA passam por Date(string) — sem deslocamento UTC
// ---------------------------------------------------------------------------

test("parseIsoDay: extrai partes sem Date(string); inválido → null", () => {
  assert.deepEqual(parseIsoDay("2026-11-10"), { y: 2026, m: 11, d: 10 });
  assert.equal(parseIsoDay("2026-13-01"), null);
  assert.equal(parseIsoDay("2026-00-10"), null);
  assert.equal(parseIsoDay("10/11/2026"), null);
  assert.equal(parseIsoDay(null), null);
});

test("shortDay: dd/mm preservado mesmo na virada de ano (sem shift UTC)", () => {
  assert.equal(shortDay("2026-11-10"), "10/11");
  assert.equal(shortDay("2026-01-01"), "01/01");
  assert.equal(shortDay("2026-12-31"), "31/12");
  assert.equal(shortDay("lixo"), "—");
});

test("dayTitle: extenso em pt-BR usando o dia civil (não o dia UTC)", () => {
  // 2026-12-25 é sexta-feira.
  assert.equal(dayTitle("2026-12-25"), "Sexta-feira, 25 de dezembro");
  assert.equal(dayTitle("lixo"), "lixo");
});

test("addDays: soma dias na data civil com rollover de mês/ano", () => {
  assert.equal(addDays("2026-11-10", 1), "2026-11-11");
  assert.equal(addDays("2026-11-30", 1), "2026-12-01");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2026-01-01", -1), "2025-12-31");
  assert.equal(addDays("2026-02-28", 1), "2026-03-01");
  assert.equal(addDays("não-é-data", 5), "não-é-data");
});

test("todayIso: devolve AAAA-MM-DD a partir do relógio local", () => {
  const d = new Date(2026, 10, 10, 12, 0, 0); // 10/11/2026 local
  assert.equal(todayIso(d.getTime()), "2026-11-10");
  const pad = (n) => String(n).padStart(2, "0");
  assert.equal(todayIso(), `${new Date().getFullYear()}-${pad(new Date().getMonth() + 1)}-${pad(new Date().getDate())}`);
});

// ---------------------------------------------------------------------------
// Exibição de eventos
// ---------------------------------------------------------------------------

function event(overrides = {}) {
  return {
    id: "e1",
    title: "Reunião",
    day: "2026-11-11",
    startTime: "14:00",
    endTime: "15:00",
    effectiveEnd: "15:00",
    allDay: false,
    priority: "media",
    status: "pendente",
    done: false,
    overdue: false,
    createdAt: 1,
    ...overrides,
  };
}

test("eventTimeLabel: intervalo, dia inteiro e ausência sem inventar", () => {
  assert.equal(eventTimeLabel(event()), "14:00–15:00");
  assert.equal(eventTimeLabel(event({ allDay: true })), "Dia inteiro");
  assert.equal(eventTimeLabel(event({ startTime: null, endTime: null })), "—");
  assert.equal(eventTimeLabel(null), "—");
  // Sem fim explícito: usa effectiveEnd vindo do backend, senão só o início.
  assert.equal(eventTimeLabel(event({ effectiveEnd: null, endTime: null })), "14:00");
});

test("eventState: concluído > atrasado > pendente (prioridade visual)", () => {
  assert.equal(eventState(event({ done: true, overdue: true })).tone, "ok", "concluído vence");
  assert.equal(eventState(event({ overdue: true })).tone, "bad");
  assert.equal(eventState(event({ overdue: true })).label, "Atrasado");
  assert.equal(eventState(event()).tone, "warn");
  // Atrasado só quando NÃO concluído.
  assert.equal(eventState(event({ status: "concluido", overdue: true })).done, true);
  assert.equal(eventState(null).tone, "off");
});

test("sortChronological: dia → dia inteiro primeiro → horário → prioridade", () => {
  const sorted = sortChronological([
    event({ id: "tarde", startTime: "18:00", effectiveEnd: "19:00", createdAt: 9 }),
    event({ id: "inteiro", allDay: true, startTime: null, endTime: null, effectiveEnd: null, createdAt: 5 }),
    event({ id: "manha", startTime: "09:00", effectiveEnd: "10:00", priority: "baixa", createdAt: 1 }),
    event({ id: "outra-dia", day: "2026-11-12", startTime: "08:00", effectiveEnd: "09:00" }),
  ]);
  // Dia primeiro; dentro do mesmo dia, dia inteiro > horário > prioridade.
  assert.deepEqual(
    sorted.map((e) => e.id),
    ["inteiro", "manha", "tarde", "outra-dia"]
  );
});

test("groupByDay: agrupa por data mantendo ordem cronológica", () => {
  const map = groupByDay([
    event({ id: "b", startTime: "18:00", effectiveEnd: "19:00" }),
    event({ id: "a", startTime: "09:00", effectiveEnd: "10:00" }),
    event({ id: "c", day: "2026-11-12", startTime: "08:00", effectiveEnd: "09:00" }),
    event({ id: "sem-dia", day: null }),
  ]);
  assert.deepEqual(map.get("2026-11-11").map((e) => e.id), ["a", "b"]);
  assert.equal(map.get("2026-11-12").length, 1);
  assert.ok(!map.has(null), "evento sem dia é ignorado");
});

test("dayMarker: atrasado > pendente > concluído; vazio → null", () => {
  assert.equal(dayMarker([]), null);
  assert.deepEqual(
    dayMarker([event({ done: true }), event({ startTime: "10:00", effectiveEnd: "11:00" })]),
    { tone: "warn", pending: 1, done: 1, overdue: 0 }
  );
  assert.equal(
    dayMarker([event({ done: true }), event({ overdue: true, startTime: "10:00", effectiveEnd: "11:00" })]).tone,
    "bad"
  );
  assert.equal(dayMarker([event({ done: true })]).tone, "ok");
});

test("agendaCounts: total/pendentes/concluídos/atrasados", () => {
  const counts = agendaCounts([
    event({ id: "1", done: true }),
    event({ id: "2", startTime: "10:00", effectiveEnd: "11:00" }),
    event({ id: "3", startTime: "11:00", effectiveEnd: "12:00", overdue: true }),
  ]);
  assert.deepEqual(counts, { total: 3, pending: 2, done: 1, overdue: 1 });
  assert.deepEqual(agendaCounts(null), { total: 0, pending: 0, done: 0, overdue: 0 });
});

test("upcomingEvents: futuros não concluídos, ordenados e com limite", () => {
  const list = [
    event({ id: "ontem", day: "2026-11-09", startTime: "10:00", effectiveEnd: "11:00" }),
    event({ id: "concluido", startTime: "09:00", effectiveEnd: "10:00", done: true }),
    event({ id: "hoje-tarde", startTime: "18:00", effectiveEnd: "19:00" }),
    event({ id: "amanha", day: "2026-11-12", startTime: "08:00", effectiveEnd: "09:00" }),
    event({ id: "futuro", day: "2026-12-01", startTime: "08:00", effectiveEnd: "09:00" }),
  ];
  const upcoming = upcomingEvents(list, 3, "2026-11-10");
  assert.deepEqual(
    upcoming.map((e) => e.id),
    ["hoje-tarde", "amanha", "futuro"]
  );
  assert.deepEqual(upcomingEvents([], 3, "2026-11-10"), []);
});

test("eventsOfDay: só o dia pedido, em ordem cronológica", () => {
  const list = [
    event({ id: "tarde", startTime: "18:00", effectiveEnd: "19:00" }),
    event({ id: "manha", startTime: "09:00", effectiveEnd: "10:00" }),
    event({ id: "outro", day: "2026-11-12" }),
  ];
  assert.deepEqual(
    eventsOfDay(list, "2026-11-11").map((e) => e.id),
    ["manha", "tarde"]
  );
});

// ---------------------------------------------------------------------------
// Calendário mensal
// ---------------------------------------------------------------------------

test("monthCells: grade 7 colunas, início de semana correto e destaque de hoje", () => {
  // Novembro de 2026 começa em um domingo (01/11/2026).
  const cells = monthCells(2026, 10, "2026-11-10");
  assert.equal(cells.length % 7, 0, "múltiplo de 7");
  assert.equal(cells.filter((c) => c !== null).length, 30, "30 dias de novembro");
  const first = cells.find((c) => c !== null);
  assert.equal(first.iso, "2026-11-01");
  assert.equal(first.day, 1);
  assert.equal(first.inMonth, true);
  assert.equal(first.isToday, false);

  const today = cells.find((c) => c && c.iso === "2026-11-10");
  assert.equal(today.isToday, true);

  // Mês com início no meio da semana tem células nulas no começo.
  const jan = monthCells(2026, 0, "2026-11-10");
  assert.equal(jan[0], null, "01/01/2026 é quinta → 4 nulas antes");
  assert.equal(jan.filter((c) => c !== null).length, 31);
});

test("monthTitle: extenso pt-BR com ano", () => {
  assert.equal(monthTitle(2026, 10), "Novembro de 2026");
  assert.equal(monthTitle(2026, 0), "Janeiro de 2026");
});

// ---------------------------------------------------------------------------
// Agenda demonstrativa FEPROTEC (4 eventos do seed do backend)
// ---------------------------------------------------------------------------

function feprotecEvents() {
  return [
    event({ id: "f1", title: "FEPROTEC", day: "2026-11-17", startTime: "13:00", endTime: "17:00", effectiveEnd: "17:00" }),
    event({ id: "f2", title: "FEPROTEC - DIA 2", day: "2026-11-18", startTime: "08:00", endTime: "11:00", effectiveEnd: "11:00" }),
    event({ id: "f3", title: "FEPROTEC - DIA 2", day: "2026-11-18", startTime: "13:00", endTime: "17:00", effectiveEnd: "17:00" }),
    event({ id: "f4", title: "FEPROTEC - DIA 3", day: "2026-11-19", startTime: "08:00", endTime: "11:00", effectiveEnd: "11:00" }),
  ];
}

test("FEPROTEC: visão diária do dia 18 mostra os 2 compromissos separados", () => {
  const day18 = eventsOfDay(feprotecEvents(), "2026-11-18");
  assert.equal(day18.length, 2, "manhã e tarde como itens distintos");
  assert.deepEqual(day18.map((e) => e.title), ["FEPROTEC - DIA 2", "FEPROTEC - DIA 2"]);
  assert.deepEqual(day18.map(eventTimeLabel), ["08:00–11:00", "13:00–17:00"]);
  assert.notEqual(day18[0].id, day18[1].id, "dois eventos diferentes");
});

test("FEPROTEC: visão diária do dia 17 tem só a tarde (manhã livre)", () => {
  const day17 = eventsOfDay(feprotecEvents(), "2026-11-17");
  assert.equal(day17.length, 1);
  assert.deepEqual(day17.map(eventTimeLabel), ["13:00–17:00"]);
  assert.ok(!day17.some((e) => eventTimeLabel(e).startsWith("08:00")), "sem compromisso de manhã");
});

test("FEPROTEC: listagem de próximos compromissos e contagens da sidebar", () => {
  const list = feprotecEvents();
  const upcoming = upcomingEvents(list, 10, "2026-11-11");
  assert.deepEqual(
    upcoming.map((e) => e.day),
    ["2026-11-17", "2026-11-18", "2026-11-18", "2026-11-19"],
    "ordem cronológica com o dia 18 duplicado"
  );
  assert.deepEqual(upcoming.map(eventTimeLabel), [
    "13:00–17:00",
    "08:00–11:00",
    "13:00–17:00",
    "08:00–11:00",
  ]);
  assert.deepEqual(agendaCounts(list), { total: 4, pending: 4, done: 0, overdue: 0 });
});

test("FEPROTEC: calendário mensal — dias 17, 18 e 19 presentes com marcador", () => {
  const list = feprotecEvents();
  const map = groupByDay(list);
  assert.equal(map.get("2026-11-17").length, 1);
  assert.equal(map.get("2026-11-18").length, 2);
  assert.equal(map.get("2026-11-19").length, 1);

  const cells = monthCells(2026, 10, "2026-11-11");
  for (const iso of ["2026-11-17", "2026-11-18", "2026-11-19"]) {
    const cell = cells.find((c) => c && c.iso === iso);
    assert.ok(cell, `célula ${iso} existe na grade`);
    assert.equal(cell.inMonth, true);
    assert.equal(cell.isToday, false);
  }

  // Marcador do dia: pendente × quantidade (identidade visual preservada).
  assert.equal(dayMarker(map.get("2026-11-17")).pending, 1);
  assert.equal(dayMarker(map.get("2026-11-18")).pending, 2);
  assert.equal(dayMarker(map.get("2026-11-19")).pending, 1);
});
