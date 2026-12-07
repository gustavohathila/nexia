import test from "node:test";
import assert from "node:assert/strict";
import { detectNewsIntent } from "../src/services/newsIntent.js";
import { detectWeatherIntent } from "../src/services/weatherIntent.js";

/**
 * Testes do detector de intenção de notícias — Fase 4.2, Etapa B (§12.2).
 * 100% offline: funções puras, sem rede, sem LLM.
 */

// ---------------------------------------------------------------------------
// Ativam (posições da Seção 8.4 + variações de caixa/acentuação)
// ---------------------------------------------------------------------------

test("ativa: 'principais notícias de IA de hoje' → categoria ai", () => {
  assert.deepEqual(detectNewsIntent("Quais são as principais notícias de IA de hoje?"), {
    category: "ai",
    q: null,
  });
});

test("ativa: sem acento e caixa alta → mesma intenção", () => {
  assert.deepEqual(detectNewsIntent("PRINCIPAIS NOTICIAS DE INTELIGENCIA ARTIFICIAL"), {
    category: "ai",
    q: null,
  });
});

test("ativa: 'notícias recentes sobre Java' → busca q=java (sem categoria)", () => {
  assert.deepEqual(detectNewsIntent("Encontre notícias recentes sobre Java."), {
    category: "all",
    q: "java",
  });
});

test("ativa: 'o que aconteceu ... no mundo da tecnologia' → categoria tech", () => {
  assert.deepEqual(detectNewsIntent("O que aconteceu de importante no mundo da tecnologia?"), {
    category: "tech",
    q: null,
  });
});

test("ativa: 'resuma as últimas novidades sobre inteligência artificial' → ai", () => {
  assert.deepEqual(
    detectNewsIntent("Resuma as últimas novidades sobre inteligência artificial."),
    { category: "ai", q: null }
  );
});

test("ativa: marcador 'manchetes' + tópico segurança → categoria security", () => {
  assert.deepEqual(detectNewsIntent("Manda as manchetes de segurança da informação"), {
    category: "security",
    q: null,
  });
});

test("ativa: 'últimas novidades sobre cibersegurança' → security (marcador + tópico)", () => {
  assert.deepEqual(detectNewsIntent("Últimas novidades sobre cibersegurança"), {
    category: "security",
    q: null,
  });
});

test("ativa: 'novidades' + tópico 'programação' → dev", () => {
  assert.deepEqual(detectNewsIntent("tem novidades de programação?"), {
    category: "dev",
    q: null,
  });
});

test("ativa: marcador 'rss' sozinho → intenção sem filtro", () => {
  assert.deepEqual(detectNewsIntent("Atualiza o RSS pra mim"), { category: "all", q: null });
});

test("ativa: 'o que aconteceu hoje?' (sem tópico, com contexto de atualidade)", () => {
  assert.deepEqual(detectNewsIntent("O que aconteceu hoje?"), { category: "all", q: null });
});

test("ativa: 'feed' + tópico tecnologia → tech", () => {
  assert.deepEqual(detectNewsIntent("Abre o feed com as notícias de tecnologia"), {
    category: "tech",
    q: null,
  });
});

test("ativa: tópico termo 'linux' → q=linux", () => {
  assert.deepEqual(detectNewsIntent("alguma notícia sobre linux?"), {
    category: "all",
    q: "linux",
  });
});

test("ativa: tópico termo não casa dentro de palavra ('javascript' ≠ 'java')", () => {
  assert.deepEqual(detectNewsIntent("notícias sobre javascript"), {
    category: "all",
    q: "javascript",
  });
});

// ---------------------------------------------------------------------------
// Não ativam (falsos positivos — §8.2/§12.2)
// ---------------------------------------------------------------------------

test("não ativa: 'eu ia fazer isso amanhã' (verbo 'ia' não é tópico sozinho)", () => {
  assert.equal(detectNewsIntent("eu ia fazer isso amanhã"), null);
});

test("não ativa: 'resuma esse texto sobre inteligência artificial' (anulação)", () => {
  assert.equal(detectNewsIntent("resuma esse texto sobre inteligência artificial"), null);
});

test("não ativa: 'resuma esta explicação de física' (anulação)", () => {
  assert.equal(detectNewsIntent("resuma esta explicação de física"), null);
});

test("não ativa: 'qual é a melhor linguagem de programação?' (sem marcador)", () => {
  assert.equal(detectNewsIntent("Qual é a melhor linguagem de programação?"), null);
});

test("não ativa: 'tem novidades do meu projeto?' (projeto não é tópico)", () => {
  assert.equal(detectNewsIntent("Tem novidades do meu projeto?"), null);
});

test("não ativa: 'como está o tempo?' (vai para o detector de clima)", () => {
  assert.equal(detectNewsIntent("Como está o tempo?"), null);
});

test("não ativa: 'java' isolado (tópico sem marcador)", () => {
  assert.equal(detectNewsIntent("java"), null);
});

test("não ativa: 'eu ia aprender java' (sem marcador forte/intermediário)", () => {
  assert.equal(detectNewsIntent("eu ia aprender java"), null);
});

test("não ativa: 'me explica o que é machine learning' (pedido explicativo)", () => {
  assert.equal(detectNewsIntent("Me explica o que é machine learning"), null);
});

test("não ativa: 'estou aprendendo python' (sem marcador)", () => {
  assert.equal(detectNewsIntent("Estou aprendendo python"), null);
});

test("não ativa: 'vamos conversar sobre o projeto de hoje?' ('hoje' sem marcador)", () => {
  assert.equal(detectNewsIntent("Vamos conversar sobre o projeto de hoje?"), null);
});

test("não ativa: saudação comum, vazio e null", () => {
  assert.equal(detectNewsIntent("Oi, tudo bem?"), null);
  assert.equal(detectNewsIntent(""), null);
  assert.equal(detectNewsIntent(null), null);
  assert.equal(detectNewsIntent(undefined), null);
});

// ---------------------------------------------------------------------------
// Precedência de filtro e independência dos detectores
// ---------------------------------------------------------------------------

test("precedência: termo específico vira q e a categoria vai para all", () => {
  assert.deepEqual(detectNewsIntent("notícias de inteligência artificial sobre Python"), {
    category: "all",
    q: "python",
  });
  assert.deepEqual(detectNewsIntent("notícias de segurança sobre Java"), {
    category: "all",
    q: "java",
  });
});

test("prioridade de categoria: security > ai > dev > tech", () => {
  assert.deepEqual(
    detectNewsIntent("notícias de tecnologia com foco em segurança e inteligência artificial"),
    { category: "security", q: null }
  );
});

test("sem cruzamento com o detector de clima (mensagens de um não ativam o outro)", () => {
  assert.equal(detectWeatherIntent("Quais são as principais notícias de IA de hoje?"), null);
  assert.equal(detectNewsIntent("Quanto tempo demora para aprender Java?"), null);
  assert.equal(detectNewsIntent("Vai chover amanhã em Fortaleza?"), null);
});
