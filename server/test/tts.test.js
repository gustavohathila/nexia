import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { config } from "../src/config.js";
import { handleTts } from "../src/routes/tts.js";
import { handleChat } from "../src/routes/chat.js";
import { resetTtsBlock, getTtsBlockState } from "../src/services/tts.js";

/**
 * Testes da rota de voz (Fase 7) — ElevenLabs 100% simulado.
 * Nenhum crédito real é consumido: o fetch global é substituído.
 *
 * Cobre os 15 itens obrigatórios da spec + concorrência/cancelamento
 * avançados, a garantia de que a falha do TTS não afeta o Gemini,
 * e o tratamento do HTTP 402 real (payment_required + bloqueio de conta).
 */

const KEY = "fake-eleven-key-for-tests-only";
const VOICE = "test-voice-id-0001";

const saved = {};
let savedFetch = null;
let savedOpenRouterKey = null;
let savedOpenRouterModel = null;
let savedTtsPrimary = null;
let savedTtsFallback = null;
const state = {
  mode: "ok", // ok | http401 | http403 | http429 | quota | empty | http422 | reject | gated
  //    | http400_auth | http400_voice | http402_plan | http402_balance | pending
  upstreamCalls: [],
  gate: null,
  llmCalls: 0,
};

before(() => {
  for (const k of [
    "enabled", "apiKey", "voiceId", "modelId", "url",
    "timeoutMs", "maxChars", "maxConcurrent", "outputFormat", "blockCooldownMs",
  ]) {
    saved[k] = config.elevenlabs[k];
  }
  savedFetch = globalThis.fetch;
  savedOpenRouterKey = config.openRouter.apiKey;
  savedOpenRouterModel = config.openRouter.model;
  // Estes testes cobrem o provedor ELEVENLABS (Fase 7). Fixa a cadeia nele:
  // primary=fallback=none→apenas elevenlabs (dedupe), sem tocar no Edge real.
  savedTtsPrimary = config.tts.primary;
  savedTtsFallback = config.tts.fallback;
  config.tts.primary = "elevenlabs";
  config.tts.fallback = "none";
  globalThis.fetch = fakeFetch;
});

after(() => {
  globalThis.fetch = savedFetch;
  config.openRouter.apiKey = savedOpenRouterKey;
  config.openRouter.model = savedOpenRouterModel;
  config.tts.primary = savedTtsPrimary;
  config.tts.fallback = savedTtsFallback;
  for (const [k, v] of Object.entries(saved)) config.elevenlabs[k] = v;
  resetTtsBlock();
});

beforeEach(() => {
  config.tts.primary = "elevenlabs";
  config.tts.fallback = "none";
  Object.assign(config.elevenlabs, {
    enabled: true,
    apiKey: KEY,
    voiceId: VOICE,
    modelId: "eleven_flash_v2_5",
    timeoutMs: saved.timeoutMs,
    maxChars: saved.maxChars,
    maxConcurrent: saved.maxConcurrent,
    outputFormat: "mp3_22050_32",
    blockCooldownMs: saved.blockCooldownMs,
  });
  state.mode = "ok";
  state.upstreamCalls = [];
  state.gate = null;
  state.llmCalls = 0;
  resetTtsBlock(); // nenhum teste herda bloqueio de conta do anterior
  config.openRouter.apiKey = "sk-or-fake-key-for-tests-only";
  config.openRouter.model = "test/model";
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function audioResponse(bytes = [1, 2, 3, 4]) {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(bytes));
      controller.close();
    },
  });
  return { ok: true, status: 200, body: stream, text: async () => "" };
}

function errorResponse(status, detail) {
  return {
    ok: false,
    status,
    body: null,
    text: async () => JSON.stringify({ detail }),
  };
}

