/**
 * Fase 7 — indicador visual de voz compartilhado (header do Copilot +
 * mensagens). Visual discreto, herdado da identidade atual (ciano, mono,
 * animação leve). O texto de cada status vive em voiceLabels.js.
 */

/** Ondas sonoras: animam só enquanto o áudio toca (ou gera). */
export function VoiceWaves({ status = "idle" }) {
  const active = status === "playing" || status === "generating";
  return (
    <span
      className={`cv-waves${active ? " on" : ""}${status === "error" ? " bad" : ""}`}
      aria-hidden="true"
    >
      <i />
      <i />
      <i />
    </span>
  );
}
