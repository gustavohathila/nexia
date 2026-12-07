import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { config } from "../src/config.js";
import { handleTts } from "../src/routes/tts.js";
import { handleChat } from "../src/routes/chat.js";
import { TtsError } from "../src/services/tts.js";

/**
 * Testes da rota POST /api/tts na configuração EDGE-PRIMÁRIA (migração).
 *
 * A síntese é 100% injetada (`deps.synthesizeFn`): nenhum Python real,
 * nenhum fetch, nenhum crédito. Cobre os itens 1, 5 e 10 da spec:
 * header X-TTS-Provider, flag `cache`, falha total respondendo erro
 * controlado sem afetar o chat NDJSON.
 */

const MP3 = Buffer.from([0xff, 0xf3, 0x64, 0x00, 5, 6, 7]);

const saved = {};
let savedMaxConcurrent = 2;
before(() => {
  saved.primary = config.tts.primary;
  saved.fallback = config.tts.fallback;
  savedMaxConcurrent = config.elevenlabs.maxConcurrent;
});

after(() => {
  config.tts.primary = saved.primary;
  config.tts.fallback = saved.fallback;
  config.elevenlabs.maxConcurrent = savedMaxConcurrent;
});

beforeEach(() => {
  config.tts.primary = "edge";
  config.tts.fallback = "elevenlabs";
  config.elevenlabs.maxConcurrent = savedMaxConcurrent;
});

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
    this.chunks.push(Buffer.from(chunk));
    return true;
  }
  end(chunk) {
    if (chunk) this.chunks.push(Buffer.from(chunk));
    this.writableEnded = true;
    this.writableFinished = true;
  }
  destroy() {
    this.destroyed = true;
  }
  body() {
    return Buffer.concat(this.chunks);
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

async function runTts(payload, { synthesizeFn, raw } = {}) {
  const body = raw !== undefined ? raw : JSON.stringify(payload ?? { text: "Olá." });
  const req = new FakeReq(body);
  const res = new FakeRes();
  const promise = handleTts(req, res, { synthesizeFn });
  queueMicrotask(() => {
    req.emit("data", Buffer.from(req.payload));
    req.emit("end");
  });
  await promise;
  return res;
}

/** Síntese padrão bem-sucedida que anuncia o provedor igual à cadeia real. */
function okSynthesize({ provider = "edge", announce = true } = {}) {
  return async ({ onProvider, onChunk, cache }) => {
    if (announce) onProvider?.(provider);
    onChunk?.(MP3);
    return { bytes: MP3.length, provider, cacheSeen: cache };
  };
}

// ---------------------------------------------------------------------------
// 1/10. Header do provedor ativo (indicador discreto da UI)
// ---------------------------------------------------------------------------

test("tts-rota: sucesso com edge anuncia X-TTS-Provider: edge", async () => {
  const res = await runTts({ text: "Bom dia, senhor." }, { synthesizeFn: okSynthesize() });

  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Content-Type"], "audio/mpeg");
  assert.equal(res.headers["X-TTS-Provider"], "edge");
  assert.deepEqual([...res.body()], [...MP3]);
});

test("tts-rota: fallback anuncia X-TTS-Provider: elevenlabs", async () => {
  const res = await runTts(
    { text: "Bom dia, senhor." },
    { synthesizeFn: okSynthesize({ provider: "elevenlabs" }) }
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["X-TTS-Provider"], "elevenlabs");
});

test("tts-rota: cache anuncia X-TTS-Provider: cache", async () => {
  const res = await runTts(
    { text: "Bom dia, senhor.", cache: true },
    { synthesizeFn: okSynthesize({ provider: "cache" }) }
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["X-TTS-Provider"], "cache");
});

// ---------------------------------------------------------------------------
// Flag cache (whitelist)
// ---------------------------------------------------------------------------

test("tts-rota: cache:true chega à cadeia como true", async () => {
  let seen = null;
  await runTts(
    { text: "Saudação fixa.", cache: true, extraneous: "ignorado" },
    {
      synthesizeFn: async ({ onProvider, onChunk, cache }) => {
        seen = cache;
        onProvider?.("cache");
        onChunk?.(MP3);
        return { bytes: MP3.length };
      },
    }
  );
  assert.equal(seen, true);
});

test("tts-rota: sem cache no corpo → cadeia recebe false (conteúdo dinâmico nunca cacheia)", async () => {
  let seen = "não-chamado";
  await runTts({ text: "Resposta dinâmica qualquer." }, {
    synthesizeFn: async ({ onProvider, onChunk, cache }) => {
      seen = cache;
      onProvider?.("edge");
      onChunk?.(MP3);
      return { bytes: MP3.length };
    },
  });
  assert.equal(seen, false);
});

test("tts-rota: cache com valor torto ('sim'/1/objeto) é normalizado para false", async () => {
  for (const bad of ["sim", 1, {}, [], "true"]) {
    let seen = "x";
    await runTts({ text: "Texto.", cache: bad }, {
      synthesizeFn: async ({ onProvider, onChunk, cache }) => {
        seen = cache;
        onProvider?.("edge");
        onChunk?.(MP3);
        return { bytes: MP3.length };
      },
    });
    assert.equal(seen, false, `valor ${JSON.stringify(bad)} não ativa cache`);
  }
});

// ---------------------------------------------------------------------------
// 5. Falha total não derruba o backend
// ---------------------------------------------------------------------------

test("tts-rota: falha de todos os provedores responde erro controlado (504/502)", async () => {
  const cases = [
    ["TTS_TIMEOUT", 504],
    ["TTS_UNREACHABLE", 502],
    ["TTS_NOT_CONFIGURED", 503],
    ["TTS_CREDITS", 502],
    ["TTS_ERROR", 502],
  ];
  for (const [code, status] of cases) {
    const res = await runTts({ text: "Sem voz." }, {
      synthesizeFn: async () => {
        throw new TtsError(code, `falha ${code}`, 0, "edge");
      },
    });
    assert.equal(res.statusCode, status, `${code} → HTTP ${status}`);
    assert.equal(res.json().error.code, code);
    assert.ok(!res.destroyed, "resposta JSON entregue (não connection reset)");
  }
});

test("tts-rota: erro inesperado (não TtsError) também vira resposta segura", async () => {
  const res = await runTts({ text: "Bug." }, {
    synthesizeFn: async () => {
      throw new TypeError("bug não previsto");
    },
  });
  assert.equal(res.statusCode, 502);
  assert.equal(res.json().error.code, "TTS_ERROR");
  assert.ok(!res.body().toString("utf8").includes("bug não previsto"), "detalhe interno oculto");
});

test("tts-rota: após falha total, a próxima requisição funciona (sem estado envenenado)", async () => {
  let fail = true;
  const synth = async ({ onProvider, onChunk }) => {
    if (fail) throw new TtsError("TTS_UNREACHABLE", "offline", 0, "edge");
    onProvider?.("edge");
    onChunk?.(MP3);
    return { bytes: MP3.length };
  };

  const bad = await runTts({ text: "Primeira." }, { synthesizeFn: synth });
  assert.equal(bad.statusCode, 502);

  fail = false;
  const good = await runTts({ text: "Segunda." }, { synthesizeFn: synth });
  assert.equal(good.statusCode, 200, "slot liberado e fluxo normal restaurado");
  assert.equal(good.headers["X-TTS-Provider"], "edge");
});

// ---------------------------------------------------------------------------
// 13. NDJSON do chat nunca sofre regressão com a rota de voz falhando
// ---------------------------------------------------------------------------

test("tts-rota: voz em falha total não afeta o stream NDJSON do chat", async () => {
  config.openRouter.apiKey = "sk-or-fake-key-for-tests-only";
  config.openRouter.model = "test/model";

  // Fetch falso apenas para o OpenRouter (nenhuma chamada externa real).
  const savedFetch = globalThis.fetch;
  const encoder = new TextEncoder();
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
    body: new ReadableStream({
      start(controller) {
        for (const line of [
          'data: {"choices":[{"delta":{"content":"Resposta do Gemini."}}]}',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
          "data: [DONE]",
        ]) controller.enqueue(encoder.encode(`${line}\n`));
        controller.close();
      },
    }),
  });

  try {
    const ttsRes = await runTts({ text: "Voz quebrada." }, {
      synthesizeFn: async () => {
        throw new TtsError("TTS_UNREACHABLE", "sem rede", 0, "edge");
      },
    });
    assert.equal(ttsRes.statusCode, 502);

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
    assert.ok(events.some((e) => e.type === "delta"), "delta chega");
    assert.ok(events.some((e) => e.type === "done"), "stream concluído");
  } finally {
    globalThis.fetch = savedFetch;
  }
});

