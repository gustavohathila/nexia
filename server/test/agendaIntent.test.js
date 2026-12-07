import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeText,
  resolveWindow,
  extractTime,
  extractDurationMinutes,
  detectAgendaIntent,
} from "../src/services/agenda/agendaIntent.js";

/**
 * Testes do detector determinístico de intenção da agenda interna — Fase 6.
 * 100% offline: funções puras, sem LLM, sem rede, sem banco.
 *
 * Relógio fixo nos testes de data: 2026-11-10 (terça-feira) 12:00 local
 * (America/Fortaleza = UTC-03:00) → Date.UTC(2026, 10, 10, 15, 0, 0).
 */

const NOW = Date.UTC(2026, 10, 10, 15, 0, 0); // 2026-11-10 12:00 em Fortaleza
const TODAY = "2026-11-10";
const TOMORROW = "2026-11-11";

// ---------------------------------------------------------------------------
// normalizeText
// ---------------------------------------------------------------------------

test("normalizeText: caixa, acento e espaços duplos normalizados", () => {
  assert.equal(normalizeText("  Marque   uma REUNIÃO  "), "marque uma reuniao");
  assert.equal(normalizeText(null), "");
  assert.equal(normalizeText(undefined), "");
});

// ---------------------------------------------------------------------------
// resolveWindow — datas relativas (America/Fortaleza)
// ---------------------------------------------------------------------------

test("resolveWindow: 'hoje' → dia corrente", () => {
  const w = resolveWindow("o que tenho hoje?", NOW);
  assert.equal(w.kind, "date");
  assert.equal(w.from, TODAY);
  assert.equal(w.to, TODAY);
  assert.equal(w.label, "hoje");
});

test("resolveWindow: 'amanhã' → dia seguinte", () => {
  const w = resolveWindow("reunião amanhã", NOW);
  assert.equal(w.from, TOMORROW);
  assert.equal(w.to, TOMORROW);
  assert.equal(w.label, "amanhã");
});

test("resolveWindow: 'depois de amanhã' → +2 dias (não casa 'amanhã')", () => {
  const w = resolveWindow("depois de amanhã de manhã", NOW);
  assert.equal(w.from, "2026-11-12");
  assert.equal(w.label, "depois de amanhã");
});

test("resolveWindow: 'daqui a três dias' → +3 dias", () => {
  const w = resolveWindow("agenda algo daqui a três dias", NOW);
  assert.equal(w.kind, "date");
  assert.equal(w.from, "2026-11-13");
  assert.equal(w.to, "2026-11-13");
});

test("resolveWindow: 'daqui a 5 dias' → +5 dias", () => {
  const w = resolveWindow("daqui a 5 dias às 10h", NOW);
  assert.equal(w.from, "2026-11-15");
});

test("resolveWindow: 'dia 25 de dezembro' → data explícita no ano corrente", () => {
  const w = resolveWindow("no dia 25 de dezembro", NOW);
  assert.equal(w.from, "2026-12-25");
  assert.equal(w.to, "2026-12-25");
});

test("resolveWindow: '25/12/2027' → data explícita com ano", () => {
  const w = resolveWindow("casamento em 25/12/2027", NOW);
  assert.equal(w.from, "2027-12-25");
});

test("resolveWindow: 'semana que vem' → janela de 7 dias", () => {
  const w = resolveWindow("na semana que vem", NOW);
  assert.equal(w.kind, "range");
  assert.equal(w.from, "2026-11-17");
  assert.equal(w.to, "2026-11-23");
});

test("resolveWindow: 'este mês' → janela mensal", () => {
  const w = resolveWindow("compromissos deste mês", NOW);
  assert.equal(w.kind, "month");
  assert.equal(w.from, "2026-11-01");
  // Último dia REAL do mês (antes gerava "2026-11-31" → consulta falhava).
  assert.equal(w.to, "2026-11-30");
});

test("resolveWindow: sem data → null (não inventa)", () => {
  assert.equal(resolveWindow("liste meus compromissos", NOW), null);
});

// ---------------------------------------------------------------------------
// extractTime — horários relativos e faixas
// ---------------------------------------------------------------------------

test("extractTime: 'às 14 horas' → 14:00", () => {
  assert.equal(extractTime("reunião às 14 horas"), "14:00");
});

test("extractTime: 'às 14:30' → 14:30", () => {
  assert.equal(extractTime("call às 14:30"), "14:30");
});