async function fakeFetch(url, opts = {}) {
  const u = String(url);

  if (u.includes("elevenlabs")) {
    state.upstreamCalls.push({ url: u, opts });
    switch (state.mode) {
      case "http401":
        return errorResponse(401, "invalid_api_key");
      case "http403":
        return errorResponse(403, "forbidden");
      case "http429":
        return errorResponse(429, "rate_limit_exceeded");
      case "quota":
        return errorResponse(401, "quota_exceeded: character limit reached");
      case "http422":
        return errorResponse(422, [{ msg: "text too short" }]);
      // HTTP 400 com authentication_error (api_key_id_used_as_api_key) — caso real
      case "http400_auth": {
        const body = JSON.stringify({
          detail: {
            type: "authentication_error",
            code: "api_key_id_used_as_api_key",
            message: "API key ID used as API key - only valid API keys can be used. API keys start with 'sk_' and are shown when the key is created or rotated.",
            status: "api_key_id_used_as_api_key",
          },
        });
        return { ok: false, status: 400, body: null, text: async () => body };
      }
      // HTTP 400 com voice_not_found — caso real quando o Voice ID não existe
      case "http400_voice": {
        const body = JSON.stringify({
          detail: {
            type: "invalid_request_error",
            code: "voice_not_found",
            message: "Voice not found with the given ID.",
            status: "voice_not_found",
          },
        });
        return { ok: false, status: 400, body: null, text: async () => body };
      }
      // HTTP 402 payment_required + paid_plan_required — CASO REAL da auditoria:
      // "Free users cannot use library voices via the API..." (voz de biblioteca
      // no plano gratuito). A chave está VÁLIDA: isto é restrição de plano.
      case "http402_plan": {
        const body = JSON.stringify({
          detail: {
            status: "payment_required",
            message:
              "Free users cannot use library voices via the API. Please upgrade your subscription to use this voice.",
            code: "paid_plan_required",
            type: "payment_required",
          },
        });
        return { ok: false, status: 402, body: null, text: async () => body };
      }
      // HTTP 402 payment_required genérico (falta de créditos/saldo).
      case "http402_balance": {
        const body = JSON.stringify({
          detail: {
            status: "payment_required",
            message: "Insufficient balance.",
            code: "insufficient_balance",
            type: "payment_required",
          },
        });
        return { ok: false, status: 402, body: null, text: async () => body };
      }
      case "empty":
        return {
          ok: true,
          status: 200,
          body: new ReadableStream({ start(c) { c.close(); } }),
          text: async () => "",
        };
      case "reject": {
        throw new TypeError("fetch failed");
      }
      case "gated":
        return new Promise((resolve) => {
          state.gate = () => resolve(audioResponse());
        });
      case "pending":
        // Fica pendente até o sinal abortar (testes de timeout/cancelamento).
        return new Promise((_, reject) => {
          opts.signal?.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
      default:
        return audioResponse();
    }
  }

  if (u.includes("openrouter")) {
    state.llmCalls += 1;
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        for (const line of [
          'data: {"choices":[{"delta":{"content":"Resposta do Gemini."}}]}',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
          "data: [DONE]",
        ]) controller.enqueue(encoder.encode(`${line}\n`));
        controller.close();
      },
    });
    return { ok: true, status: 200, body: stream, json: async () => ({}) };
  }

  throw new Error(`fetch inesperado no teste de tts: ${u}`);
}

class FakeReq extends EventEmitter {
  constructor(payload) {
    super();
    this.payload = payload;
    this.destroyed = false;
  }
  destroy() {
    this.destroyed = true;
  }
}

