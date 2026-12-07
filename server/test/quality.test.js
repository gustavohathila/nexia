import test from "node:test";
import assert from "node:assert/strict";
import {
  extractDurations,
  detectTimeCycles,
  extractConstraints,
  buildConstraintBlock,
} from "../src/services/constraints.js";
import { pickGeneration } from "../src/services/generation.js";
import { buildSystemPrompt, SYSTEM_PROMPT } from "../src/prompts.js";
import { config } from "../src/config.js";

test("extractDurations: reconhece horas e minutos", () => {
  const found = extractDurations("Tenho 30 minutos e 2 horas");
  assert.equal(found.length, 2);
  assert.equal(found[0].minutes, 30);
  assert.equal(found[1].minutes, 120);
});

test("detectTimeCycles: 25+5 min em duas horas = 4 ciclos", () => {
  const r = detectTimeCycles(
    "Se eu estudar 25 minutos e descansar 5 minutos, quantos ciclos cabem em duas horas?"
  );
  assert.ok(r);
  assert.equal(r.cycleMinutes, 30);
  assert.equal(r.totalMinutes, 120);
  assert.equal(r.cycles, 4);
  assert.equal(r.remainderMinutes, 0);
});

test("detectTimeCycles: padrão ambíguo retorna null (não inventa)", () => {
  assert.equal(detectTimeCycles("Estudo às vezes por uns minutos"), null);
});

test("extractConstraints: preserva '4 horas por semana'", () => {
  const c = extractConstraints("Quero uma rotina de estudos de 4 horas por semana");
  assert.equal(c.length, 1);
  assert.match(c[0], /4 horas por semana/);
});

test("buildConstraintBlock: gera bloco determinístico", () => {
  const block = buildConstraintBlock("rotina de 4 horas por semana");
  assert.match(block, /4 horas por semana/);
  assert.match(block, /preservadas exatamente/);
  assert.equal(buildConstraintBlock("oi, tudo bem?"), "");
});

test("buildConstraintBlock: inclui ciclos calculados pelo backend", () => {
  const block = buildConstraintBlock(
    "Se eu estudar 25 minutos e descansar 5 minutos, quantos ciclos cabem em duas horas?"
  );
  assert.match(block, /4 ciclos/);
  assert.match(block, /120/);
});

test("pickGeneration: saudação → perfil brief", () => {
  const g = pickGeneration([{ role: "user", content: "Olá, NexIA." }], config.generation);
  assert.equal(g.profile, "brief");
  assert.equal(g.numPredict, config.generation.profiles.brief);
});

test("pickGeneration: pedido complexo → perfil detailed", () => {
  const g = pickGeneration(
    [{ role: "user", content: "Me ajude a organizar uma rotina de estudos de 4 horas por semana." }],
    config.generation
  );
  assert.equal(g.profile, "detailed");
  assert.equal(g.numPredict, config.generation.profiles.detailed);
});

test("pickGeneration: pergunta simples → perfil simple", () => {
  const g = pickGeneration([{ role: "user", content: "O que é streaming de dados?" }], config.generation);
  assert.equal(g.profile, "simple");
  assert.equal(g.numPredict, config.generation.profiles.simple);
});

test("prompt: identidade, pt-BR e regras de precisão presentes", () => {
  assert.match(SYSTEM_PROMPT, /português do Brasil/);
  assert.match(SYSTEM_PROMPT, /não invente|Não invente/);
  assert.match(SYSTEM_PROMPT, /NexIA/);
  assert.match(SYSTEM_PROMPT, /números/i);
  assert.ok(!/usuário que lê|senhor usuário/.test(SYSTEM_PROMPT));
});

test("prompt (Fase 3): veracidade — reconhece desconhecimento e informação recente", () => {
  assert.match(SYSTEM_PROMPT, /não sabe|incerteza/);
  assert.match(SYSTEM_PROMPT, /recente/i);
  assert.match(SYSTEM_PROMPT, /tempo real/);
  assert.match(SYSTEM_PROMPT, /desatualizad/i);
  assert.match(SYSTEM_PROMPT, /confiança.*precisão factual/i);
});

