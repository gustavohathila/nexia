import test from "node:test";
import assert from "node:assert/strict";
import { detectTimeIntent, buildTimeBlock } from "../src/services/timeContext.js";

test("detectTimeIntent: hora atual", () => {
  assert.ok(detectTimeIntent("que horas são agora?"));
  assert.ok(detectTimeIntent("qual é a hora"));
});

test("detectTimeIntent: data atual", () => {
  assert.ok(detectTimeIntent("qual a data de hoje?"));
});

test("detectTimeIntent: não pega duração", () => {
  assert.equal(detectTimeIntent("quantas horas por semana devo estudar?"), null);
});

test("buildTimeBlock contém hora e fuso", () => {
  const b = buildTimeBlock(new Date("2026-12-06T12:34:56Z"), "America/Fortaleza");
  assert.match(b, /America\/Fortaleza/);
  assert.match(b, /Hora atual:/);
  assert.match(b, /Data:/);
});
