import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { fetchTtsAudio } from "../src/services/api.js";
import { createSpeaker } from "../src/services/briefing/audio.js";
import { createVoiceController } from "../src/services/voice/queue.js";
import { voiceProviderLabel } from "../src/components/Copilot/voiceLabels.js";

/**
 * Testes da migração Edge-TTS no FRONTEND (itens 4, 6, 9, 10 da spec):
 *
 * - fetchTtsAudio: envia `cache:true` só quando pedido e lê o header
 *   X-TTS-Provider (devolve {url, provider});
 * - createSpeaker do briefing: repassa a flag de cache e expõe o provider
 *   no resultado (indicador do overlay);
 * - fila de voz: tolera {url, provider} e espelha o provider no snapshot
 *   (indicador discreto do chat);
 * - rótulos do indicador.
 *
 * Nenhum backend real: fetch e player são simulados.
 */

const MP3 = new Blob([Uint8Array.from([0xff, 0xf3, 0x64, 0x00, 1, 2, 3])], {
  type: "audio/mpeg",
});

let savedFetch = null;

beforeEach(() => {
  savedFetch = globalThis.fetch;
  // URL.createObjectURL não existe no Node: stub mínimo.
  if (typeof URL.createObjectURL !== "function") {
    URL.createObjectURL = (blob) => `blob:fake-${blob.size}-${Math.random().toString(36).slice(2)}`;
  }
});

afterEach(() => {
  globalThis.fetch = savedFetch;
});

function fakeTtsResponse({ provider = "edge", ok = true, body = null, status = 200 } = {}) {
  return async (url, opts = {}) => {
    fakeTtsResponse.lastCall = { url, opts };
    if (!ok) {
      return {
        ok: false,
        status,
        headers: { get: () => null },
        json: async () => body ?? { error: { code: "TTS_ERROR", message: "falha" } },
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: (name) => (name === "X-TTS-Provider" ? provider : null) },
      blob: async () => MP3,
    };
  };
}

// ---------------------------------------------------------------------------
// fetchTtsAudio — contrato {url, provider} + flag cache
// ---------------------------------------------------------------------------

test("tts-client: fetchTtsAudio devolve {url, provider} lendo X-TTS-Provider", async () => {
  globalThis.fetch = fakeTtsResponse({ provider: "edge" });
  const result = await fetchTtsAudio("Bom dia, senhor.");

  assert.equal(typeof result, "object", "não é mais string solta");
  assert.match(result.url, /^blob:/);
  assert.equal(result.provider, "edge");
  const body = JSON.parse(fakeTtsResponse.lastCall.opts.body);
  assert.deepEqual(body, { text: "Bom dia, senhor." }, "sem cache no corpo por padrão");
});

test("tts-client: provider elevenlabs/cache chega intacto (fallback/cache)", async () => {
  for (const provider of ["elevenlabs", "cache"]) {
    globalThis.fetch = fakeTtsResponse({ provider });
    const result = await fetchTtsAudio("Texto fixo.", { cache: true });
    assert.equal(result.provider, provider);
  }
});

test("tts-client: header ausente vira 'desconhecido' (não quebra)", async () => {
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    blob: async () => MP3,
  });
  const result = await fetchTtsAudio("Sem header.");
  assert.equal(result.provider, "desconhecido");
});

test("tts-client: cache:true marca o corpo — e SÓ nesse caso", async () => {
  globalThis.fetch = fakeTtsResponse();

  await fetchTtsAudio("Saudação fixa.", { cache: true });
  assert.deepEqual(JSON.parse(fakeTtsResponse.lastCall.opts.body), {
    text: "Saudação fixa.",
    cache: true,
  });

  await fetchTtsAudio("Resposta dinâmica.");
  assert.deepEqual(
    JSON.parse(fakeTtsResponse.lastCall.opts.body),
    { text: "Resposta dinâmica." },
    "conteúdo dinâmico nunca pede cache"
  );
});

test("tts-client: erro do backend vira ApiError com o code original", async () => {
  globalThis.fetch = fakeTtsResponse({
    ok: false,
    status: 503,
    body: { error: { code: "TTS_NOT_CONFIGURED", message: "sem provedor" } },
  });
  await assert.rejects(fetchTtsAudio("Oi."), (error) => {
    assert.equal(error.code, "TTS_NOT_CONFIGURED");
    return true;
  });
});

// ---------------------------------------------------------------------------
// createSpeaker (briefing) — cache repassado + provider no resultado
// ---------------------------------------------------------------------------

test("tts-client: speaker repassa cache:true ao fetch e devolve provider no resultado", async () => {
  let seenCache = null;
  const speaker = createSpeaker({
    fetchAudio: async (text, options) => {
      seenCache = options.cache;
      return { url: "blob:speaker", provider: "cache" };
    },
    createAudio: () => fakeAudio(),
  });

  const res = await speaker.speak("Olá, senhor. Todos os sistemas operam.", { cache: true });

  assert.equal(seenCache, true, "flag de cache chega ao backend");
  assert.equal(res.ok, true);
  assert.equal(res.provider, "cache");
  assert.equal(speaker.lastProvider, "cache", "último mecanismo registrado");
});

