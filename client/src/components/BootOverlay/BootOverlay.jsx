import { useEffect } from "react";
import JarvisCore from "../JarvisCore/JarvisCore.jsx";
import { CORE_STATES } from "../../hooks/useCoreState.js";
import { STAGE_LABELS } from "../../services/briefing/briefingModel.js";
import "./BootOverlay.css";

/** Ordem das etapas (usada também no indicador de progresso). */
const STAGE_ORDER = ["greeting", "weather", "agenda", "news", "closing"];

/** Nomes curtos das etapas (apresentação; a ordem e os rótulos oficiais
 *  continuam vindo de STAGE_LABELS — nada é inventado aqui). */
const STAGE_SHORT = Object.freeze({
  standby: "AUTORIZAÇÃO",
  greeting: "SAUDAÇÃO",
  weather: "CLIMA",
  agenda: "AGENDA",
  news: "NOTÍCIA",
  closing: "ENCERRAMENTO",
});

/**
 * Fase 8 — BRIEFING CINEMATOGRÁFICO.
 *
 * O núcleo continua sendo o protagonista; em volta dele, apenas a legenda
 * da etapa atual, o indicador de progresso e o botão de interrupção.
 * Nenhum componente da interface principal é renderizado durante esta fase.
 *
 * Acessibilidade: legenda em aria-live (anunciada sem roubar foco), botão
 * PULAR sempre alcançável por teclado e Escape como atalho de interrupção.
 */
export default function BootOverlay({ stage, caption, coreState, musicOn, voiceProvider, voiceDown, leaving, onSkip }) {
  const meta = CORE_STATES[coreState] ?? CORE_STATES.BRIEFING;
  const index = STAGE_ORDER.indexOf(stage);

  // Indicador DISCRETO do mecanismo de voz (linha do topo, ao lado da
  // música): "voz · edge-tts" (principal), "voz · elevenlabs" (alternativo),
  // "voz · cache" (falas fixas do cache) ou "voz indisponível" (falha total —
  // o fluxo continua com a legenda). Sem badge enquanto nada mudou.
  const voiceBadge = voiceDown
    ? "voz indisponível"
    : voiceProvider
      ? `voz · ${voiceProvider === "edge" ? "edge-tts" : voiceProvider}`
      : null;

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onSkip();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onSkip]);

  return (
    <section
      className={`bo${leaving ? " bo-leaving" : ""}`}
      aria-label="Protocolo de inicialização do NexIA"
    >
      <div className="bo-frame" aria-hidden="true">
        <i /><i /><i /><i />
      </div>

      <header className="bo-brand">
        <span className="bo-brand-name">NexIA</span>
        <span className="bo-brand-tag mono">JUST A RATHER VERY INTELLIGENT SYSTEM</span>
      </header>

      <div className="bo-stage">
        <JarvisCore coreState={coreState} variant="boot" />
      </div>

      <div className="bo-panel">
        <div className="bo-top">
          <span className="bo-step mono">{STAGE_LABELS[stage] ?? STAGE_LABELS.standby}</span>
          {voiceBadge && (
            <span
              className={`bo-voice mono${voiceDown ? " bo-voice-down" : ""}`}
              role="status"
            >
              {voiceBadge}
            </span>
          )}
          {musicOn && (
            <span className="bo-music mono">
              <i aria-hidden="true" />
              BACK IN BLACK — AC/DC
            </span>
          )}
        </div>

        <div className="bo-caption-wrap" aria-live="polite" aria-atomic="true">
          {/* key por etapa: reinicia a animação de entrada do texto. */}
          <p key={stage} className="bo-caption">
            {caption || "\u00A0"}
          </p>
        </div>

        <div className="bo-bottom">
          {/* Etapas reais do protocolo: barra + nome curto por etapa. */}
          <ol className="bo-steps" aria-hidden="true">
            {STAGE_ORDER.map((id, i) => (
              <li
                key={id}
                data-state={
                  index === -1 ? "todo" : i < index ? "done" : i === index ? "active" : "todo"
                }
              >
                <span className="bo-step-bar" />
                <span className="bo-step-name">{STAGE_SHORT[id]}</span>
              </li>
            ))}
          </ol>

          <div className="bo-meta">
            <span className="bo-state mono" style={{ "--c": meta.color }}>
              <i aria-hidden="true" />
              {meta.label}
            </span>
            <button type="button" className="bo-skip" onClick={onSkip}>
              PULAR
            </button>
          </div>
        </div>

        {leaving && (
          <p className="bo-success mono">
            <i aria-hidden="true" />
            INICIALIZAÇÃO CONCLUÍDA
          </p>
        )}
      </div>
    </section>
  );
}
