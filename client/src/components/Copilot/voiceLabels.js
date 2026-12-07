/**
 * Rótulos de voz (Fase 7 + migração Edge-TTS) — mantidos fora de
 * VoiceBits.jsx para que o arquivo de componentes continue exportando
 * só componentes (fast refresh).
 */

const LABELS = {
  off: "voz desativada",
  idle: "",
  generating: "gerando áudio",
  playing: "reproduzindo",
  paused: "pausado",
  done: "áudio pronto",
  error: "erro no áudio",
};

/** Texto discreto para cada status da fila de voz. */
export function voiceLabel(status) {
  return LABELS[status] ?? "";
}

/**
 * Qual mecanismo de voz está ativo (indicador discreto pós-migração).
 * `provider` vem do header X-TTS-Provider do backend:
 * "edge" | "elevenlabs" | "cache". Retorna "" quando desconhecido —
 * a UI não mostra ruído sem informação confiável.
 */
export function voiceProviderLabel(provider) {
  switch (provider) {
    case "edge":
      return "edge-tts";
    case "elevenlabs":
      return "elevenlabs";
    case "cache":
      return "cache";
    default:
      return "";
  }
}
