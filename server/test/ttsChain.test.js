import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { synthesizeChain, buildChain } from "../src/services/ttsChain.js";
import { TtsError } from "../src/services/tts.js";

/**
 * Testes da cadeia de provedores de voz (migração Edge-TTS).
 *
 * 100% com injeção de dependências: nenhum Python real, nenhum fetch real,
 * nenhum crédito da ElevenLabs. Cobre os itens 1–7 da spec de testes:
 * edge primário, elevenlabs intocada, fallback, cache, falha total
 * controlada, regeneração evitada e timeout/retry limitado.
 */

const MP3_BYTES = Buffer.from([0xff, 0xf3, 0x64, 0x00, 1, 2, 3, 4]);

const EDGE_CFG = {
  voice: "pt-BR-AntonioNeural",
  timeoutMs: 20000,
  python: "",
  cacheDir: "unused-dir",
  cacheTtlMs: 3600000,
  cacheMaxFiles: 10,
};
const ELEVEN_CFG = {
  enabled: true,
  apiKey: "fake-key-for-tests-only",
  voiceId: "voice-test-0001",
  modelId: "eleven_flash_v2_5",
  timeoutMs: 20000,
};

/** Fábrica de cenários: conta chamadas e registra eventos. */
function scenario({
  edgeImpl,
  elevenImpl,
  cacheHit = null,
  cachePutCalls = [],
} = {}) {
  const calls = { edge: 0, eleven: 0, cacheGet: 0, providers: [], chunks: [] };
  const run = (overrides = {}) =>
    synthesizeChain({
      text: "Olá, senhor. Todos os sistemas estão operacionais.",
      ttsConfig: { primary: "edge", fallback: "elevenlabs" },
      edgeConfig: EDGE_CFG,
      elevenConfig: ELEVEN_CFG,
      onProvider: (name) => calls.providers.push(name),
      onChunk: (chunk) => calls.chunks.push(Buffer.from(chunk)),
      ...overrides,
      edgeFn: overrides.edgeFn ?? (async (p) => (calls.edge += 1, edgeImpl(p))),
      elevenFn:
        overrides.elevenFn ?? (async (p) => (calls.eleven += 1, elevenImpl(p))),
      cacheGetFn:
        overrides.cacheGetFn ??
        (async () => {
          calls.cacheGet += 1;
          return cacheHit;
        }),
      cachePutFn:
        overrides.cachePutFn ??
        (async (entry) => {
          cachePutCalls.push(entry);
          return true;
        }),
    });
  return { calls, run, cachePutCalls };
}

function edgeOk() {
  return async () => ({ bytes: MP3_BYTES.length, data: MP3_BYTES });
}
function elevenOk() {
  // Comporta-se como o synthesize() real: emite os bytes via onChunk.
  return async ({ onChunk } = {}) => {
    onChunk?.(MP3_BYTES);
    return { bytes: MP3_BYTES.length };
  };
}
function edgeFail(code) {
  return async () => {
    throw new TtsError(code, `falha simulada ${code}`, 0, "edge");
  };
}
function elevenFail(code) {
  return async () => {
    throw new TtsError(code, `falha simulada ${code}`, 0, "elevenlabs");
  };
}

afterEach(() => {
  /* cenários são puros: nada a restaurar */
});

// ---------------------------------------------------------------------------
// 1–2. Edge é o primário e a ElevenLabs NÃO é acionada
// ---------------------------------------------------------------------------

test("chain: Edge-TTS é o provedor principal e entrega os bytes", async () => {
  const s = scenario({ edgeImpl: edgeOk(), elevenImpl: elevenOk() });
  const result = await s.run();

  assert.equal(result.provider, "edge");
  assert.equal(result.bytes, MP3_BYTES.length);
  assert.equal(s.calls.edge, 1, "1 chamada ao Edge");
  assert.equal(s.calls.eleven, 0, "ElevenLabs intocada");
  assert.deepEqual(s.calls.providers, ["edge"], "onProvider anunciou edge");
  assert.equal(s.calls.chunks.length, 1, "chunk entregue ao pipe");
  assert.deepEqual([...s.calls.chunks[0]], [...MP3_BYTES]);
});

