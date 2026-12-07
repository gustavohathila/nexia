import test from "node:test";
import assert from "node:assert/strict";
import { streamChat, assertConfigured, OpenRouterError } from "../src/services/providers/openrouter.js";

/**
 * Simulação completa do OpenRouter — nenhuma chamada de rede real.
 * Todos os cenários usam fetchImpl falso (Seção 5.3 da Fase 2).
 */

const CFG = {
  enabled: true,
  apiKey: "sk-or-v1-fake-key-for-tests-only",
  model: "test/model",
  url: "https://openrouter.test/api/v1",
  timeoutMs: 200,
};

const GEN = { temperature: 0.55, numPredict: 100 };

function sseResponse(lines, { status = 200 } = {}) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(`${line}\n`));
      controller.close();
    },
  });
  return {
    ok: status >= 200 && status < 300,
    status,
    body: stream,
    json: async () => ({}),
  };
}

function errorResponse(status) {
  return {
    ok: false,
    status,
    body: null,
    json: async () => ({ error: { message: `fake error ${status}` } }),
  };
}

const okStream = [
  'data: {"choices":[{"delta":{"content":"Olá"}}]}',
  'data: {"choices":[{"delta":{"content":", humano!"}}]}',
  'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
  "data: [DONE]",
];

async function run(overrides = {}) {
  const events = [];
  await streamChat({
    messages: [{ role: "user", content: "oi" }],
    onData: (e) => events.push(e),
    generation: GEN,
    timeoutMs: 150,
    connectTimeoutMs: 150,
    openRouterConfig: CFG,
    fetchImpl: async () => sseResponse(okStream),
    ...overrides,
  });
  return events;
}

test("cenário 1: resposta normal — deltas e done com métricas", async () => {
  const events = await run();
  const deltas = events.filter((e) => e.type === "delta");
  assert.equal(deltas.length, 2);
  assert.equal(deltas[0].content, "Olá");
  const done = events.find((e) => e.type === "done");
  assert.ok(done, "deve emitir done");
  assert.equal(done.metrics.provider, "openrouter");
  assert.ok(typeof done.metrics.totalMs === "number");
});

test("cenário 2: streaming — eventos chegam na ordem", async () => {
  const events = await run();
  assert.deepEqual(
    events.map((e) => e.type),
    ["delta", "delta", "done"]
  );
});

test("cenário 3: timeout — OPENROUTER_TIMEOUT", async () => {
  const never = (_url, opts) =>
    new Promise((_resolve, reject) => {
      opts.signal.addEventListener("abort", () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        reject(err);
      });
    });
  await assert.rejects(
    () => run({ fetchImpl: never, timeoutMs: 40 }),
    (err) => err instanceof OpenRouterError && err.code === "OPENROUTER_TIMEOUT"
  );
});

test("cenário 4: erro HTTP 429 — OPENROUTER_RATE_LIMIT", async () => {
  await assert.rejects(
    () => run({ fetchImpl: async () => errorResponse(429) }),
    (err) => err.code === "OPENROUTER_RATE_LIMIT" && err.status === 429
  );
});

test("cenário 4b: erro HTTP 402 — OPENROUTER_INSUFFICIENT_CREDITS", async () => {
  await assert.rejects(
    () => run({ fetchImpl: async () => errorResponse(402) }),
    (err) =>
      err.code === "OPENROUTER_INSUFFICIENT_CREDITS" &&
      err.status === 402 &&
      /saldo/i.test(err.message)
  );
});

test("cenário 4c: erro HTTP 401 — OPENROUTER_AUTH", async () => {
  await assert.rejects(
    () => run({ fetchImpl: async () => errorResponse(401) }),
    (err) => err.code === "OPENROUTER_AUTH" && err.status === 401
  );
});

test("cenário 4d: erro HTTP 403 — OPENROUTER_AUTH", async () => {
  await assert.rejects(
    () => run({ fetchImpl: async () => errorResponse(403) }),
    (err) => err.code === "OPENROUTER_AUTH" && err.status === 403
  );
});

test("cenário 5: erro HTTP 500 — OPENROUTER_HTTP", async () => {
  await assert.rejects(
    () => run({ fetchImpl: async () => errorResponse(500) }),
    (err) => err.code === "OPENROUTER_HTTP" && err.status === 500
  );
});

test("cenário 6: falha de conexão — OPENROUTER_UNREACHABLE", async () => {
  await assert.rejects(
    () =>
      run({
        fetchImpl: async () => {
          throw new TypeError("fetch failed");
        },
      }),
    (err) => err.code === "OPENROUTER_UNREACHABLE"
  );
});

test("cenário 7: resposta vazia — OPENROUTER_EMPTY", async () => {
  await assert.rejects(
    () =>
      run({
        fetchImpl: async () => sseResponse(["data: [DONE]"]),
      }),
    (err) => err.code === "OPENROUTER_EMPTY"
  );
});

