/**
 * Áudio do protocolo de inicialização — Fase 8.
 *
 * Dois controladores pequenos, fora do React (o hook só os aciona):
 *
 * 1. `createMusicController` — música de fundo local (GET /api/briefing/music)
 *    com FADE de entrada, DUCKING durante as falas e fade-out no fim.
 *    Ausência de arquivo/erro de reprodução NUNCA derruba o protocolo:
 *    `start()` devolve false e o briefing segue sem música.
 *
 * 2. `createSpeaker` — fala do J.A.R.V.I.S. Reutiliza a integração TTS já
 *    existente (`fetchTtsAudio` → POST /api/tts → ElevenLabs, MESMA voz do
 *    chat). Não há segundo provedor nem novo endpoint: só orquestração.
 *    Reprodução estritamente SEQUENCIAL (uma fala por vez, await do fim),
 *    o que impede sobreposição por construção.
 *
 * Autoplay: todo áudio começa a tocar a partir do clique em INICIAR NexIA
 * (gesto explícito do usuário), conforme a política dos navegadores.
 */

import { fetchTtsAudio } from "../api.js";

/** Passo do ramp de volume (ms) — leve o bastante para não custar CPU. */
const RAMP_STEP_MS = 50;

function wait(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function revoke(url) {
  if (typeof url !== "string" || url === "") return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    /* URL já revogada */
  }
}

/* ========================================================================== */
/* Música de fundo                                                            */
/* ========================================================================== */

/**
 * @param {object} [options]
 * @param {string} [options.src]        URL da música ("" → indisponível)
 * @param {number} [options.baseVolume] volume normal (0..1)
 * @param {number} [options.duckVolume] volume durante a fala (0..1)
 * @param {() => HTMLMediaElement} [options.createAudio]
 */
export function createMusicController({
  src = "",
  baseVolume = 0.55,
  duckVolume = 0.1,
  createAudio = () => new Audio(),
  // DIAGNÓSTICO (hotfix Fase 8): recebe linhas de depuração. Silencioso por
  // padrão — não altera o contrato de start()/duck()/unduck().
  onDiagnostic = null,
} = {}) {
  const audio = createAudio();
  let active = false;
  let current = 0;
  let rampTimer = null;

  /** Emite uma linha de diagnóstico se houver ouvinte. Nunca lança. */
  const diag = (info) => {
    if (typeof onDiagnostic !== "function") return;
    try {
      onDiagnostic(info);
    } catch {
      /* diagnóstico nunca derruba o protocolo */
    }
  };

  // 404/arquivo ausente: o `error` chega como EVENTO (às vezes depois de
  // play() resolver). Marcamos como inativo para não "restaurar" volume
  // sobre um elemento que não está tocando.
  const onMediaError = () => {
    // MEDIA_ERR_* : 1=abortado 2=erro de rede 3=decode 4=src não suportado
    const code = Number(audio?.error?.code ?? 0);
    diag({
      fase: "media-error",
      codigoMedia: code || null,
      detalhe: code === 1 ? "pedido abortado"
        : code === 2 ? "erro de rede (404/403 no arquivo?)"
        : code === 3 ? "falha ao decodificar o áudio"
        : code === 4 ? "formato/src não suportado pelo navegador"
        : "erro de mídia desconhecido",
    });
    active = false;
    stopRamp();
  };
  if (typeof audio?.addEventListener === "function") {
    audio.addEventListener("error", onMediaError);
  }

  const setVolume = (value) => {
    current = Math.max(0, Math.min(1, value));
    try {
      audio.volume = current;
    } catch {
      /* elemento já descartado */
    }
  };

  const stopRamp = () => {
    if (rampTimer !== null) {
      clearInterval(rampTimer);
      rampTimer = null;
    }
  };

  const rampTo = (target, ms) => {
    stopRamp();
    const from = current;
    const delta = target - from;
    if (ms <= RAMP_STEP_MS || Math.abs(delta) < 0.005) {
      setVolume(target);
      return;
    }
    const steps = Math.round(ms / RAMP_STEP_MS);
    let step = 0;
    rampTimer = setInterval(() => {
      step += 1;
      setVolume(from + (delta * step) / steps);
      if (step >= steps) {
        stopRamp();
        setVolume(target);
      }
    }, RAMP_STEP_MS);
  };

  const hardStop = () => {
    stopRamp();
    active = false;
    try {
      audio.pause();
      audio.currentTime = 0;
      audio.removeAttribute("src");
      audio.load();
    } catch {
      /* elemento já descartado */
    }
  };

  return {
    /** Tenta iniciar a música (chamar DENTRO do gesto do usuário). */
    async start() {
      if (active) return true;
      if (!src) {
        diag({ fase: "start", resultado: "sem-url", detalhe: "BRIEFING_MUSIC_URL vazia" });
        return false;
      }
      try {
        audio.loop = true;
        audio.preload = "auto";
        audio.src = src;
        setVolume(0);
        await audio.play();
        active = true;
        rampTo(baseVolume, 600);
        diag({ fase: "start", resultado: "tocando", volumeBase: baseVolume });
        return true;
      } catch (error) {
        active = false;
        hardStop();
        const name = error?.name ?? "";
        diag({
          fase: "start",
          resultado: "falhou",
          detalhe: name === "NotAllowedError"
            ? "autoplay bloqueado pelo navegador (fora de gesto do usuário)"
            : name === "NotSupportedError"
              ? "navegador não suporta o formato/servido"
              : name === "AbortError"
                ? "reprodução abortada"
                : name || String(error?.message ?? error),
        });
        return false;
      }
    },

    /** Abaixa a música enquanto o J.A.R.V.I.S. fala (audio ducking). */
    duck() {
      if (active) rampTo(duckVolume, 300);
    },

    /** Restaura o volume gradualmente após a fala. */
    unduck() {
      if (active) rampTo(baseVolume, 600);
    },

    /** Fade-out suave e parada (fim do briefing ou interrupção). */
    async fadeOutAndStop(ms = 800) {
      if (!active) {
        hardStop();
        return;
      }
      rampTo(0, ms);
      await wait(ms + 80);
      hardStop();
    },

    /** Parada imediata (desmontagem). */
    stop() {
      hardStop();
    },

    /** Diagnóstico/testes. */
    get active() {
      return active;
    },
    get volume() {
      return current;
    },
  };
}