// ---------------------------------------------------------------------------
// Validação permanece intacta na configuração edge
// ---------------------------------------------------------------------------

test("tts-rota: validações (vazio/longo/JSON) valem também com primary=edge", async () => {
  const empty = await runTts({ text: "   " }, { synthesizeFn: okSynthesize() });
  assert.equal(empty.statusCode, 400);
  assert.equal(empty.json().error.code, "TTS_TEXT_EMPTY");

  const long = await runTts(
    { text: "a".repeat(config.elevenlabs.maxChars + 1) },
    { synthesizeFn: okSynthesize() }
  );
  assert.equal(long.statusCode, 400);
  assert.equal(long.json().error.code, "TTS_TEXT_TOO_LONG");

  const badJson = await runTts(null, { raw: "{quebrado", synthesizeFn: okSynthesize() });
  assert.equal(badJson.statusCode, 400);
  assert.equal(badJson.json().error.code, "INVALID_JSON");
});

test("tts-rota: concorrência máxima responde 429 TTS_BUSY com primary=edge", async () => {
  config.elevenlabs.maxConcurrent = 1;
  let release = null;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const synth = async ({ onProvider, onChunk }) => {
    await gate;
    onProvider?.("edge");
    onChunk?.(MP3);
    return { bytes: MP3.length };
  };

  const req1 = new FakeReq(JSON.stringify({ text: "Primeiro trecho." }));
  const res1 = new FakeRes();
  const first = handleTts(req1, res1, { synthesizeFn: synth });
  queueMicrotask(() => {
    req1.emit("data", Buffer.from(req1.payload));
    req1.emit("end");
  });
  await new Promise((r) => setTimeout(r, 10));

  const second = await runTts({ text: "Segundo trecho." }, { synthesizeFn: synth });
  assert.equal(second.statusCode, 429);
  assert.equal(second.json().error.code, "TTS_BUSY");

  release();
  await first;
  assert.equal(res1.statusCode, 200, "primeiro completa normalmente");
});
