import test from "node:test";
import assert from "node:assert/strict";
import { detectWeatherIntent, normalizeText } from "../src/services/weatherIntent.js";

/**
 * Testes do detector de intenção meteorológica — Fase 4.1, Etapa B.
 * Funções puras: 100% offline, sem rede, sem fixtures.
 */

// ---------------------------------------------------------------------------
// Positivas — perguntas meteorológicas (variações reais do usuário)
// ---------------------------------------------------------------------------

test("positiva: 'Como está o clima em Maracanaú?' → Maracanaú", () => {
  const r = detectWeatherIntent("Como está o clima em Maracanaú?");
  assert.ok(r);
  assert.deepEqual(r.supported, ["maracanau"]);
  assert.equal(r.usedDefault, false);
  assert.deepEqual(r.unsupported, []);
});

test("positiva: 'Qual a temperatura em Fortaleza?' → Fortaleza", () => {
  const r = detectWeatherIntent("Qual a temperatura em Fortaleza?");
  assert.ok(r);
  assert.deepEqual(r.supported, ["fortaleza"]);
});

test("positiva: 'Vai chover hoje em Pacatuba?' → Pacatuba", () => {
  const r = detectWeatherIntent("Vai chover hoje em Pacatuba?");
  assert.ok(r);
  assert.deepEqual(r.supported, ["pacatuba"]);
});

test("positiva: 'Qual a previsão para amanhã?' → padrão Maracanaú", () => {
  const r = detectWeatherIntent("Qual a previsão para amanhã?");
  assert.ok(r);
  assert.deepEqual(r.supported, ["maracanau"]);
  assert.equal(r.usedDefault, true);
});

test("positiva: 'Como estará o tempo nos próximos dias?' → padrão", () => {
  const r = detectWeatherIntent("Como estará o tempo nos próximos dias?");
  assert.ok(r);
  assert.equal(r.usedDefault, true);
});

test("positiva: 'Está fazendo calor em Maracanaú?' → padrão de adjetivo climático", () => {
  const r = detectWeatherIntent("Está fazendo calor em Maracanaú?");
  assert.ok(r);
  assert.deepEqual(r.supported, ["maracanau"]);
});

test("positiva: 'Qual a sensação térmica em Fortaleza?' → acento normalizado", () => {
  const r = detectWeatherIntent("Qual a sensação térmica em Fortaleza?");
  assert.ok(r);
  assert.deepEqual(r.supported, ["fortaleza"]);
});

test("positiva: 'Qual a chance de chuva em Pacatuba?' → Pacatuba", () => {
  const r = detectWeatherIntent("Qual a chance de chuva em Pacatuba?");
  assert.ok(r);
  assert.deepEqual(r.supported, ["pacatuba"]);
});

test("positiva: 'Como estará o clima nas próximas horas?' → padrão", () => {
  const r = detectWeatherIntent("Como estará o clima nas próximas horas?");
  assert.ok(r);
  assert.equal(r.usedDefault, true);
});

test("positiva: variações de caixa e acentuação", () => {
  assert.ok(detectWeatherIntent("COMO ESTÁ O CLIMA?"));
  assert.ok(detectWeatherIntent("PRÉVISÃO DO TEMPO AMANHÃ"));
  assert.ok(detectWeatherIntent("temperatura em maracanau"));
  assert.ok(detectWeatherIntent("VAI CHOVER?"));
  assert.ok(detectWeatherIntent("Umidade em PACATUBA"));
});

test("positiva: 'Vai fazer calor em Pacatuba?' → adjetivo", () => {
  const r = detectWeatherIntent("Vai fazer calor em Pacatuba?");
  assert.ok(r);
  assert.deepEqual(r.supported, ["pacatuba"]);
});

test("positiva: 'Está chovendo?' → intenção sem cidade → padrão", () => {
  const r = detectWeatherIntent("Está chovendo?");
  assert.ok(r);
  assert.deepEqual(r.supported, ["maracanau"]);
  assert.equal(r.usedDefault, true);
});

// ---------------------------------------------------------------------------
// Negativas — NÃO devem ativar o serviço
// ---------------------------------------------------------------------------

test("negativa: 'Quanto tempo demora para aprender Java?' → null (falso positivo clássico)", () => {
  assert.equal(detectWeatherIntent("Quanto tempo demora para aprender Java?"), null);
});

test("negativa: mensagens comuns não ativam", () => {
  assert.equal(detectWeatherIntent("O que é streaming de dados?"), null);
  assert.equal(detectWeatherIntent("Que horas são?"), null);
  assert.equal(detectWeatherIntent("Vamos marcar uma reunião amanhã?"), null);
  assert.equal(detectWeatherIntent("Me ajuda a montar um plano de estudos"), null);
  assert.equal(detectWeatherIntent("Quero uma rotina de 4 horas por semana"), null);
  assert.equal(detectWeatherIntent("Olá, tudo bem?"), null);
  assert.equal(detectWeatherIntent(""), null);
});