test("prompt (Fase 3): não afirma ações não executadas nem fabrica fontes", () => {
  assert.match(SYSTEM_PROMPT, /ações que não fez/);
  assert.match(SYSTEM_PROMPT, /fontes/i);
});

test("prompt: bloco de restrições é anexado quando fornecido", () => {
  const p = buildConstraintBlock("4 horas por semana");
  const full = buildSystemPrompt(p);
  assert.ok(full.length > SYSTEM_PROMPT.length);
  assert.match(full, /4 horas por semana/);
});

// ---------------------------------------------------------------------------
// Fase 4.1, Etapa B — dados meteorológicos do backend
// ---------------------------------------------------------------------------

test("prompt (Fase 4.1): ACCURACY reconhece dados externos fornecidos pelo backend", () => {
  assert.match(SYSTEM_PROMPT, /dados externos/);
  assert.match(SYSTEM_PROMPT, /backend pode, explicitamente, fornecer/);
  assert.match(SYSTEM_PROMPT, /bloco de dados meteorol/);
  // A restrição base de internet permanece.
  assert.match(SYSTEM_PROMPT, /não tem internet/);
  assert.match(SYSTEM_PROMPT, /ações que não fez/);
});

test("prompt (Fase 4.1): com bloco meteorológico, modelo usa os dados sem inventar", () => {
  const full = buildSystemPrompt("", "[DADOS METEOROLÓGICOS FORNECIDOS PELO BACKEND]");
  assert.match(full, /não invente temperaturas, condições ou previsões/);
  assert.match(full, /respeite cidade, horário, unidades e limitações/);
  assert.match(full, /dados antigos ou indisponíveis/);
  // O bloco vem DEPOIS das regras de precisão (a veracidade prevalece).
  assert.ok(full.indexOf("não invente fatos") < full.indexOf("DADOS METEOROLÓGICOS"));
  // Sem afirmação de consulta direta à internet.
  assert.match(full, /diga ter consultado a internet/);
});

test("prompt (Fase 4.1): sem bloco, restrições anteriores continuam válidas", () => {
  assert.ok(!SYSTEM_PROMPT.includes("DADOS METEOROLÓGICOS"));
  assert.match(SYSTEM_PROMPT, /não consulta informações em tempo real/);
  assert.match(SYSTEM_PROMPT, /não consulta fontes em tempo real/);
  assert.match(SYSTEM_PROMPT, /desatualizad/i);
  assert.match(SYSTEM_PROMPT, /incerteza/);
});

// ---------------------------------------------------------------------------
// Fase 4.2, Etapa B — bloco de notícias do backend
// ---------------------------------------------------------------------------

test("prompt (Fase 4.2): bloco de notícias é anexado e escopa a regra de tempo real", () => {
  const full = buildSystemPrompt("", "", "[DADOS DE NOTÍCIAS FORNECIDOS PELO BACKEND]");
  assert.match(full, /DADOS DE NOTÍCIAS FORNECIDOS PELO BACKEND/);
  // ACCURACY permanece literal; é o PRÓPRIO bloco que declara a exceção (§8.3).
  assert.match(full, /não consulta fontes em tempo real/);
  assert.match(full, /não invente fatos/);
  assert.ok(full.indexOf("não invente fatos") < full.indexOf("DADOS DE NOTÍCIAS"));
});

test("prompt (Fase 4.2): buildSystemPrompt segue retrocompatível (2 e 3 argumentos)", () => {
  assert.ok(!SYSTEM_PROMPT.includes("DADOS DE NOTÍCIAS"));
  const two = buildSystemPrompt("A", "B");
  assert.ok(two.endsWith("B"));
  const three = buildSystemPrompt("A", "B", "C");
  assert.ok(three.endsWith("C"));
  assert.equal(buildSystemPrompt(), SYSTEM_PROMPT); // export intacto
});