test("extractTime: 'às 2 da tarde' → 14:00 (pm convertido)", () => {
  assert.equal(extractTime("dentista às 2 da tarde"), "14:00");
});

test("extractTime: 'no final da tarde' → 17:00", () => {
  assert.equal(extractTime("no final da tarde"), "17:00");
});

test("extractTime: 'meio-dia' → 12:00; 'de noite' → 19:00", () => {
  assert.equal(extractTime("almoço meio-dia"), "12:00");
  assert.equal(extractTime("jantar de noite"), "19:00");
});

test("extractTime: '14h' sem preposição → 14:00", () => {
  assert.equal(extractTime("reunião 14h"), "14:00");
});

test("extractTime: sem horário → null (não inventa)", () => {
  assert.equal(extractTime("marque uma reunião amanhã"), null);
});

// ---------------------------------------------------------------------------
// extractDurationMinutes
// ---------------------------------------------------------------------------

test("extractDurationMinutes: 'duração de uma hora' → 60", () => {
  assert.equal(extractDurationMinutes("reunião com duração de uma hora"), 60);
});

test("extractDurationMinutes: 'por 30 minutos' → 30", () => {
  assert.equal(extractDurationMinutes("call por 30 minutos"), 30);
});

test("extractDurationMinutes: horário ('às 14h') NÃO vira duração", () => {
  // Regressão: "às 14 horas" não pode ser interpretado como 14h de duração.
  assert.equal(extractDurationMinutes("reunião às 14 horas"), null);
  assert.equal(extractDurationMinutes("reunião às 14:30 por 2 horas"), 120);
});

// ---------------------------------------------------------------------------
// detectAgendaIntent — leituras
// ---------------------------------------------------------------------------

test("leitura: 'quais compromissos tenho hoje?' → read com janela de hoje", () => {
  const r = detectAgendaIntent("Quais compromissos tenho hoje?", NOW);
  assert.ok(r);
  assert.equal(r.kind, "read");
  assert.equal(r.filters.from, TODAY);
  assert.equal(r.filters.to, TODAY);
  assert.equal(r.filters.periodLabel, "hoje");
});

test("leitura: 'tenho algum compromisso atrasado?' → read com filtro overdue", () => {
  const r = detectAgendaIntent("Tenho algum compromisso atrasado?", NOW);
  assert.ok(r);
  assert.equal(r.kind, "read");
  assert.equal(r.filters.overdue, true);
});

test("leitura: 'liste minhas reuniões de amanhã' → read com busca + janela", () => {
  const r = detectAgendaIntent("Liste minhas reuniões de amanhã", NOW);
  assert.ok(r);
  assert.equal(r.kind, "read");
  assert.equal(r.filters.q, "reuniões");
  assert.equal(r.filters.from, TOMORROW);
  assert.equal(r.filters.to, TOMORROW);
});

test("leitura: 'quais reuniões concluídas?' → read com status concluido", () => {
  const r = detectAgendaIntent("Quais reuniões concluídas?", NOW);
  assert.ok(r);
  assert.equal(r.kind, "read");
  assert.equal(r.filters.status, "concluido");
});

// ---------------------------------------------------------------------------
// detectAgendaIntent — escritas (parâmetros completos)
// ---------------------------------------------------------------------------

test("escrita: 'marque uma reunião amanhã às 14 horas' → create completo", () => {
  const r = detectAgendaIntent("Marque uma reunião amanhã às 14 horas", NOW);
  assert.ok(r);
  assert.equal(r.kind, "write");
  assert.equal(r.action, "create_event");
  assert.deepEqual(r.missing, []);
  assert.equal(r.params.title, "Reunião");
  assert.equal(r.params.day, TOMORROW);
  assert.equal(r.params.startTime, "14:00");
  assert.equal(r.params.allDay, false);
  assert.equal(r.reference, null);
});

test("escrita: 'crie um evento dia inteiro no dia 25 de dezembro' → allDay", () => {
  const r = detectAgendaIntent("Crie um evento dia inteiro no dia 25 de dezembro", NOW);
  assert.ok(r);
  assert.equal(r.action, "create_event");
  assert.deepEqual(r.missing, []);
  assert.equal(r.params.allDay, true);
  assert.equal(r.params.day, "2026-12-25");
  assert.equal(r.params.startTime, null);
});

