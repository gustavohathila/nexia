import { useEffect, useMemo, useState } from "react";
import { createVoiceController } from "../services/voice/queue.js";
import { fetchTtsAudio } from "../services/api.js";
import { readVoicePref, writeVoicePref } from "../services/voice/prefs.js";

/**
 * Fase 7 — voz (ElevenLabs): estado + ações para a interface.
 *
 * - Preferência "Resposta por voz" persistida em localStorage (nexia:voice).
 * - Fila de áudio roda FORA do React (controller puro); só o snapshot
 *   vira state — a prioridade continua sendo a fluidez do chat textual.
 * - As ações são estáveis (useMemo) para o useChat guardá-las em ref.
 */

/** Player real: um único elemento <audio> reutilizado (sem acúmulo de DOM). */
function createAudioPlayer({ onEnded, onError }) {
  const el = new Audio();
  el.preload = "auto";
  el.addEventListener("ended", () => onEnded?.());
  el.addEventListener("error", () => onError?.());
  return {
    set src(value) {
      el.src = value;
    },
    get src() {
      return el.src;
    },
    play: () => el.play(),
    pause: () => el.pause(),
    stop: () => {
      try {
        el.pause();
        el.removeAttribute("src");
        el.load();
      } catch {
        /* elemento já descartado */
      }
    },
  };
}

const INITIAL_STATE = {
  enabled: false,
  status: "off",
  needsUnlock: false,
  provider: null, // mecanismo ativo (edge|elevenlabs|cache) — X-TTS-Provider
  error: null,
  responses: {},
};

export function useVoice() {
  // Estado inicial espelha a preferência salva (mesma fonte do controller):
  // sem isto a UI mostraria "voz desativada" até a primeira ação.
  const [state, setState] = useState(() => {
    const enabled = readVoicePref();
    return { ...INITIAL_STATE, enabled, status: enabled ? "idle" : "off" };
  });
  // Controller puro criado UMA vez (inicializador preguiçoso do useState):
  // a fila de áudio roda fora do React e só devolve snapshots.
  const [ctrl] = useState(() =>
    createVoiceController({
      fetchAudio: (text, options) => fetchTtsAudio(text, options),
      createPlayer: createAudioPlayer,
      onStateChange: (snapshot) => setState(snapshot),
      initialEnabled: readVoicePref(),
    })
  );

  // Desmonta sem deixar áudio tocando.
  useEffect(() => () => ctrl.cancelAll(), [ctrl]);

  const actions = useMemo(
    () => ({
      start: (responseId) => ctrl.start(responseId),
      push: (responseId, text) => ctrl.push(responseId, text),
      finish: (responseId) => ctrl.finish(responseId),
      cancel: (responseId) => ctrl.cancel(responseId),
      cancelAll: () => ctrl.cancelAll(),
      toggle: () => {
        const next = !ctrl.getEnabled();
        ctrl.setEnabled(next);
        writeVoicePref(next);
      },
      setEnabled: (value) => {
        ctrl.setEnabled(Boolean(value));
        writeVoicePref(Boolean(value));
      },
      pause: () => ctrl.pause(),
      resume: () => ctrl.resume(),
      stop: () => ctrl.stop(),
      unlock: () => ctrl.unlock(),
      pauseResponse: (id) => ctrl.pauseResponse(id),
      resumeResponse: (id) => ctrl.resumeResponse(id),
      stopResponse: (id) => ctrl.stopResponse(id),
      replayResponse: (id) => ctrl.replayResponse(id),
    }),
    [ctrl]
  );

  return { state, actions };
}