test("negativa: 'tempo' isolado ou de duração nunca ativa", () => {
  assert.equal(detectWeatherIntent("Tempo"), null);
  assert.equal(detectWeatherIntent("Meu tempo livre é curto"), null);
  assert.equal(detectWeatherIntent("Hora de estudar"), null);
});

test("negativa: 'Como está o tempo de estudo?' → exceção de duração", () => {
  assert.equal(detectWeatherIntent("Como está o tempo de estudo?"), null);
});

test("negativa: cidade sozinha, sem intenção climática → null", () => {
  assert.equal(detectWeatherIntent("Fortaleza"), null);
  assert.equal(detectWeatherIntent("Vamos viajar para Fortaleza?"), null);
});

// ---------------------------------------------------------------------------
// Cidades — suportadas, padrão, fora do escopo e as três
// ---------------------------------------------------------------------------

test("cidades: as três autorizadas em ordem canônica", () => {
  const r = detectWeatherIntent("Compare a previsão de Pacatuba, Fortaleza e Maracanaú");
  assert.ok(r);
  assert.deepEqual(r.supported, ["maracanau", "pacatuba", "fortaleza"]);
  assert.equal(r.allCities, false);
});

test("cidades: 'três cidades' → todas as autorizadas", () => {
  const r = detectWeatherIntent("Compare a previsão das três cidades");
  assert.ok(r);
  assert.deepEqual(r.supported, ["maracanau", "pacatuba", "fortaleza"]);
  assert.equal(r.allCities, true);
  assert.deepEqual(r.unsupported, []);
});

test("cidades: 'todas as cidades' → as três", () => {
  const r = detectWeatherIntent("Como está o clima em todas as cidades?");
  assert.ok(r);
  assert.deepEqual(r.supported, ["maracanau", "pacatuba", "fortaleza"]);
});

test("cidade fora do escopo: NÃO substitui por Maracanaú", () => {
  const r = detectWeatherIntent("Qual a temperatura em São Paulo?");
  assert.ok(r);
  assert.deepEqual(r.supported, []); // sem padrão silencioso
  assert.deepEqual(r.unsupported, ["São Paulo"]);
  assert.equal(r.usedDefault, false);
});

test("cidade fora do escopo: Rio de Janeiro com preposição", () => {
  const r = detectWeatherIntent("Vai chover no Rio de Janeiro?");
  assert.ok(r);
  assert.deepEqual(r.supported, []);
  assert.deepEqual(r.unsupported, ["Rio de Janeiro"]);
});

test("cidade fora do escopo: mista com suportada", () => {
  const r = detectWeatherIntent("Compare a previsão de Fortaleza com São Paulo");
  assert.ok(r);
  assert.deepEqual(r.supported, ["fortaleza"]);
  assert.deepEqual(r.unsupported, ["São Paulo"]);
});

test("cidade fora do escopo: nome mais longo vence (Juazeiro do Norte ≠ Juazeiro)", () => {
  const r = detectWeatherIntent("Temperatura no Juazeiro do Norte?");
  assert.ok(r);
  assert.deepEqual(r.unsupported, ["Juazeiro do Norte"]);
  assert.deepEqual(r.supported, []);
});

test("cidade fora do escopo: Natal exige contexto geográfico", () => {
  assert.deepEqual(detectWeatherIntent("Como estará o clima em Natal?").unsupported, ["Natal"]);
  // Fora de contexto geográfico/climático não vira cidade:
  assert.equal(detectWeatherIntent("Feliz Natal para todos!"), null);
});

test("cidade fora do escopo: manaus/Recife detectadas com preposição", () => {
  const r = detectWeatherIntent("Está quente em Manaus e em Recife?");
  assert.ok(r);
  // Ordem entre nomes de mesmo comprimento não é garantida — compara como conjunto.
  assert.deepEqual([...r.unsupported].sort(), ["Manaus", "Recife"]);
});

// ---------------------------------------------------------------------------
// Ambiguidades
// ---------------------------------------------------------------------------

test("ambígua: sem marcador climático claro → null", () => {
  assert.equal(detectWeatherIntent("O tempo está passando rápido demais"), null);
  assert.equal(detectWeatherIntent("Qual é o melhor horário para estudar?"), null);
  assert.equal(detectWeatherIntent("Prever o resultado do jogo é difícil"), null);
});

test("ambígua: intenção clara sem cidade usa Maracanaú apenas aí", () => {
  const r = detectWeatherIntent("Vai chover hoje?");
  assert.ok(r);
  assert.equal(r.usedDefault, true);
  assert.deepEqual(r.supported, ["maracanau"]);
});

test("normalizeText: caixa, acentos e espaços", () => {
  assert.equal(normalizeText("  CLIMA  em Fortaleza "), "clima em fortaleza");
  assert.equal(normalizeText("Prévisão"), "previsao");
  assert.equal(normalizeText("SENSAÇÃO TÉRMICA"), "sensacao termica");
  assert.equal(normalizeText(undefined), "");
});
