import { createSegmenter } from "./segmenter.js";

/**
 * Fila de áudio da Fase 7 — lógica pura, sem DOM (o player é injetado).
 *
 * Comportamento:
 * - UMA resposta ativa por vez: `start()` de uma resposta nova cancela a
 *   anterior (áudio para, requisições abortadas, URLs revogadas).
 * - Segmentos são buscados com prefetch limitado e tocados UM por vez,
 *   na ordem original — sem sobreposição, com auto-avanço.
 * - Erro em um segmento NÃO trava a fila: o trecho é marcado e a reprodução
 *   segue para o próximo; o erro fica visível no estado.
 * - `cancel()`/`setEnabled(false)` liberam as object URLs (memória).
 * - Nada aqui afeta o texto do chat: é um caminho independente.
 */

export const DEFAULT_MAX_PENDING = 40;
export const DEFAULT_MAX_CONCURRENT_FETCHES = 2;

const IDLE_STATES = new Set(["queued", "fetching", "ready"]);

// Erros de conta/créditos do ElevenLabs (HTTP 402): não adianta buscar os
// próximos trechos — o backend já responde em falha rápida. Os pendentes são
// descartados e o TEXTO DO CHAT segue intacto (a voz é caminho paralelo).
const ACCOUNT_BLOCK_CODES = new Set(["TTS_PLAN", "TTS_CREDITS"]);