class FakeRes extends EventEmitter {
  constructor() {
    super();
    this.chunks = [];
    this.statusCode = null;
    this.headers = null;
    this.writableEnded = false;
    this.writableFinished = false;
    this.destroyed = false;
  }
  writeHead(status, headers) {
    this.statusCode = status;
    this.headers = headers;
  }
  write(chunk) {
    this.chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk));
    return true;
  }
  end(chunk) {
    if (chunk !== undefined && chunk !== null && chunk !== "") {
      this.chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    }
    this.writableEnded = true;
    this.writableFinished = true;
  }
  destroy() {
    this.destroyed = true;
  }
  body() {
    return Buffer.concat(this.chunks.map((c) => (typeof c === "string" ? Buffer.from(c) : c)));
  }
  json() {
    return JSON.parse(this.body().toString("utf8"));
  }
  events() {
    return this.body()
      .toString("utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }
}

async function runTts(payload, { raw } = {}) {
  const body = raw !== undefined ? raw : JSON.stringify(payload ?? { text: "Olá, mundo." });
  const req = new FakeReq(body);
  const res = new FakeRes();
  const promise = handleTts(req, res);
  queueMicrotask(() => {
    req.emit("data", Buffer.from(req.payload));
    req.emit("end");
  });
  await promise;
  return res;
}

// ---------------------------------------------------------------------------
// 1–4. Configuração
// ---------------------------------------------------------------------------

test("tts: configuração habilitada + requisição válida devolve áudio", async () => {
  const res = await runTts({ text: "Boa noite, senhor." });

  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Content-Type"], "audio/mpeg");
  assert.deepEqual([...res.body()], [1, 2, 3, 4], "bytes do áudio repassados");

  const call = state.upstreamCalls[0];
  assert.ok(call, "chamada ao ElevenLabs feita");
  assert.match(call.url, /\/v1\/text-to-speech\/test-voice-id-0001\/stream/);
  assert.match(call.url, /output_format=mp3_22050_32/);
  assert.equal(call.opts.headers["xi-api-key"], KEY, "chave vai só para o upstream");
  const sent = JSON.parse(call.opts.body);
  assert.equal(sent.model_id, "eleven_flash_v2_5");
  assert.equal(sent.text, "Boa noite, senhor.");
  assert.equal(sent.enable_logging, false);
});

test("tts: configuração desabilitada responde 503 TTS_DISABLED", async () => {
  config.elevenlabs.enabled = false;
  const res = await runTts({ text: "Alô." });
  assert.equal(res.statusCode, 503);
  assert.equal(res.json().error.code, "TTS_DISABLED");
  assert.equal(state.upstreamCalls.length, 0, "nenhuma chamada externa");
});

test("tts: API Key ausente responde 503 TTS_NOT_CONFIGURED", async () => {
  config.elevenlabs.apiKey = "";
  const res = await runTts({ text: "Alô." });
  assert.equal(res.statusCode, 503);
  assert.equal(res.json().error.code, "TTS_NOT_CONFIGURED");
  assert.equal(state.upstreamCalls.length, 0);
});

test("tts: Voice ID ausente responde 503 TTS_NOT_CONFIGURED", async () => {
  config.elevenlabs.voiceId = "";
  const res = await runTts({ text: "Alô." });
  assert.equal(res.statusCode, 503);
  assert.equal(res.json().error.code, "TTS_NOT_CONFIGURED");
  assert.equal(state.upstreamCalls.length, 0);
});

// ---------------------------------------------------------------------------
// 5–8. Erros do provedor (401/403/429/créditos)
// ---------------------------------------------------------------------------

test("tts: upstream 401 vira 502 TTS_AUTH sem expor a chave", async () => {
  state.mode = "http401";
  const res = await runTts({ text: "Oi." });
  assert.equal(res.statusCode, 502);
  assert.equal(res.json().error.code, "TTS_AUTH");
  assert.ok(!res.body().toString("utf8").includes(KEY), "chave ausente na resposta");
});

test("tts: upstream 403 vira 502 TTS_AUTH", async () => {
  state.mode = "http403";
  const res = await runTts({ text: "Oi." });
  assert.equal(res.statusCode, 502);
  assert.equal(res.json().error.code, "TTS_AUTH");
});

test("tts: upstream 429 vira 429 TTS_RATE_LIMIT", async () => {
  state.mode = "http429";
  const res = await runTts({ text: "Oi." });
  assert.equal(res.statusCode, 429);
  assert.equal(res.json().error.code, "TTS_RATE_LIMIT");
});

test("tts: limite de créditos (quota) vira 502 TTS_CREDITS", async () => {
  state.mode = "quota";
  const res = await runTts({ text: "Oi." });
  assert.equal(res.statusCode, 502);
  assert.equal(res.json().error.code, "TTS_CREDITS");
  assert.match(res.json().error.message, /créditos/i);
});

// ---------------------------------------------------------------------------
// 9–11. Timeout, conexão e resposta inválida
// ---------------------------------------------------------------------------

test("tts: timeout vira 504 TTS_TIMEOUT (sem retry)", async () => {
  state.mode = "pending";
  config.elevenlabs.timeoutMs = 30;
  const res = await runTts({ text: "Texto para ficar pendente." });
  assert.equal(res.statusCode, 504);
  assert.equal(res.json().error.code, "TTS_TIMEOUT");
  assert.equal(state.upstreamCalls.length, 1, "uma única tentativa");
});

test("tts: falha de conexão vira 502 TTS_UNREACHABLE", async () => {
  state.mode = "reject";
  const res = await runTts({ text: "Oi." });
  assert.equal(res.statusCode, 502);
  assert.equal(res.json().error.code, "TTS_UNREACHABLE");
});

test("tts: resposta inválida (vazia/422) vira 502 TTS_INVALID", async () => {
  state.mode = "empty";
  const empty = await runTts({ text: "Oi." });
  assert.equal(empty.statusCode, 502);
  assert.equal(empty.json().error.code, "TTS_INVALID");

  state.mode = "http422";
  const rejected = await runTts({ text: "Oi." });
  assert.equal(rejected.statusCode, 502);
  assert.equal(rejected.json().error.code, "TTS_INVALID");
});

// ---------------------------------------------------------------------------
// 12–14. Validação do payload
// ---------------------------------------------------------------------------

test("tts: texto vazio responde 400 TTS_TEXT_EMPTY", async () => {
  const res = await runTts({ text: "   " });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().error.code, "TTS_TEXT_EMPTY");
  assert.equal(state.upstreamCalls.length, 0);
});