test("tts-client: speaker sem cache envia cache:false (clima/agenda/notícias)", async () => {
  let seenCache = "x";
  const speaker = createSpeaker({
    fetchAudio: async (t, options) => {
      seenCache = options.cache;
      return { url: "blob:din", provider: "edge" };
    },
    createAudio: () => fakeAudio(),
  });

  const res = await speaker.speak("Amanhã fará sol.");
  assert.equal(seenCache, false);
  assert.equal(res.provider, "edge");
});

test("tts-client: speaker continua aceitando string (contrato antigo/fakes)", async () => {
  const speaker = createSpeaker({
    fetchAudio: async () => "blob:antigo",
    createAudio: () => fakeAudio(),
  });
  const res = await speaker.speak("Compatibilidade.");
  assert.equal(res.ok, true);
  assert.equal(res.provider, null, "sem provider → null (fakes antigos)");
});

test("tts-client: falha total no fetch devolve {ok:false, reason:code} (briefing não trava)", async () => {
  const speaker = createSpeaker({
    fetchAudio: async () => {
      const error = new Error("sem voz");
      error.code = "TTS_UNREACHABLE";
      throw error;
    },
    createAudio: fakeAudio(),
  });

  const res = await speaker.speak("Sem voz nenhuma.");
  assert.equal(res.ok, false);
  assert.equal(res.reason, "TTS_UNREACHABLE");
  // O chamador (useBootSequence) usa fallbackDurationMs → legenda cronometrada.
});

// ---------------------------------------------------------------------------
// Fila de voz — provider no snapshot (indicador do chat)
// ---------------------------------------------------------------------------

function makeController(fetchAudio) {
  const snapshots = [];
  const ctrl = createVoiceController({
    fetchAudio,
    createPlayer: fakePlayer,
    onStateChange: (s) => snapshots.push(s),
    initialEnabled: true,
  });
  return { ctrl, snapshots };
}

test("tts-client: fila espelha o provider do segmento no snapshot", async () => {
  const { ctrl, snapshots } = makeController(async () => ({
    url: "blob:q1",
    provider: "edge",
  }));

  ctrl.start("r1");
  ctrl.push("r1", "Primeira resposta por voz.");
  ctrl.finish("r1");
  await settle();

  const last = snapshots.at(-1);
  assert.equal(last.provider, "edge", "indicador recebe o mecanismo ativo");
  ctrl.cancelAll();
});

test("tts-client: fila tolera retorno string antigo (provider null, sem quebrar)", async () => {
  const { ctrl, snapshots } = makeController(async () => "blob:legado");

  ctrl.start("r1");
  ctrl.push("r1", "Resposta legada.");
  ctrl.finish("r1");
  await settle();

  const last = snapshots.at(-1);
  assert.equal(last.provider, null, "sem provider → null (UI fica discreta)");
  ctrl.cancelAll();
});

test("tts-client: fallback elevenlabs aparece no snapshot (mecanismo alternativo)", async () => {
  const { ctrl, snapshots } = makeController(async () => ({
    url: "blob:q2",
    provider: "elevenlabs",
  }));

  ctrl.start("r1");
  ctrl.push("r1", "Resposta com fallback.");
  ctrl.finish("r1");
  await settle();

  assert.equal(snapshots.at(-1).provider, "elevenlabs");
  ctrl.cancelAll();
});

// ---------------------------------------------------------------------------
// Rótulos
// ---------------------------------------------------------------------------

test("tts-client: rótulos do indicador cobrem os 4 estados da spec", () => {
  assert.equal(voiceProviderLabel("edge"), "edge-tts");
  assert.equal(voiceProviderLabel("elevenlabs"), "elevenlabs");
  assert.equal(voiceProviderLabel("cache"), "cache");
  assert.equal(voiceProviderLabel("outro"), "", "estado desconhecido → sem ruído");
  assert.equal(voiceProviderLabel(null), "");
});

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

function fakeAudio() {
  const listeners = {};
  return {
    listeners,
    src: "",
    addEventListener: (name, fn) => {
      listeners[name] = fn;
    },
    removeEventListener: () => {},
    pause: () => {},
    load: () => {},
    removeAttribute: () => {},
    play() {
      // Termina imediatamente (síncrono) para o teste não pendurar.
      queueMicrotask(() => listeners.ended?.());
      return Promise.resolve();
    },
  };
}

function fakePlayer({ onEnded, onError } = {}) {
  return {
    src: "",
    play() {
      queueMicrotask(() => onEnded?.());
      return Promise.resolve();
    },
    pause: () => {},
    stop: () => {},
    _fail: () => onError?.(),
  };
}

/** Dá 2 turnos ao microtask/timer queue (promessas da fila). */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 20));
}
