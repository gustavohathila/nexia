import test from "node:test";
import assert from "node:assert/strict";

import { spokenTimeRange } from "../src/services/briefing/spokenTime.js";

/**
 * Testes do conversor de horários falados — Correção 2 do briefing.
 *
 * Regras da spec (pt-BR natural para o TTS "pt-BR-AntonioNeural"):
 * - os 5 exemplos obrigatórios abaixo;
 * - NUNCA "dois pontos" (:) na fala;
 * - manhã/tarde/noite/meio-dia conforme o horário final;
 * - minutos não nulos falados por extenso;
 * - rótulos não-horário ("Dia inteiro", "—") passam INTACTOS;
 * - função pura: nunca lança exceção.
 */

/* ---------------------- exemplos obrigatórios da spec ------------------ */

test("CORREÇÃO 2: 13:00–17:00 → \"da uma às cinco da tarde\"", () => {
  assert.equal(spokenTimeRange("13:00–17:00"), "da uma às cinco da tarde");
});

test("CORREÇÃO 2: 08:00–11:00 → \"das oito às onze da manhã\"", () => {
  assert.equal(spokenTimeRange("08:00–11:00"), "das oito às onze da manhã");
});

test("CORREÇÃO 2: 13:30–17:00 → \"da uma e meia às cinco da tarde\"", () => {
  assert.equal(spokenTimeRange("13:30–17:00"), "da uma e meia às cinco da tarde");
});

test("CORREÇÃO 2: 14:00–18:00 → \"das duas às seis da tarde\"", () => {
  assert.equal(spokenTimeRange("14:00–18:00"), "das duas às seis da tarde");
});

test("CORREÇÃO 2: 09:00–12:00 → \"das nove ao meio-dia\"", () => {
  assert.equal(spokenTimeRange("09:00–12:00"), "das nove ao meio-dia");
});

/* ------------------------- regras gerais de fala ------------------------ */

test("CORREÇÃO 2: nenhuma fala contém \":\" ou \"dois pontos\"", () => {
  const labels = [
    "13:00–17:00", "08:00–11:00", "13:30–17:00", "14:00–18:00", "09:00–12:00",
    "19:00–21:00", "22:00–23:30", "12:00–13:00", "00:00–06:00", "07:15–08:45",
    "13:00", "06:30",
  ];
  for (const label of labels) {
    const spoken = spokenTimeRange(label);
    assert.ok(!spoken.includes(":"), `"${label}" virou "${spoken}" com dois pontos`);
    assert.ok(!/dois pontos/i.test(spoken), `"${label}" virou "${spoken}"`);
    assert.ok(spoken.length > 0);
  }
});

test("CORREÇÃO 2: período da manhã/tarde/noite segue o horário FINAL", () => {
  // Manhã (05:00–11:59)
  assert.equal(spokenTimeRange("06:00–07:00"), "das seis às sete da manhã");
  assert.equal(spokenTimeRange("05:00–11:59"), "das cinco às onze e cinquenta e nove da manhã");
  // Tarde (12:00–18:59) — 18h ainda é tarde (exemplo da spec)
  assert.equal(spokenTimeRange("18:00–18:30"), "das seis às seis e meia da tarde");
  // Noite (19:00–04:59)
  assert.equal(spokenTimeRange("19:00–21:00"), "das sete às nove da noite");
  assert.equal(spokenTimeRange("23:00–23:45"), "das onze às onze e quarenta e cinco da noite");
});

test("CORREÇÃO 2: meio-dia e meia-noite dispensam o período", () => {
  assert.equal(spokenTimeRange("12:00–13:00"), "do meio-dia à uma da tarde");
  assert.equal(spokenTimeRange("11:00–12:00"), "das onze ao meio-dia");
  assert.equal(spokenTimeRange("22:00–00:00"), "das dez à meia-noite");
  assert.equal(spokenTimeRange("23:30–00:30"), "das onze e meia à meia-noite e meia");
});

test("CORREÇÃO 2: minutos não nulos falados por extenso", () => {
  assert.equal(spokenTimeRange("14:15–15:00"), "das duas e quinze às três da tarde");
  assert.equal(spokenTimeRange("10:00–10:30"), "das dez às dez e meia da manhã");
  assert.equal(spokenTimeRange("08:05–09:00"), "das oito e cinco às nove da manhã");
  assert.equal(spokenTimeRange("20:40–21:00"), "das oito e quarenta às nove da noite");
});

test("CORREÇÃO 2: horário único também vira fala natural", () => {
  assert.equal(spokenTimeRange("13:00"), "à uma da tarde");
  assert.equal(spokenTimeRange("09:00"), "às nove da manhã");
  assert.equal(spokenTimeRange("12:00"), "ao meio-dia");
  assert.equal(spokenTimeRange("00:00"), "à meia-noite");
  assert.equal(spokenTimeRange("16:45"), "às quatro e quarenta e cinco da tarde");
});

test("CORREÇÃO 2: aceita hífen/travessão comum além do traço en", () => {
  assert.equal(spokenTimeRange("08:00-11:00"), "das oito às onze da manhã");
  assert.equal(spokenTimeRange("08:00—11:00"), "das oito às onze da manhã");
});

/* --------------------- passa intacto o que não é hora ------------------- */

test("CORREÇÃO 2: \"Dia inteiro\", \"—\" e texto comum passam intactos", () => {
  assert.equal(spokenTimeRange("Dia inteiro"), "Dia inteiro");
  assert.equal(spokenTimeRange("—"), "—");
  assert.equal(spokenTimeRange("amanhã de manhã"), "amanhã de manhã");
  assert.equal(spokenTimeRange(""), "");
});

test("CORREÇÃO 2: horário inválido volta o rótulo original (nunca lança)", () => {
  assert.equal(spokenTimeRange("25:00–10:00"), "25:00–10:00");
  assert.equal(spokenTimeRange("13:60–17:00"), "13:60–17:00");
  assert.equal(spokenTimeRange("99:99"), "99:99");
  // Tipos fora do esperado também não explodem.
  assert.equal(spokenTimeRange(undefined), undefined);
  assert.equal(spokenTimeRange(null), null);
  assert.equal(spokenTimeRange(1300), 1300);
  assert.deepEqual(spokenTimeRange({}), {});
});