test("cenário 8: resposta malformada — OPENROUTER_MALFORMED", async () => {
  await assert.rejects(
    () =>
      run({
        fetchImpl: async () => sseResponse(["data: {isso nao e json}", "lixo outro"]),
      }),
    (err) => err.code === "OPENROUTER_MALFORMED"
  );
});

test("cenário 9: cancelamento pelo usuário — AbortError", async () => {
  const ac = new AbortController();
  const encoder = new TextEncoder();
  let streamController = null;
  const stream = new ReadableStream({
    start(controller) {
      streamController = controller;
      controller.enqueue(
        encoder.encode('data: {"choices":[{"delta":{"content":"primeiro"}}]}\n')
      );
    },
  });
  const events = [];
  await assert.rejects(
    () =>
      streamChat({
        messages: [{ role: "user", content: "oi" }],
        signal: ac.signal,
        onData: (e) => {
          events.push(e);
          if (e.type === "delta") ac.abort();
        },
        generation: GEN,
        timeoutMs: 500,
        openRouterConfig: CFG,
        // O fetch real rejeita a leitura quando o sinal aborta; simulamos isso.
        fetchImpl: async (_url, opts) => {
          opts.signal.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            streamController?.error(err);
          });
          return { ok: true, status: 200, body: stream, json: async () => ({}) };
        },
      }),
    (err) => err.name === "AbortError"
  );
  assert.equal(events.filter((e) => e.type === "delta").length, 1);
  assert.ok(!events.some((e) => e.type === "done"), "não deve emitir done após cancelamento");
});

test("config: desativado → OPENROUTER_DISABLED", () => {
  assert.throws(
    () => assertConfigured({ enabled: false, apiKey: "", model: "" }),
    (err) => err.code === "OPENROUTER_DISABLED"
  );
});

test("config: ativado sem chave → OPENROUTER_CONFIG (sem vazar segredo)", () => {
  assert.throws(
    () => assertConfigured({ enabled: true, apiKey: "", model: "x/y" }),
    (err) =>
      err.code === "OPENROUTER_CONFIG" &&
      !err.message.includes("sk-or") &&
      err.message.includes("OPENROUTER_API_KEY")
  );
});

test("config: ativado sem modelo → OPENROUTER_CONFIG", () => {
  assert.throws(
    () => assertConfigured({ enabled: true, apiKey: "sk-or-v1-abcdef123456", model: "" }),
    (err) => err.code === "OPENROUTER_CONFIG" && err.message.includes("OPENROUTER_MODEL")
  );
});

test("nenhuma requisição real ocorre quando desativado", async () => {
  let called = false;
  await assert.rejects(() =>
    streamChat({
      messages: [{ role: "user", content: "oi" }],
      onData: () => {},
      generation: GEN,
      openRouterConfig: { ...CFG, enabled: false },
      fetchImpl: async () => {
        called = true;
        return sseResponse(okStream);
      },
    })
  );
  assert.equal(called, false, "fetch não pode ser chamado com o provedor desativado");
});

test("cenário 10: usage do chunk final → métricas com tokens e custo", async () => {
  const usageStream = [
    'data: {"choices":[{"delta":{"content":"Olá"}}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":3,"total_tokens":15,"cost":0.00042}}',
    "data: [DONE]",
  ];
  const events = await run({ fetchImpl: async () => sseResponse(usageStream) });
  const done = events.find((e) => e.type === "done");
  assert.equal(done.metrics.promptEvalCount, 12);
  assert.equal(done.metrics.evalCount, 3);
  assert.equal(done.metrics.costUsd, 0.00042);
});

test("cenário 11: OPENROUTER_FALLBACK_MODEL → corpo usa lista models (fallback no provedor)", async () => {
  let capturedBody = null;
  await run({
    fetchImpl: async (_url, opts) => {
      capturedBody = JSON.parse(opts.body);
      return sseResponse(okStream);
    },
    openRouterConfig: { ...CFG, fallbackModel: "test/alternative" },
  });
  assert.deepEqual(capturedBody.models, ["test/model", "test/alternative"]);
  assert.equal(capturedBody.model, undefined, "sem campo model único quando há lista");
});

test("cenário 12: sem fallback configurado → corpo usa campo model simples", async () => {
  let capturedBody = null;
  await run({
    fetchImpl: async (_url, opts) => {
      capturedBody = JSON.parse(opts.body);
      return sseResponse(okStream);
    },
  });
  assert.equal(capturedBody.model, "test/model");
  assert.equal(capturedBody.models, undefined);
});

test("cenário 13: timeout de conexão distingue do timeout de inatividade", async () => {
  const never = (_url, opts) =>
    new Promise((_resolve, reject) => {
      opts.signal.addEventListener("abort", () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        reject(err);
      });
    });
  await assert.rejects(
    () => run({ fetchImpl: never, connectTimeoutMs: 40, timeoutMs: 5000 }),
    (err) => err.code === "OPENROUTER_TIMEOUT" && /conectar/i.test(err.message)
  );
});

