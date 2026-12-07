import { useState } from "react";
import JarvisCore from "../JarvisCore/JarvisCore.jsx";
import { CORE_STATES } from "../../hooks/useCoreState.js";
import "./BootScreen.css";

/**
 * Fase 8 — PRIMEIRA TELA: núcleo do NexIA aguardando inicialização.
 *
 * Mostra EXCLUSIVAMENTE o núcleo centralizado, o botão INICIAR NEXIA e a
 * caixa "Pular animação". Nada da interface principal (sidebars, chat,
 * agenda, notícias, dashboard) é renderizado antes da autorização.
 *
 * A preferência de pular NÃO é persistida: o estado vive só neste
 * componente, que desmonta ao iniciar — assim o usuário escolhe de novo a
 * cada inicialização (regra da spec).
 */
export default function BootScreen({ coreState, onStart }) {
  const [skip, setSkip] = useState(false);
  const meta = CORE_STATES[coreState] ?? CORE_STATES.STANDBY;

  return (
    <div className="bs">
      <div className="bs-frame" aria-hidden="true">
        <i /><i /><i /><i />
      </div>

      <header className="bs-brand">
        <span className="bs-logo" aria-hidden="true" />
        <div className="bs-brand-text">
          <h1 className="bs-title">NexIA</h1>
          <p className="bs-tagline">SUA ASSISTENTE INTELIGENTE</p>
          <p className="bs-sub">Protocolo de inicialização</p>
        </div>
      </header>
      <div className="bs-rule" aria-hidden="true" />

      <div className="bs-stage">
        <JarvisCore coreState={coreState} variant="boot" />
        <div className="bs-readout mono">
          <i aria-hidden="true" />
          <span className="bs-readout-state">{meta.label}</span>
          <span className="bs-readout-sep" aria-hidden="true">—</span>
          <span>{meta.text}</span>
        </div>
      </div>

      <div className="bs-controls">
        <button type="button" className="bs-start" onClick={() => onStart(skip)}>
          INICIAR NEXIA
        </button>

        <label className="bs-skip">
          <input
            type="checkbox"
            checked={skip}
            onChange={(event) => setSkip(event.target.checked)}
          />
          <span>Pular animação</span>
        </label>

        <p className="bs-hint">
          {skip
            ? "O briefing será ignorado e a interface abrirá imediatamente."
            : "Briefing completo: saudação, clima, agenda e notícia do dia."}
        </p>
      </div>
    </div>
  );
}