test("escrita: create com local rotulado e categoria explícita", () => {
  const local = detectAgendaIntent("Marque dentista amanhã às 9 horas local: sala 3", NOW);
  assert.ok(local);
  assert.deepEqual(local.missing, []);
  assert.equal(local.params.location, "sala 3");

  const cat = detectAgendaIntent("Marque prova amanhã às 9 horas categoria: estudo", NOW);
  assert.ok(cat);
  assert.deepEqual(cat.missing, []);
  assert.equal(cat.params.category, "estudo");
});

// ---------------------------------------------------------------------------
// detectAgendaIntent — escritas INCOMPLETAS (pergunta em vez de inventar)
// ---------------------------------------------------------------------------

test("incompleta: create sem data → missing contém 'data'", () => {
  const r = detectAgendaIntent("Marque uma reunião às 14 horas", NOW);
  assert.ok(r);
  assert.equal(r.action, "create_event");
  assert.ok(r.missing.some((m) => m.includes("data")));
});

test("incompleta: create sem horário → missing contém 'horário inicial'", () => {
  const r = detectAgendaIntent("Marque uma reunião amanhã", NOW);
  assert.ok(r);
  assert.equal(r.action, "create_event");
  assert.ok(r.missing.some((m) => m.includes("horário inicial")));
});

test("incompleta: update sem novo horário → missing", () => {
  const r = detectAgendaIntent("Mova a reunião de amanhã", NOW);
  assert.ok(r);
  assert.equal(r.action, "update_event");
  assert.ok(r.missing.length > 0);
});

// ---------------------------------------------------------------------------
// detectAgendaIntent — exclusão, edição e status
// ---------------------------------------------------------------------------

test("exclusão: 'apague a reunião de amanhã' → delete com referência", () => {
  const r = detectAgendaIntent("Apague a reunião de amanhã", NOW);
  assert.ok(r);
  assert.equal(r.kind, "write");
  assert.equal(r.action, "delete_event");
  assert.deepEqual(r.missing, []);
  assert.equal(r.reference.q, "reunião");
  assert.equal(r.reference.from, TOMORROW);
  assert.equal(r.reference.to, TOMORROW);
  assert.equal(r.reference.any, true);
});

test("edição: 'mova a reunião para amanhã às 15 horas' → update com dia+horário", () => {
  const r = detectAgendaIntent("Mova a reunião de amanhã para amanhã às 15 horas", NOW);
  assert.ok(r);
  assert.equal(r.action, "update_event");
  assert.deepEqual(r.missing, []);
  assert.equal(r.params.time, "15:00");
  assert.equal(r.params.day, TOMORROW);
});

test("status: 'marque a reunião como concluída' → set_status (não vira create)", () => {
  const r = detectAgendaIntent("Marque a reunião de amanhã como concluída", NOW);
  assert.ok(r);
  assert.equal(r.kind, "write");
  assert.equal(r.action, "set_status");
  assert.equal(r.params.status, "concluido");
  assert.equal(r.reference.q, "reunião");
});

// ---------------------------------------------------------------------------
// Falsos positivos — mensagens comuns NÃO ativam a agenda
// ---------------------------------------------------------------------------

test("negativa: mensagem comum → null (comportamento do chat preservado)", () => {
  assert.equal(detectAgendaIntent("Me ajuda a montar um plano de estudos", NOW), null);
  assert.equal(detectAgendaIntent("O que é uma variável em Python?", NOW), null);
  assert.equal(detectAgendaIntent("Olá, JARVIS!", NOW), null);
  assert.equal(detectAgendaIntent("", NOW), null);
});

test("negativa: 'apagar arquivos' sem substantivo de evento → null", () => {
  // "apague" é verbo de exclusão, mas sem evento/alvo de agenda não dispara.
  assert.equal(detectAgendaIntent("Apague todos os arquivos antigos", NOW), null);
});

// ---------------------------------------------------------------------------
// Correções de leitura (janelas) — dia sem mês, mês por nome, mês válido
// ---------------------------------------------------------------------------

test("resolveWindow: 'dia 17' sem mês → só na leitura (opts.bareDay)", () => {
  const w = resolveWindow("o que tenho no dia 17?", NOW, { bareDay: true });
  assert.equal(w.kind, "date");
  assert.equal(w.from, "2026-11-17");
  assert.equal(w.to, "2026-11-17");
  assert.equal(w.label, "dia 17");
  // Escrita (sem opts) continua sem resolver: fluxo de criação não mudou.
  assert.equal(resolveWindow("o que tenho no dia 17?", NOW), null);
});