test("cenário 14: max_tokens é enviado conforme o perfil de geração", async () => {
  let capturedBody = null;
  await run({
    fetchImpl: async (_url, opts) => {
      capturedBody = JSON.parse(opts.body);
      return sseResponse(okStream);
    },
    generation: { temperature: 0.55, numPredict: 160 },
  });
  assert.equal(capturedBody.max_tokens, 160);
});

test("cenário 14b: OPENROUTER_MAX_TOKENS > 0 aplica o teto (min numPredict, cap)", async () => {
  // numPredict do perfil (300) excede o teto (120) → deve enviar 120.
  let capturedBody = null;
  await run({
    fetchImpl: async (_url, opts) => {
      capturedBody = JSON.parse(opts.body);
      return sseResponse(okStream);
    },
    generation: { temperature: 0.55, numPredict: 300 },
    openRouterConfig: { ...CFG, maxTokens: 120 },
  });
  assert.equal(capturedBody.max_tokens, 120);
});

test("cenário 14c: OPENROUTER_MAX_TOKENS > numPredict não altera (min mantém numPredict)", async () => {
  // teto (500) > numPredict (160) → deve manter 160 (não estica até o teto).
  let capturedBody = null;
  await run({
    fetchImpl: async (_url, opts) => {
      capturedBody = JSON.parse(opts.body);
      return sseResponse(okStream);
    },
    generation: { temperature: 0.55, numPredict: 160 },
    openRouterConfig: { ...CFG, maxTokens: 500 },
  });
  assert.equal(capturedBody.max_tokens, 160);
});

test("cenário 14d: OPENROUTER_MAX_TOKENS = 0 (ou ausente) não aplica teto", async () => {
  let capturedBody = null;
  await run({
    fetchImpl: async (_url, opts) => {
      capturedBody = JSON.parse(opts.body);
      return sseResponse(okStream);
    },
    generation: { temperature: 0.55, numPredict: 160 },
    openRouterConfig: { ...CFG, maxTokens: 0 },
  });
  assert.equal(capturedBody.max_tokens, 160);
});

test("cenário 15: formato real do OpenRouter — usage DEPOIS do finish_reason (antes de [DONE])", async () => {
  // Reproduz o formato documentado em /docs/api_reference/streaming.md:
  // o finish_reason aparece duas vezes e o chunk de usage vem por último,
  // antes do [DONE]. O adaptador NÃO pode parar no 1º finish_reason.
  const realStream = [
    ": OPENROUTER PROCESSING",
    'data: {"choices":[{"delta":{"content":"Olá"}}]}',
    'data: {"choices":[{"delta":{"content":"!"}}]}',
    'data: {"choices":[{"delta":{"content":"","role":"assistant"},"finish_reason":"stop","native_finish_reason":"stop"}]}',
    'data: {"choices":[{"delta":{"content":"","role":"assistant"},"finish_reason":"stop","native_finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":2,"total_tokens":11,"cost":0.00031}}',
    "data: [DONE]",
  ];
  const events = await run({ fetchImpl: async () => sseResponse(realStream) });
  const done = events.find((e) => e.type === "done");
  assert.equal(done.metrics.promptEvalCount, 9, "usage DEPOIS do finish_reason deve ser capturado");
  assert.equal(done.metrics.evalCount, 2);
  assert.equal(done.metrics.costUsd, 0.00031);
  // Conteúdo não pode ser duplicado pelo segundo finish_reason.
  const content = events.filter((e) => e.type === "delta").map((e) => e.content).join("");
  assert.equal(content, "Olá!");
});

test("cenário 16: comentário SSE ': OPENROUTER PROCESSING' é ignorado sem virar malformada", async () => {
  const stream = [
    ": OPENROUTER PROCESSING",
    'data: {"choices":[{"delta":{"content":"ok"}}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    "data: [DONE]",
  ];
  const events = await run({ fetchImpl: async () => sseResponse(stream) });
  const content = events.filter((e) => e.type === "delta").map((e) => e.content).join("");
  assert.equal(content, "ok");
  assert.ok(events.some((e) => e.type === "done"), "não deve lançar OPENROUTER_MALFORMED");
});

test("cenário 17: stream sem [DONE] ainda captura usage quando presente antes do fim", async () => {
  // Algumas implementações podem fechar o stream sem [DONE]; o fim do stream
  // deve encerrar o loop e o usage já capturado deve ser reportado.
  const stream = [
    'data: {"choices":[{"delta":{"content":"oi"}}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1,"total_tokens":4,"cost":0.00005}}',
  ];
  const events = await run({ fetchImpl: async () => sseResponse(stream) });
  const done = events.find((e) => e.type === "done");
  assert.equal(done.metrics.promptEvalCount, 3);
  assert.equal(done.metrics.costUsd, 0.00005);
});