test("chain: ElevenLabs não é acionada quando o Edge funciona (mesmo com cache miss)", async () => {
  const s = scenario({ edgeImpl: edgeOk(), elevenImpl: elevenOk(), cacheHit: null });
  await s.run({ cache: true });

  assert.equal(s.calls.edge, 1);
  assert.equal(s.calls.eleven, 0, "cache miss NÃO leva ao fallback sem falha do Edge");
});

// ---------------------------------------------------------------------------
// 3. Falha do Edge aciona ElevenLabs
// ---------------------------------------------------------------------------

test("chain: falha transitória do Edge (com 1 retry) aciona a ElevenLabs", async () => {
  const s = scenario({ edgeImpl: edgeFail("TTS_TIMEOUT"), elevenImpl: elevenOk() });
  const result = await s.run();

  assert.equal(result.provider, "elevenlabs");
  assert.equal(s.calls.edge, 2, "exatamente 1 retry (2 tentativas) no Edge");
  assert.equal(s.calls.eleven, 1, "ElevenLabs chamada UMA vez");
  assert.equal(s.calls.providers.at(-1), "elevenlabs");
});

test("chain: falha NÃO transitória do Edge não gera retry e vai ao fallback", async () => {
  const s = scenario({
    edgeImpl: edgeFail("TTS_NOT_CONFIGURED"),
    elevenImpl: elevenOk(),
  });
  const result = await s.run();

  assert.equal(result.provider, "elevenlabs");
  assert.equal(s.calls.edge, 1, "sem retry em erro não transitório");
  assert.equal(s.calls.eleven, 1);
});

test("chain: retry do Edge é limitado a 1 — nunca infinito", async () => {
  const s = scenario({ edgeImpl: edgeFail("TTS_UNREACHABLE"), elevenImpl: elevenOk() });
  await s.run();

  assert.equal(s.calls.edge, 2, "teto de 2 tentativas no provedor primário");
});

// ---------------------------------------------------------------------------
// 4. Falha dos dois provedores → cache
// ---------------------------------------------------------------------------

test("chain: cache hit serve o áudio sem tocar em nenhum provedor", async () => {
  const cached = { data: MP3_BYTES, file: "fake.mp3" };
  const s = scenario({
    edgeImpl: edgeOk(),
    elevenImpl: elevenOk(),
    cacheHit: cached,
  });
  const result = await s.run({ cache: true });

  assert.equal(result.provider, "cache");
  assert.equal(s.calls.edge, 0, "Edge não precisa gerar de novo");
  assert.equal(s.calls.eleven, 0, "ElevenLabs intocada");
  assert.equal(s.calls.cacheGet, 1, "cache consultado");
  assert.equal(s.calls.chunks.length, 1, "áudio do cache entregue");
});

test("chain: falha total sem cache lança o erro do PRIMEIRO provedor (controlado)", async () => {
  const s = scenario({
    edgeImpl: edgeFail("TTS_TIMEOUT"),
    elevenImpl: elevenFail("TTS_CREDITS"),
  });

  await assert.rejects(s.run({ cache: true }), (error) => {
    assert.ok(error instanceof TtsError, "erro tipado (não crash genérico)");
    assert.equal(error.code, "TTS_TIMEOUT", "erro do provedor primário");
    assert.equal(error.provider, "edge");
    return true;
  });
  assert.equal(s.calls.edge, 2, "1 retry");
  assert.equal(s.calls.eleven, 1, "fallback tentado");
});

// ---------------------------------------------------------------------------
// 5. Falha de todos não derruba (rota responde erro seguro)
// ---------------------------------------------------------------------------

test("chain: aborto (cancelamento) propaga SEM retry e SEM fallback", async () => {
  const controller = new AbortController();
  const s = scenario({
    edgeImpl: async () => {
      controller.abort();
      const error = new Error("Aborted");
      error.name = "AbortError";
      throw error;
    },
    elevenImpl: elevenOk(),
  });

  await assert.rejects(s.run({ signal: controller.signal }), (error) => {
    assert.equal(error.name, "AbortError");
    return true;
  });
  assert.equal(s.calls.eleven, 0, "cancelamento não aciona o fallback");
  assert.equal(s.calls.edge, 1, "sem retry após aborto");
});