test("resolveWindow: 'dia 31' em mês de 30 dias → cai no mês seguinte (leitura)", () => {
  // NOW = 10/11: novembro tem 30 dias → 31/12 é a próxima ocorrência válida.
  const w = resolveWindow("dia 31", NOW, { bareDay: true });
  assert.equal(w.from, "2026-12-31");
  assert.equal(w.to, "2026-12-31");
});

test("resolveWindow: 'dia 31 de abril' → data inexistente não vira janela", () => {
  assert.equal(resolveWindow("compromissos no dia 31 de abril", NOW), null);
  assert.equal(resolveWindow("dia 12/05", NOW, { bareDay: true }).from, "2026-05-12");
});

test("resolveWindow: mês por nome ('de novembro') → janela mensal só na leitura", () => {
  const w = resolveWindow("quais compromissos de novembro?", NOW, { monthByName: true });
  assert.equal(w.kind, "month");
  assert.equal(w.from, "2026-11-01");
  assert.equal(w.to, "2026-11-30");
  assert.equal(w.label, "novembro de 2026");
  // Escrita sem opts não ganhou janela implícita.
  assert.equal(resolveWindow("quais compromissos de novembro?", NOW), null);
});

// ---------------------------------------------------------------------------
// detectAgendaIntent — as 7 perguntas-exemplo da agenda demonstrativa
// ---------------------------------------------------------------------------

test("perguntas: 'compromissos de novembro' → leitura na janela do mês", () => {
  const r = detectAgendaIntent("Quais são meus compromissos de novembro?", NOW);
  assert.equal(r.kind, "read");
  assert.equal(r.filters.from, "2026-11-01");
  assert.equal(r.filters.to, "2026-11-30");
  assert.equal(r.filters.periodLabel, "novembro de 2026");
});

test("perguntas: 'dia 17' e 'dia 18' sem mês → leitura daquele dia", () => {
  for (const day of [17, 18]) {
    const r = detectAgendaIntent(`O que tenho no dia ${day}?`, NOW);
    assert.equal(r.kind, "read", `dia ${day} deve virar leitura`);
    assert.equal(r.filters.from, `2026-11-${day}`);
    assert.equal(r.filters.to, `2026-11-${day}`);
    assert.equal(r.filters.periodLabel, `dia ${day}`);
  }
});

test("perguntas: 'algum compromisso no dia 19' → leitura do dia 19", () => {
  const r = detectAgendaIntent("Tenho algum compromisso no dia 19?", NOW);
  assert.equal(r.kind, "read");
  assert.equal(r.filters.from, "2026-11-19");
  assert.equal(r.filters.to, "2026-11-19");
});

test("perguntas: 'horários da FEPROTEC' → leitura por termo, sem janela", () => {
  const r = detectAgendaIntent("Quais são os horários da FEPROTEC?", NOW);
  assert.equal(r.kind, "read");
  assert.equal(r.filters.q, "FEPROTEC");
  assert.equal(r.filters.from, undefined);
  assert.equal(r.filters.to, undefined);
});

test("perguntas: 'livre na manhã do dia 17' → leitura do dia 17", () => {
  const r = detectAgendaIntent("Estou livre na manhã do dia 17?", NOW);
  assert.equal(r.kind, "read");
  assert.equal(r.filters.from, "2026-11-17");
  assert.equal(r.filters.to, "2026-11-17");
});

test("perguntas: 'quando termina a FEPROTEC' → leitura por termo, sem janela", () => {
  const r = detectAgendaIntent("Quando termina a FEPROTEC?", NOW);
  assert.equal(r.kind, "read");
  assert.equal(r.filters.q, "FEPROTEC");
  assert.equal(r.filters.from, undefined);
});

test("negativa: nomes próprios de clima/notícias NÃO disparam a agenda", () => {
  assert.equal(detectAgendaIntent("Como está o clima em Fortaleza?", NOW), null);
  assert.equal(
    detectAgendaIntent("Quais são as notícias de hoje e como está o clima em Fortaleza?", NOW),
    null
  );
  assert.equal(detectAgendaIntent("Qual a previsão para amanhã?", NOW), null);
});

test("escrita preservada: 'marque reunião dia 17 às 14h' continua pedindo data", () => {
  const r = detectAgendaIntent("Marque uma reunião dia 17 às 14 horas", NOW);
  assert.equal(r.kind, "write");
  assert.equal(r.action, "create_event");
  assert.ok(r.missing.some((m) => m.includes("data")), "sem janela implícita na escrita");
});