/* ========================================================================== */
/* Locutor (TTS existente)                                                    */
/* ========================================================================== */

/**
 * Reproduz UM texto por vez e resolve somente quando a fala termina.
 * Falha em qualquer ponto devolve { ok:false, reason } — o chamador decide
 * a degradação (legenda cronometrada) e o protocolo NUNCA trava.
 *
 * @param {object} [options]
 * @param {typeof fetchTtsAudio} [options.fetchAudio]
 * @param {() => HTMLMediaElement} [options.createAudio]
 */
export function createSpeaker({ fetchAudio = fetchTtsAudio, createAudio = () => new Audio() } = {}) {
  // Fala em andamento: guarda o cancelador para que `cancel()` resolva a
  // promise (senão o orquestrador ficaria preso num await eterno).
  let pending = null;
  // Último mecanismo que gerou áudio (edge|elevenlabs|cache) — o hook usa
  // para o indicador discreto/estado de "voz indisponível".
  let lastProvider = null;

  /**
   * @param {string} text
   * @param {object} [options]
   * @param {AbortSignal} [options.signal]
   * @param {boolean} [options.cache] true → frase FIXA (saudação/encerramento
   *   e frases fixas do briefing): o backend pode servir do cache. Conteúdo
   *   dinâmico (clima/agenda/notícias) NUNCA deve marcar cache.
   * @returns {Promise<{ok: boolean, skipped?: boolean, reason?: string|null, provider?: string|null}>}
   */
  async function speak(text, { signal, cache = false } = {}) {
    const clean = String(text ?? "").trim();
    if (!clean) return { ok: true, skipped: true };
    if (signal?.aborted) return { ok: false, reason: "aborted" };

    let fetched = null;
    try {
      fetched = await fetchAudio(clean, { signal, cache });
    } catch (error) {
      if (error?.name === "AbortError" || signal?.aborted) return { ok: false, reason: "aborted" };
      return { ok: false, reason: error?.code ?? "tts" };
    }

    // Contrato: string (antigo/fakes) OU { url, provider }.
    const url = typeof fetched === "string" ? fetched : fetched?.url;
    const provider = typeof fetched === "string" ? null : (fetched?.provider ?? null);
    if (provider) lastProvider = provider;

    if (signal?.aborted) {
      revoke(url);
      return { ok: false, reason: "aborted", provider };
    }
    if (typeof url !== "string" || url === "") {
      return { ok: false, reason: "tts", provider };
    }

    const audio = createAudio();
    let settled = false;

    return new Promise((resolve) => {
      const cleanup = () => {
        audio.removeEventListener("ended", onEnded);
        audio.removeEventListener("error", onError);
        signal?.removeEventListener("abort", onAbort);
        try {
          audio.pause();
          audio.removeAttribute("src");
          audio.load();
        } catch {
          /* elemento já descartado */
        }
        if (pending?.audio === audio) pending = null;
        revoke(url);
      };

      const done = (ok, reason) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ ok, reason, provider });
      };

      const onEnded = () => done(true, null);
      const onError = () => done(false, "playback");
      const onAbort = () => {
        try {
          audio.pause();
        } catch {
          /* elemento já descartado */
        }
        done(false, "aborted");
      };

      audio.addEventListener("ended", onEnded);
      audio.addEventListener("error", onError);
      signal?.addEventListener("abort", onAbort);
      // Guarda ANTES de tocar: play() pode resolver/rejeitar de forma síncrona.
      pending = { audio, cancel: onAbort };

      audio.src = url;
      let playResult;
      try {
        playResult = audio.play();
      } catch {
        done(false, "playback");
        return;
      }
      Promise.resolve(playResult).catch((error) => {
        if (error?.name === "NotAllowedError") done(false, "blocked");
        else if (error?.name === "AbortError") done(false, "aborted");
        else done(false, "playback");
      });
    });
  }

  return {
    speak,
    /** Último mecanismo de voz observado (diagnóstico/indicador). */
    get lastProvider() {
      return lastProvider;
    },
    /** Interrompe a fala em andamento e RESOLVE a promise pendente. */
    cancel() {
      const active = pending;
      if (!active) return;
      active.cancel();
    },
  };
}

/**
 * Duração de leitura estimada (ms) usada APENAS quando o TTS falha —
 * mantém a legenda visível tempo suficiente para ser lida.
 */
export function fallbackDurationMs(text, { perCharMs = 65, minMs = 2600, maxMs = 12000 } = {}) {
  const length = String(text ?? "").trim().length;
  if (length === 0) return minMs;
  return Math.min(maxMs, Math.max(minMs, length * perCharMs));
}
