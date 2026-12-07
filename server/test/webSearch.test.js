import test from "node:test";
import assert from "node:assert/strict";
import { detectWebIntent } from "../src/services/webIntent.js";
import { buildWebBlock } from "../src/services/webContext.js";

test("detectWebIntent: pedido explícito de pesquisa web ativa", () => {
  const r = detectWebIntent("Pesquise na web sobre o que é o projeto JARVIS e me traga fontes");
  assert.ok(r);
  assert.match(r.query || "", /jarvis/i);
});

test("detectWebIntent: URL sozinha ativa (leitura)", () => {
  const r = detectWebIntent("Veja isso aqui https://example.com/artigo");
  assert.ok(r);
  assert.equal(r.urls[0], "https://example.com/artigo");
});

test("detectWebIntent: mensagem comum não ativa", () => {
  assert.equal(detectWebIntent("oi, tudo bem?"), null);
  assert.equal(detectWebIntent("me explique o que é uma API"), null);
});

test("buildWebBlock: inclui resultados e links e instrução de citar fontes", () => {
  const block = buildWebBlock({
    query: "teste",
    results: [
      { title: "Exemplo", url: "https://example.com", snippet: "Um exemplo.", host: "example.com" },
    ],
    pages: [],
  });
  assert.match(block, /RESULTADOS DE PESQUISA WEB/);
  assert.match(block, /Exemplo/);
  assert.match(block, /https:\/\/example.com/);
  assert.match(block, /cite as fontes/);
});

test("buildWebBlock: erro não inventa dados", () => {
  const block = buildWebBlock({ query: "x", error: "TIMEOUT" });
  assert.match(block, /indispon/);
  assert.match(block, /Não invente/);
});