test("chain: cadeia vazia (none) responde TTS_NOT_CONFIGURED sem lançar erro genérico", async () => {
  const s = scenario({ edgeImpl: edgeOk(), elevenImpl: elevenOk() });
  await assert.rejects(
    s.run({ ttsConfig: { primary: "none", fallback: "none" } }),
    (error) => {
      assert.ok(error instanceof TtsError);
      assert.equal(error.code, "TTS_NOT_CONFIGURED");
      return true;
    }
  );
});

// ---------------------------------------------------------------------------
// 6. Cache evita regeneração
// ---------------------------------------------------------------------------

test("chain: síntese bem-sucedida com cache:true grava o cache na identidade do provedor", async () => {
  const puts = [];
  const s = scenario({ edgeImpl: edgeOk(), elevenImpl: elevenOk(), cachePutCalls: puts });
  await s.run({ cache: true });

  assert.equal(puts.length, 1, "1 gravação após sucesso");
  assert.equal(puts[0].provider, "edge");
  assert.equal(puts[0].voice, "pt-BR-AntonioNeural");
  assert.deepEqual([...puts[0].data], [...MP3_BYTES]);
});

test("chain: cache:false (conteúdo dinâmico) NUNCA lê nem grava cache", async () => {
  const puts = [];
  const s = scenario({ edgeImpl: edgeOk(), elevenImpl: elevenOk(), cachePutCalls: puts });
  await s.run({ cache: false });

  assert.equal(s.calls.cacheGet, 0, "agenda/clima/notícias não consultam cache");
  assert.equal(puts.length, 0, "nada é gravado");
});

test("chain: fallback ElevenLabs com cache:true também grava (identidade elevenlabs)", async () => {
  const puts = [];
  const s = scenario({
    edgeImpl: edgeFail("TTS_UNREACHABLE"),
    elevenImpl: elevenOk(),
    cachePutCalls: puts,
  });
  const result = await s.run({ cache: true });

  assert.equal(result.provider, "elevenlabs");
  assert.equal(puts.length, 1);
  assert.equal(puts[0].provider, "elevenlabs");
  assert.equal(puts[0].voice, ELEVEN_CFG.voiceId);
});

// ---------------------------------------------------------------------------
// 7. Timeouts/erros permanecem tipados ao longo da cadeia
// ---------------------------------------------------------------------------

test("chain: TTS_TIMEOUT do Edge chega à rota como TtsError com status 504 implícito", async () => {
  const s = scenario({
    edgeImpl: edgeFail("TTS_TIMEOUT"),
    elevenImpl: elevenFail("TTS_TIMEOUT"),
  });
  await assert.rejects(s.run(), (error) => {
    assert.equal(error.code, "TTS_TIMEOUT");
    return true;
  });
});

test("chain: erro inesperado (não TtsError) é convertido em falha segura", async () => {
  const s = scenario({
    edgeImpl: async () => {
      throw new TypeError("bug inesperado");
    },
    elevenImpl: elevenOk(),
  });
  const result = await s.run();

  assert.equal(result.provider, "elevenlabs", "cadeia segue mesmo com erro torto");
});

// ---------------------------------------------------------------------------
// buildChain (ordem/dedupe/none)
// ---------------------------------------------------------------------------

test("chain: buildChain monta ordem primary→fallback sem duplicatas e remove none", () => {
  assert.deepEqual(buildChain({ primary: "edge", fallback: "elevenlabs" }), [
    "edge",
    "elevenlabs",
  ]);
  assert.deepEqual(buildChain({ primary: "elevenlabs", fallback: "elevenlabs" }), [
    "elevenlabs",
  ]);
  assert.deepEqual(buildChain({ primary: "edge", fallback: "none" }), ["edge"]);
  assert.deepEqual(buildChain({ primary: "none", fallback: "none" }), []);
  assert.deepEqual(
    buildChain({ primary: "ELEVENLABS", fallback: " Edge " }),
    ["elevenlabs", "edge"],
    "normalização de caixa/espaço"
  );
});