export function createVoiceController({
  fetchAudio,
  createPlayer,
  onStateChange,
  revokeUrl = (url) => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* URL já inválida */
    }
  },
  newSegmenter = createSegmenter,
  initialEnabled = false,
  maxPending = DEFAULT_MAX_PENDING,
  maxConcurrentFetches = DEFAULT_MAX_CONCURRENT_FETCHES,
} = {}) {
  if (typeof fetchAudio !== "function") throw new TypeError("createVoiceController: fetchAudio obrigatório");
  if (typeof createPlayer !== "function") throw new TypeError("createVoiceController: createPlayer obrigatório");

  let enabled = Boolean(initialEnabled);
  let activeResponseId = null;
  let error = null; // { code, message } da última falha
  let needsUnlock = false; // autoplay bloqueado pelo navegador
  let paused = false;
  let playing = null; // segmento no player
  let fetching = 0;
  let seq = 0;
  // Erro de conta/créditos detectado: novos trechos da resposta não vão à API
  // (o backend também responde em falha rápida). Zera em cada nova resposta.
  let accountBlocked = false;

  /** id → { id, segmenter, segments[], error, finished } */
  const responses = new Map();

  const player = createPlayer({
    onEnded: () => handleEnded(),
    onError: () => handlePlaybackError(),
  });

  // -------------------------------------------------------------------------
  // Estado observável (espelhado no React via onStateChange)
  // -------------------------------------------------------------------------

  function responseStatus(r) {
    if (!r || r.segments.length === 0) return "idle";
    if (playing && playing.responseId === r.id) return paused ? "paused" : "playing";
    if (r.segments.some((s) => IDLE_STATES.has(s.state))) return "generating";
    if (r.segments.some((s) => s.state === "done")) return "done";
    if (r.segments.some((s) => s.state === "error")) return "error";
    return "idle";
  }

  function overallStatus() {
    if (!enabled) return "off";
    if (playing) return paused ? "paused" : "playing";
    for (const r of responses.values()) {
      if (r.segments.some((s) => IDLE_STATES.has(s.state))) return "generating";
    }
    if (error) return "error";
    return "idle";
  }

  function snapshot() {
    const resp = {};
    for (const [id, r] of responses) {
      resp[id] = {
        status: responseStatus(r),
        error: r.error ? r.error.message : null,
        count: r.segments.length,
        pending: r.segments.filter((s) => s.state === "queued" || s.state === "ready").length,
      };
    }
    // Mecanismo de voz mais recente (indicador discreto da UI):
    // o segmento que está tocando/gerou por último.
    const withProvider = [...responses.values()]
      .flatMap((r) => r.segments)
      .filter((s) => s.provider);
    const current = playing?.provider ?? withProvider.at(-1)?.provider ?? null;
    return {
      enabled,
      status: overallStatus(),
      needsUnlock,
      provider: current,
      error: error ? { code: error.code, message: error.message } : null,
      responses: resp,
    };
  }

  function notify() {
    onStateChange?.(snapshot());
  }

  // -------------------------------------------------------------------------
  // Segmentos
  // -------------------------------------------------------------------------

  function allSegments() {
    const list = [];
    for (const r of responses.values()) list.push(...r.segments);
    return list;
  }

  function ensureResponse(responseId) {
    let r = responses.get(responseId);
    if (r) return r;
    // Defensivo: resposta nova sem start() invalida a anterior.
    for (const id of [...responses.keys()]) {
      if (id !== responseId) removeResponse(id);
    }
    r = { id: responseId, segmenter: newSegmenter(), segments: [], error: null, finished: false };
    responses.set(responseId, r);
    activeResponseId = responseId;
    return r;
  }

  function addSegments(r, texts) {
    let added = 0;
    for (const text of texts) {
      if (!text) continue;
      // Conta bloqueada: cria já descartado — nenhuma nova busca é feita.
      r.segments.push({
        key: ++seq,
        responseId: r.id,
        text,
        state: accountBlocked ? "dropped" : "queued",
        url: null,
        provider: null, // mecanismo que gerou (edge|elevenlabs|cache)
        abort: null,
      });
      added += 1;
    }
    return added;
  }

  /** Teto da fila: descarta os mais antigos ainda não buscados (documentado). */
  function enforcePendingLimit() {
    let pending = allSegments().filter((s) => s.state === "queued" || s.state === "ready");
    while (pending.length > maxPending) {
      const victim = pending.find((s) => s.state === "queued");
      if (!victim) break;
      victim.state = "dropped";
      pending = pending.filter((s) => s !== victim);
    }
  }

  // -------------------------------------------------------------------------
  // Busca (prefetch limitado) e reprodução
  // -------------------------------------------------------------------------

  function startFetch(seg) {
    seg.state = "fetching";
    seg.abort = new AbortController();
    fetching += 1;

    Promise.resolve()
      .then(() => fetchAudio(seg.text, { signal: seg.abort.signal }))
      .then((result) => {
        // Contrato: string (antigo) OU { url, provider } — provider indica
        // o mecanismo ativo (edge|elevenlabs|cache) p/ o indicador da UI.
        const url = typeof result === "string" ? result : result?.url;
        const provider =
          typeof result === "string" ? null : (result?.provider ?? null);
        if (seg.state !== "fetching") {
          // Cancelado durante a geração: não guarda áudio órfão.
          if (url) revokeUrl(url);
          return;
        }
        if (!url) throw new Error("URL de áudio vazia");
        seg.url = url;
        if (provider) seg.provider = provider;
        seg.state = "ready";
      })
      .catch((err) => {
        if (seg.state !== "fetching") return; // cancelado: não é falha
        seg.state = "error";
        const info = {
          code: err?.code ?? "TTS_ERROR",
          message: err?.message ?? "Falha ao gerar áudio.",
        };
        error = info;
        const r = responses.get(seg.responseId);
        if (r) r.error = info;
        // Falha de conta/créditos: descarta tudo o que ainda não foi buscado
        // (nenhuma nova requisição — evita tentativas repetidas inúteis).
        if (ACCOUNT_BLOCK_CODES.has(info.code)) {
          accountBlocked = true;
          for (const other of allSegments()) {
            if (other.state === "queued" || other.state === "fetching") {
              other.state = "dropped";
              if (other.abort) other.abort.abort();
            }
          }
        }
      })
      .finally(() => {
        fetching -= 1;
        notify();
        pump();
      });
  }

  function startPlayback(seg) {
    seg.state = "playing";
    playing = seg;
    paused = false;
    let playResult;
    try {
      player.src = seg.url;
      playResult = player.play();
    } catch {
      handlePlaybackError();
      notify();
      return;
    }
    Promise.resolve(playResult).catch((err) => {
      if (playing !== seg) return;
      if (err?.name === "NotAllowedError") {
        // Autoplay bloqueado: segura e pede um gesto do usuário (discreto).
        needsUnlock = true;
        paused = true;
        notify();
        return;
      }
      handlePlaybackError();
      notify();
    });
    notify();
  }

  function handleEnded() {
    if (!playing) return;
    playing.state = "done";
    playing = null;
    notify();
    pump();
  }

  function handlePlaybackError() {
    if (!playing) return;
    playing.state = "error";
    const info = { code: "TTS_PLAYBACK", message: "Falha ao reproduzir o áudio." };
    error = info;
    const r = responses.get(playing.responseId);
    if (r) r.error = info;
    playing = null;
    notify();
    pump();
  }

  function pump() {
    if (!enabled) return;

    // 1) Busca: no máximo `maxConcurrentFetches` em paralelo.
    for (const seg of allSegments()) {
      if (fetching >= maxConcurrentFetches) break;
      if (seg.state === "queued") startFetch(seg);
    }

    // 2) Reprodução: só o primeiro "ready" da resposta ativa, um por vez.
    if (!playing && !paused) {
      const next = allSegments().find((s) => s.state === "ready" && s.responseId === activeResponseId);
      if (next) startPlayback(next);
    }
  }

  // -------------------------------------------------------------------------
  // Remoção/invalidação (libera URLs e aborta buscas)
  // -------------------------------------------------------------------------

  function dropPending(r) {
    for (const seg of r.segments) {
      if (seg.state === "queued" || seg.state === "fetching" || seg.state === "ready") {
        seg.state = "dropped"; // marca PRIMEIRO (o fetch rejeitado ignora)
        if (seg.abort) seg.abort.abort();
        if (seg.url) {
          revokeUrl(seg.url);
          seg.url = null;
        }
      }
    }
  }

  function removeResponse(responseId) {
    const r = responses.get(responseId);
    if (!r) return;
    if (playing?.responseId === responseId) {
      player.stop();
      playing = null;
    }
    dropPending(r);
    for (const seg of r.segments) {
      if (seg.url) {
        revokeUrl(seg.url);
        seg.url = null;
      }
      seg.state = "dropped";
    }
    responses.delete(responseId);
    if (activeResponseId === responseId) activeResponseId = null;
    paused = false;
  }

  // -------------------------------------------------------------------------
  // API pública
  // -------------------------------------------------------------------------

  /** Inicia UMA nova resposta: invalida tudo o que era anterior. */
  function start(responseId) {
    cancelAll();
    error = null;
    needsUnlock = false;
    paused = false;
    // Nova resposta = nova tentativa de voz (se a conta seguir bloqueada, o
    // backend responde em falha rápida sem tocar a API da ElevenLabs).
    accountBlocked = false;
    activeResponseId = typeof responseId === "string" && responseId ? responseId : null;
    if (enabled && activeResponseId) {
      responses.set(activeResponseId, {
        id: activeResponseId,
        segmenter: newSegmenter(),
        segments: [],
        error: null,
        finished: false,
      });
    }
    notify();
  }

  /** Recebe um delta da resposta e devolve (via estado) os trechos emitidos. */
  function push(responseId, text) {
    if (!enabled || !responseId || typeof text !== "string" || text.length === 0) return;
    const r = ensureResponse(responseId);
    let emitted = [];
    try {
      emitted = r.segmenter.push(text) ?? [];
    } catch {
      emitted = []; // segmentador nunca pode quebrar o chat
    }
    const added = addSegments(r, emitted);
    if (added > 0) {
      enforcePendingLimit();
      notify();
      pump();
    }
  }

  /** Fim da resposta (evento `done`): emite o último trecho válido. */
  function finish(responseId) {
    const r = responses.get(responseId);
    if (!r) return;
    let emitted = [];
    try {
      emitted = r.segmenter.flush() ?? [];
    } catch {
      emitted = [];
    }
    r.finished = true;
    const added = addSegments(r, emitted);
    enforcePendingLimit();
    if (added > 0 || r.segments.length > 0) notify();
    pump();
  }

  /** Invalida uma resposta: para áudio, aborta buscas, revoga URLs. */
  function cancel(responseId) {
    if (!responses.has(responseId)) return;
    removeResponse(responseId);
    error = null;
    notify();
  }

  /** Invalida todas as respostas (nova pergunta/troca de conversa/timeout). */
  function cancelAll() {
    for (const id of [...responses.keys()]) removeResponse(id);
    if (playing) {
      player.stop();
      playing = null;
    }
    paused = false;
    error = null;
    notify();
  }

  function setEnabled(value) {
    const next = Boolean(value);
    if (next === enabled) return;
    enabled = next;
    if (!next) {
      // Desativar interrompe IMEDIATAMENTE reprodução, fila e buscas.
      cancelAll();
      needsUnlock = false;
    } else {
      notify();
    }
    notify();
  }

  function getEnabled() {
    return enabled;
  }

  function pause() {
    if (!playing || paused) return;
    player.pause();
    paused = true;
    notify();
  }

  function resume() {
    if (!playing || !paused) return;
    paused = false;
    needsUnlock = false;
    const seg = playing;
    let playResult;
    try {
      playResult = player.play();
    } catch {
      handlePlaybackError();
      return;
    }
    Promise.resolve(playResult).catch((err) => {
      if (playing !== seg) return;
      if (err?.name === "NotAllowedError") {
        needsUnlock = true;
        paused = true;
      } else {
        handlePlaybackError();
        return;
      }
      notify();
    });
    notify();
  }

  /** Interrompe a reprodução atual e limpa a fila daquela resposta. */
  function stop() {
    const id = playing?.responseId ?? activeResponseId;
    if (!id) return;
    const r = responses.get(id);
    if (!r) return;
    if (playing?.responseId === id) {
      const seg = playing;
      player.stop();
      seg.state = "dropped"; // URL mantida para possível reprodução posterior
      playing = null;
    }
    paused = false;
    dropPending(r);
    notify();
  }

  /** Desbloqueia o autoplay (chamar dentro de um gesto do usuário). */
  function unlock() {
    needsUnlock = false;
    if (playing && paused) {
      resume();
      return;
    }
    paused = false;
    pump();
    notify();
  }

  function pauseResponse(responseId) {
    if (playing?.responseId === responseId) pause();
  }

  function resumeResponse(responseId) {
    if (playing?.responseId === responseId) resume();
  }

  function stopResponse(responseId) {
    if (playing?.responseId === responseId) {
      const seg = playing;
      player.stop();
      seg.state = "dropped";
      playing = null;
      paused = false;
    }
    const r = responses.get(responseId);
    if (r) dropPending(r);
    notify();
  }

  /** Reproduzir de novo (reusa URLs já geradas; re-busca as descartadas). */
  function replayResponse(responseId) {
    if (!enabled) return;
    const r = responses.get(responseId);
    if (!r || r.segments.length === 0) return;
    if (playing && playing.responseId !== responseId) {
      player.stop();
      playing = null;
    }
    paused = false;
    needsUnlock = false;
    activeResponseId = responseId;
    for (const seg of r.segments) {
      if (seg.state === "done" || seg.state === "dropped" || seg.state === "error" || seg.state === "playing") {
        seg.state = seg.url ? "ready" : "queued";
      }
    }
    notify();
    pump();
  }

  return {
    start,
    push,
    finish,
    cancel,
    cancelAll,
    setEnabled,
    getEnabled,
    pause,
    resume,
    stop,
    unlock,
    pauseResponse,
    resumeResponse,
    stopResponse,
    replayResponse,
    /** Somente testes/diagnóstico. */
    getState: snapshot,
  };
}