test("tts: texto acima do limite responde 400 TTS_TEXT_TOO_LONG", async () => {
  const res = await runTts({ text: "a".repeat(config.elevenlabs.maxChars + 1) });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().error.code, "TTS_TEXT_TOO_LONG");
  assert.equal(state.upstreamCalls.length, 0, "nada sai para a API");
});

test("tts: JSON inválido responde 400 INVALID_JSON", async () => {
  const res = await runTts(null, { raw: "{nao-e-json" });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().error.code, "INVALID_JSON");
});

// ---------------------------------------------------------------------------
// 15. Concorrência
// ---------------------------------------------------------------------------

test("tts: limite de concorrência — segundo pedido recebe 429 TTS_BUSY", async () => {
  config.elevenlabs.maxConcurrent = 1;
  state.mode = "gated";

  const firstReq = new FakeReq(JSON.stringify({ text: "Primeiro trecho." }));
  const firstRes = new FakeRes();
  const first = handleTts(firstReq, firstRes);
  queueMicrotask(() => {
    firstReq.emit("data", Buffer.from(firstReq.payload));
    firstReq.emit("end");
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(state.upstreamCalls.length, 1, "primeira chamada em andamento");

  const second = await runTts({ text: "Segundo trecho." });
  assert.equal(second.statusCode, 429);
  assert.equal(second.json().error.code, "TTS_BUSY");
  assert.equal(state.upstreamCalls.length, 1, "segundo pedido não tocou a API");

  state.gate();
  await first;
  assert.equal(firstRes.statusCode, 200, "primeiro pedido completa normalmente");

  // Slot liberado: uma nova requisição volta a funcionar.
  state.mode = "ok";
  const third = await runTts({ text: "Terceiro trecho." });
  assert.equal(third.statusCode, 200);
});

// ---------------------------------------------------------------------------
// 16. Cancelamento
// ---------------------------------------------------------------------------

test("tts: cancelamento aborta o upstream e libera o slot", async () => {
  state.mode = "pending";
  const req = new FakeReq(JSON.stringify({ text: "Trecho que será cancelado." }));
  const res = new FakeRes();
  const promise = handleTts(req, res);
  queueMicrotask(() => {
    req.emit("data", Buffer.from(req.payload));
    req.emit("end");
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(state.upstreamCalls.length, 1);

  res.emit("close"); // cliente desconectou (nova mensagem/aba fechada)
  await promise;

  assert.equal(state.upstreamCalls[0].opts.signal.aborted, true, "fetch abortado");
  assert.ok(res.destroyed || !res.writableEnded, "nenhum áudio parcial entregue");

  state.mode = "ok";
  const afterCancel = await runTts({ text: "Novo pedido." });
  assert.equal(afterCancel.statusCode, 200, "slot de concorrência liberado");
});

// ---------------------------------------------------------------------------
// 17. Falha do TTS nunca afeta o Gemini
// ---------------------------------------------------------------------------

test("tts: falha de voz não derruba a resposta textual do Gemini", async () => {
  state.mode = "http401";
  const ttsRes = await runTts({ text: "Voz quebrada." });
  assert.equal(ttsRes.statusCode, 502);

  // Mesmo com a voz falhando, o chat segue produzindo o stream completo.
  state.mode = "ok";
  const chatReq = new FakeReq(JSON.stringify({ messages: [{ role: "user", content: "ok" }] }));
  const chatRes = new FakeRes();
  const chat = handleChat(chatReq, chatRes);
  queueMicrotask(() => {
    chatReq.emit("data", Buffer.from(chatReq.payload));
    chatReq.emit("end");
  });
  await chat;

  assert.equal(chatRes.statusCode, 200);
  const events = chatRes.events();
  assert.equal(events[0].type, "start");
  assert.ok(events.some((e) => e.type === "delta"), "texto chega normalmente");
  assert.ok(events.some((e) => e.type === "done"), "stream concluído");
  assert.equal(state.llmCalls, 1, "1 chamada ao Gemini");
});

// ---------------------------------------------------------------------------
// 18. HTTP 400 — authentication_error (api_key_id_used_as_api_key)
// ---------------------------------------------------------------------------

test("tts: HTTP 400 authentication_error vira 502 TTS_AUTH com mensagem diagnóstica", async () => {
  state.mode = "http400_auth";
  const res = await runTts({ text: "Olá." });
  assert.equal(res.statusCode, 502);
  const json = res.json();
  assert.equal(json.error.code, "TTS_AUTH", "autenticação recusada → TTS_AUTH");
  // Mensagem deve mencionar sk_ para orientar o diagnóstico, sem expor a chave
  assert.match(json.error.message, /sk_/i, "mensagem orienta sobre o formato da chave");
  assert.ok(!res.body().toString("utf8").includes(KEY), "chave ausente na resposta");
  assert.equal(state.upstreamCalls.length, 1, "uma única tentativa sem retry");
});

// ---------------------------------------------------------------------------
// 19. HTTP 400 — voice_not_found
// ---------------------------------------------------------------------------

test("tts: HTTP 400 voice_not_found vira 502 TTS_VOICE_NOT_FOUND", async () => {
  state.mode = "http400_voice";
  const res = await runTts({ text: "Olá." });
  assert.equal(res.statusCode, 502);
  const json = res.json();
  assert.equal(json.error.code, "TTS_VOICE_NOT_FOUND", "voz não encontrada → TTS_VOICE_NOT_FOUND");
  assert.match(json.error.message, /voice/i);
  assert.equal(state.upstreamCalls.length, 1);
});

// ---------------------------------------------------------------------------
// 20. Voice ID Isaías (fjYrCoyeYNBCYTQF6ax2) — validação estrutural
// ---------------------------------------------------------------------------

test("tts: Voice ID Isaías é enviado corretamente na URL e no config", async () => {
  const ISAIAS_VOICE_ID = "fjYrCoyeYNBCYTQF6ax2";
  config.elevenlabs.voiceId = ISAIAS_VOICE_ID;

  const res = await runTts({ text: "Bom dia, senhor." });
  assert.equal(res.statusCode, 200, "síntese bem-sucedida com voz Isaías (mock)");

  const call = state.upstreamCalls[0];
  assert.ok(call, "chamada feita ao ElevenLabs");
  assert.ok(
    call.url.includes(encodeURIComponent(ISAIAS_VOICE_ID)),
    "Voice ID Isaías presente na URL"
  );
  assert.equal(
    call.opts.headers["xi-api-key"],
    KEY,
    "chave vai só para o upstream, nunca ao frontend"
  );
});

// ---------------------------------------------------------------------------
// 21. Duas requisições — segmentação (esperado: 2 trechos distintos)
// ---------------------------------------------------------------------------

test("tts: duas requisições em sequência são trechos distintos da mesma resposta", async () => {
  // Simula o comportamento da fila de voz: 2 segmentos independentes,
  // cada um com seu próprio POST /api/tts. Não é duplicação — são trechos
  // distintos (a fila envia até maxConcurrentFetches=2 em paralelo).
  const r1 = runTts({ text: "Bom dia, senhor. O sistema está pronto." });
  const r2 = runTts({ text: "Como posso ajudá-lo hoje?" });
  const [res1, res2] = await Promise.all([r1, r2]);

  assert.equal(res1.statusCode, 200, "primeiro trecho gerado com sucesso");
  assert.equal(res2.statusCode, 200, "segundo trecho gerado com sucesso");
  assert.equal(
    state.upstreamCalls.length,
    2,
    "duas chamadas ao ElevenLabs — cada trecho é independente"
  );
  // Textos enviados devem ser diferentes
  const texts = state.upstreamCalls.map((c) => JSON.parse(c.opts.body).text);
  assert.notEqual(texts[0], texts[1], "os dois trechos são textos diferentes");
});

// ---------------------------------------------------------------------------
// 22. HTTP 402 payment_required + paid_plan_required (caso real da auditoria)
// ---------------------------------------------------------------------------

test("tts: HTTP 402 paid_plan_required vira 502 TTS_PLAN sem expor a chave", async () => {
  state.mode = "http402_plan";
  const res = await runTts({ text: "Olá, senhor." });

  assert.equal(res.statusCode, 502);
  const json = res.json();
  assert.equal(json.error.code, "TTS_PLAN", "restrição de plano → TTS_PLAN");
  assert.match(json.error.message, /plano/i, "mensagem explica a restrição de plano");
  assert.match(json.error.message, /upgrade|elevenlabs\.io/i, "orienta o procedimento");
  assert.ok(!res.body().toString("utf8").includes(KEY), "chave ausente na resposta");
  assert.equal(state.upstreamCalls.length, 1, "uma única tentativa sem retry");
  assert.ok(getTtsBlockState(), "402 abre o bloqueio de conta");
});

// ---------------------------------------------------------------------------
// 23. HTTP 402 genérico (falta de créditos)
// ---------------------------------------------------------------------------

test("tts: HTTP 402 de créditos vira 502 TTS_CREDITS", async () => {
  state.mode = "http402_balance";
  const res = await runTts({ text: "Olá." });

  assert.equal(res.statusCode, 502);
  assert.equal(res.json().error.code, "TTS_CREDITS", "falta de crédito → TTS_CREDITS");
  assert.match(res.json().error.message, /créditos/i);
  assert.equal(state.upstreamCalls.length, 1);
});

// ---------------------------------------------------------------------------
// 24. Bloqueio de conta: falha rápida SEM nova chamada à API
// ---------------------------------------------------------------------------

test("tts: bloqueio de conta — chamadas seguintes falham rápido sem tocar a API", async () => {
  state.mode = "http402_plan";
  const first = await runTts({ text: "Primeiro trecho." });
  assert.equal(first.statusCode, 502);
  assert.equal(first.json().error.code, "TTS_PLAN");
  assert.equal(state.upstreamCalls.length, 1, "1 chamada upstream até aqui");

  // Fila do frontend: novos trechos da mesma resposta/requisições seguintes.
  const second = await runTts({ text: "Segundo trecho." });
  const third = await runTts({ text: "Terceiro trecho." });

  assert.equal(second.statusCode, 502);
  assert.equal(second.json().error.code, "TTS_PLAN", "mesmo erro devolvido");
  assert.equal(third.statusCode, 502);
  assert.equal(
    state.upstreamCalls.length,
    1,
    "NENHUMA nova chamada ao upstream durante o bloqueio"
  );

  // Limpeza explícita volta ao normal (mesmo efeito de reiniciar o backend).
  resetTtsBlock();
  state.mode = "ok";
  const after = await runTts({ text: "Depois do reset." });
  assert.equal(after.statusCode, 200);
  assert.equal(state.upstreamCalls.length, 2);
});

// ---------------------------------------------------------------------------
// 25. Bloqueio expira por cooldown e síntese bem-sucedida o limpa
// ---------------------------------------------------------------------------

test("tts: bloqueio expira após o cooldown e a síntese válida o limpa", async () => {
  config.elevenlabs.blockCooldownMs = 25;
  state.mode = "http402_plan";
  await runTts({ text: "Sem plano." });
  assert.ok(getTtsBlockState(), "bloqueio ativo");

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(getTtsBlockState(), null, "cooldown expirado libera nova tentativa");

  state.mode = "ok";
  const ok = await runTts({ text: "Funciona de novo." });
  assert.equal(ok.statusCode, 200, "após o cooldown a síntese volta");
  assert.equal(state.upstreamCalls.length, 2, "1 do 402 + 1 da nova tentativa");
  assert.equal(getTtsBlockState(), null, "sucesso mantém o bloqueio limpo");
});

// ---------------------------------------------------------------------------
// 26. Falha de voz com 402 nunca afeta o Gemini (regra da Fase 7)
// ---------------------------------------------------------------------------

test("tts: 402 de plano não interrompe a resposta textual do Gemini", async () => {
  state.mode = "http402_plan";
  const ttsRes = await runTts({ text: "Voz sem plano." });
  assert.equal(ttsRes.statusCode, 502);
  assert.equal(ttsRes.json().error.code, "TTS_PLAN");

  state.mode = "ok";
  const chatReq = new FakeReq(JSON.stringify({ messages: [{ role: "user", content: "ok" }] }));
  const chatRes = new FakeRes();
  const chat = handleChat(chatReq, chatRes);
  queueMicrotask(() => {
    chatReq.emit("data", Buffer.from(chatReq.payload));
    chatReq.emit("end");
  });
  await chat;

  assert.equal(chatRes.statusCode, 200);
  const events = chatRes.events();
  assert.ok(events.some((e) => e.type === "delta"), "texto chega normalmente");
  assert.ok(events.some((e) => e.type === "done"), "stream concluído");
});
