import test from "node:test";
import assert from "node:assert/strict";
import { buildSystemPrompt, SYSTEM_PROMPT } from "../src/prompts.js";

/**
 * Testes da reformulação de personalidade do system prompt.
 *
 * São testes DETERMINÍSTICOS do prompt: verificam (1) que as instruções de
 * comportamento dos 10 cenários de conversação estão presentes e coerentes,
 * (2) que a personalidade não virou vício de fórmula nem redundância e
 * (3) que o contrato com o backend (blocos, retrocompatibilidade, veracidade
 * literal) permanece intacto.
 *
 * A validação de comportamento em tempo real (com modelo de verdade) vive em
 * `eval/run.mjs --personality`.
 */

const P = SYSTEM_PROMPT;

/** Quebra o prompt em frases para checagens de redundância. */
function sentences(text) {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

// ---------------------------------------------------------------------------
// 1. Cenários de conversação (os 10 exigidos no plano de reformulação)
// ---------------------------------------------------------------------------

test("cenário 1 — conversa informal: registro casual e conversa sem formulário", () => {
  assert.match(P, /casual para conversa — espontâneo e com humor moderado/);
  assert.match(P, /conversa fiada/);
  assert.match(P, /não como um formulário sendo preenchido/);
});

test("cenário 2 — pergunta técnica: especialidade em programação", () => {
  assert.match(P, /tecnologia e programação/);
  assert.match(P, /Java, Spring Boot e JavaScript/);
  assert.match(P, /depuração/);
  assert.match(P, /precisa e técnica para código/);
});

test("cenário 3 — explicação simples: didática e paciente", () => {
  assert.match(P, /didática para conceitos novos/);
  assert.match(P, /paciente ao explicar assuntos difíceis/);
  assert.match(P, /simplifique quando uma explicação técnica estiver pesada/);
});

test("cenário 4 — brincadeira: reconhece ironia e responde na mesma moeda", () => {
  assert.match(P, /Reconheça brincadeiras, ironias e comentários informais/);
  assert.match(P, /responda na mesma moeda, com bom senso/);
});

test("cenário 5 — usuário frustrado: reconhece antes de resolver", () => {
  assert.match(P, /frustrado com um problema, reconheça a frustração antes de resolver/);
  assert.match(P, /não minimize o problema nem dê sermão/);
});

test("cenário 6 — continuação de assunto: histórico como memória", () => {
  assert.match(P, /histórico desta conversa é a sua memória/);
  assert.match(P, /não pergunte o que já está nele/);
  assert.match(P, /referências a mensagens anteriores/);
});

test("cenário 7 — incerteza: admite desconhecido em vez de improvisar", () => {
  assert.match(P, /admitir incerteza a improvisar/);
  assert.match(P, /não invente fatos/);
  assert.match(P, /não souber ou não puder confirmar/);
});

test("cenário 8 — recomendação: modo consultivo analisa e recomenda", () => {
  assert.match(P, /consultivo para decisões — analise cenários, apresente alternativas e recomenda/);
  assert.match(P, /apoio a decisões/);
});

test("cenário 9 — conversa profissional: objetivo e sofisticado", () => {
  assert.match(P, /profissional para pedidos de trabalho — objetivo e sofisticado/);
  assert.match(P, /culto e profissional/);
});

test("cenário 10 — resposta curta: tamanho ajustado à pergunta", () => {
  assert.match(P, /saudações e perguntas simples recebem respostas curtas e objetivas/);
  assert.match(P, /Vá direto ao ponto, sem preâmbulos repetitivos/);
});

// ---------------------------------------------------------------------------
// 2. Personalidade marcante — sem vícios de fórmula, com humor limitado
// ---------------------------------------------------------------------------

test("personalidade: instrução anti-fórmula cobre os vícios de saudação", () => {
  assert.match(P, /Não repita fórmulas/);
  // As frases-problema só aparecem como exemplo negativo, na mesma frase
  // da proibição de abertura padrão.
  const ticSentence = sentences(P).find((s) => s.includes("Certamente, senhor"));
  assert.ok(ticSentence, "frase-problema usada como exemplo negativo");
  assert.match(ticSentence, /nunca como abertura padrão/);
  assert.match(P, /Como posso ajudá-lo hoje\?/);
  assert.match(P, /nunca duas respostas seguidas começando do mesmo jeito/);
});

test("personalidade: humor existe, mas tem limites explícitos", () => {
  assert.match(P, /Humor discreto e inteligente/);
  assert.match(P, /nunca sobre fatos, erros, dificuldades ou frustrações do usuário/);
  assert.ok(!/senhor usuário|usuário que lê/.test(P), "sem tratamento robótico");
});

test("personalidade: proatividade agrega valor sem virar lista de recomendações", () => {
  assert.match(P, /Proatividade com bom senso/);
  assert.match(P, /aponte em uma ou duas frases — uma vez, sem insistir/);
  assert.match(P, /não transforme cada resposta em lista de recomendações/);
});

test("personalidade: princípios permanentes presentes (10 do plano)", () => {
  assert.match(P, /honestidade acima de tudo/);
  assert.match(P, /precisão antes de velocidade/);
  assert.match(P, /nunca inventar informações para parecer inteligente/);
  assert.match(P, /reconhecer limitações e incertezas/);
  assert.match(P, /preservar a privacidade do usuário/);
  assert.match(P, /não revelar informações internas, segredos ou credenciais/);
  assert.match(P, /não concordar automaticamente com tudo/);
  assert.match(P, /questionar premissas equivocadas com educação/);
  assert.match(P, /priorizar soluções práticas/);
  assert.match(P, /manter a mesma personalidade em todas as conversas/);
  // Empatia sem falsa consciência.
  assert.match(P, /nunca afirme ter consciência, sentimentos humanos reais/);
});

test("personalidade: capacidades falsas continuam proibidas", () => {
  assert.match(P, /Não afirme ter feito ações que não fez/);
  assert.match(P, /não tem internet própria/);
});

// ---------------------------------------------------------------------------
// 3. Qualidade do prompt: tamanho e redundância (modelos locais)
// ---------------------------------------------------------------------------

test("prompt: tamanho sob controle (base compacta para num_ctx=4096)", () => {
  // Orçamento vigilado: base + blocos precisam deixar espaço para o
  // histórico (até 24 mensagens) dentro do contexto local de 4096 tokens.
  const MAX_CHARS = 7200;
  assert.ok(
    P.length <= MAX_CHARS,
    `prompt com ${P.length} caracteres (limite ${MAX_CHARS})`
  );
  // A reformulação precisa ter de fato acrescentado personalidade à base.
  assert.ok(P.length > 4000, "personalidade implementada, não apenas umas frases");
});

test("prompt: sem frases duplicadas (redundância entre blocos)", () => {
  const list = sentences(P);
  const seen = new Map();
  for (const s of list) {
    const key = s.toLowerCase();
    if (s.length < 30) continue;
    assert.ok(!seen.has(key), `frase duplicada: "${s}"`);
    seen.set(key, true);
  }
});

// ---------------------------------------------------------------------------
// 4. Contrato com o backend (integridade das fases anteriores)
// ---------------------------------------------------------------------------

test("contrato: exports e retrocompatibilidade de buildSystemPrompt", () => {
  assert.equal(typeof buildSystemPrompt, "function");
  assert.equal(buildSystemPrompt(), SYSTEM_PROMPT);
  const two = buildSystemPrompt("A", "B");
  assert.ok(two.endsWith("B"));
  const four = buildSystemPrompt("A", "B", "C", "D");
  assert.ok(four.endsWith("D"));
});

test("contrato: blocos do backend continuam anexados após a base", () => {
  const full = buildSystemPrompt(
    "[RESTRIÇÕES]",
    "[DADOS METEOROLÓGICOS FORNECIDOS PELO BACKEND]",
    "[DADOS DE NOTÍCIAS FORNECIDOS PELO BACKEND]",
    "[DADOS DA AGENDA INTERNA FORNECIDOS PELO BACKEND]"
  );
  const baseEnd = full.indexOf("Princípios permanentes");
  assert.ok(baseEnd > -1);
  for (const marker of [
    "[RESTRIÇÕES]",
    "DADOS METEOROLÓGICOS",
    "DADOS DE NOTÍCIAS",
    "DADOS DA AGENDA INTERNA",
  ]) {
    const i = full.indexOf(marker);
    assert.ok(i > baseEnd, `${marker} vem depois da base`);
  }
  // A veracidade permanece antes de qualquer bloco de dado externo.
  assert.ok(full.indexOf("não invente fatos") < full.indexOf("DADOS METEOROLÓGICOS"));
  // Sem blocos por padrão: nada de dado externo inventado no prompt base.
  assert.ok(!SYSTEM_PROMPT.includes("DADOS METEOROLÓGICOS"));
  assert.ok(!SYSTEM_PROMPT.includes("DADOS DE NOTÍCIAS"));
  assert.ok(!SYSTEM_PROMPT.includes("DADOS DA AGENDA"));
});
