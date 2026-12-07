import test from "node:test";
import assert from "node:assert/strict";
import { routeChat, planRoute } from "../src/services/router.js";
import { config } from "../src/config.js";
import { OpenRouterError } from "../src/services/providers/openrouter.js";
import { OllamaError } from "../src/services/ollama.js";

/**
 * Testes do roteador — tudo simulado, sem Ollama e sem internet.
 * Fase 3: OpenRouter é o único provedor; falha vira erro explícito.
 * O modo local (JARVIS_LOCAL_MODE) permanece isolado e testado à parte.
 */

const GEN = config.generation;

function fakeOllama({ fail = false } = {}) {
  return {
    calls: [],
    async resolveLocalModel(requested) {
      return requested || "gemma4:e2b-it-q4_K_M";
    },
    async streamChat({ model, onData, signal }) {
      this.calls.push(model);
      if (fail) throw new OllamaError("OLLAMA_UNREACHABLE", "sem ollama");
      if (signal?.aborted) {
        const err = new Error("aborted");
        err.name = "AbortError";
        throw err;
      }
      onData({ type: "delta", content: "resposta local" });
      onData({ type: "done", metrics: { totalMs: 10, provider: "ollama" } });
    },
  };
}

function fakeOnline({ failBeforeDelta = false, failAfterDelta = false } = {}) {
  return {
    calls: 0,
    assertConfigured() {},
    async streamChat({ onData }) {
      this.calls += 1;
      if (failBeforeDelta) {
        throw new OpenRouterError("OPENROUTER_UNREACHABLE", "sem internet");
      }
      onData({ type: "delta", content: "online" });
      if (failAfterDelta) {
        throw new OpenRouterError("OPENROUTER_HTTP", "falhou no meio");
      }
      onData({ type: "done", metrics: { totalMs: 5, provider: "openrouter" } });
      return { usage: { promptTokens: 10, completionTokens: 5, costUsd: 0.0001 } };
    },
  };
}

test("padrão: planRoute → openrouter (Fase 3)", () => {
  assert.equal(planRoute().provider, "openrouter");
});

test("OpenRouter disponível → modelo online, sem chamada local", async () => {
  const ollama = fakeOllama();
  const online = fakeOnline();
  const result = await routeChat({
    messages: [{ role: "user", content: "oi" }],
    onData: () => {},
    generation: GEN,
    deps: { plan: { provider: "openrouter" }, ollama, openRouter: online },
  });
  assert.equal(result.provider, "openrouter");
  assert.equal(ollama.calls.length, 0, "sem chamada local");
  assert.ok(result.usage, "usage do provedor deve ser repassado");
});

test("falha online → erro explícito, SEM fallback silencioso", async () => {
  const ollama = fakeOllama();
  const online = fakeOnline({ failBeforeDelta: true });
  await assert.rejects(
    () =>
      routeChat({
        messages: [{ role: "user", content: "oi" }],
        onData: () => {},
        generation: GEN,
        deps: { plan: { provider: "openrouter" }, ollama, openRouter: online },
      }),
    (err) => err.code === "OPENROUTER_UNREACHABLE"
  );
  assert.equal(ollama.calls.length, 0, "o Ollama jamais deve ser chamado no modo exclusivo");
});

test("falha online após início do streaming → encerra sem misturar respostas", async () => {
  const ollama = fakeOllama();
  const online = fakeOnline({ failAfterDelta: true });
  const events = [];
  await assert.rejects(
    () =>
      routeChat({
        messages: [{ role: "user", content: "oi" }],
        onData: (e) => events.push(e),
        generation: GEN,
        deps: { plan: { provider: "openrouter" }, ollama, openRouter: online },
      }),
    (err) => err.code === "OPENROUTER_HTTP"
  );
  assert.equal(ollama.calls.length, 0, "não pode misturar resposta local após início online");
  assert.ok(!events.some((e) => e.type === "done"), "não pode emitir done parcial");
});

test("erro de configuração online → erro explícito, sem chamada local", async () => {
  const ollama = fakeOllama();
  const online = {
    calls: 0,
    assertConfigured() {
      throw new OpenRouterError("OPENROUTER_CONFIG", "chave ausente");
    },
    async streamChat() {
      this.calls += 1;
    },
  };
  await assert.rejects(
    () =>
      routeChat({
        messages: [{ role: "user", content: "oi" }],
        onData: () => {},
        generation: GEN,
        deps: { plan: { provider: "openrouter" }, ollama, openRouter: online },
      }),
    (err) => err.code === "OPENROUTER_CONFIG"
  );
  assert.equal(online.calls, 0, "não deve tentar stream sem configuração");
  assert.equal(ollama.calls.length, 0);
});

test("modo local isolado (plan=ollama) → modelo local funciona", async () => {
  const ollama = fakeOllama();
  const result = await routeChat({
    messages: [{ role: "user", content: "oi" }],
    onData: () => {},
    generation: GEN,
    deps: { plan: { provider: "ollama" }, ollama },
  });
  assert.equal(result.provider, "ollama");
  assert.equal(ollama.calls.length, 1);
});

test("modo local: modelo local indisponível → erro compreensível", async () => {
  const ollama = fakeOllama({ fail: true });
  await assert.rejects(
    () =>
      routeChat({
        messages: [{ role: "user", content: "oi" }],
        onData: () => {},
        generation: GEN,
        deps: { plan: { provider: "ollama" }, ollama },
      }),
    (err) => err.code === "OLLAMA_UNREACHABLE" && err.message.length > 0
  );
});

test("cancelamento do usuário → AbortError propaga", async () => {
  const ac = new AbortController();
  ac.abort();
  const ollama = fakeOllama();
  await assert.rejects(
    () =>
      routeChat({
        messages: [{ role: "user", content: "oi" }],
        signal: ac.signal,
        onData: () => {},
        generation: GEN,
        deps: { plan: { provider: "ollama" }, ollama },
      }),
    (err) => err.name === "AbortError"
  );
});

test("registro: done carrega o provider utilizado (modo local)", async () => {
  const ollama = fakeOllama();
  const events = [];
  await routeChat({
    messages: [{ role: "user", content: "oi" }],
    onData: (e) => events.push(e),
    generation: GEN,
    deps: { plan: { provider: "ollama" }, ollama },
  });
  const done = events.find((e) => e.type === "done");
  assert.equal(done.metrics.provider, "ollama");
});
