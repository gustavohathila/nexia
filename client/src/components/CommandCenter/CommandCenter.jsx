import { useState } from "react";
import { useClock } from "../../hooks/useClock.js";
import { CORE_STATES } from "../../hooks/useCoreState.js";
import "./CommandCenter.css";

function Clock() {
  const now = useClock(1000);
  return (
    <div className="sh-clock" aria-label="Hora local">
      <span className="sh-time">{now.toLocaleTimeString("pt-BR")}</span>
      <span className="sh-date">
        {now.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "short" })}
      </span>
    </div>
  );
}

export function SystemHeader({ coreState, providerReady, providerLabel, model, onToggleLeft }) {
  const meta = CORE_STATES[coreState];
  return (
    <header className="sh">
      <button className="sh-menu" onClick={onToggleLeft} aria-label="Abrir central de informações">
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M3 5h12M3 9h12M3 13h12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
      <div className="sh-brand">
        <span className="sh-logo" aria-hidden="true" />
        <div>
          <h1 className="sh-name">N.e.x.I.A</h1>
          <div className="sh-sub">Central de comando do Sistema</div>
        </div>
      </div>
      <div className="sh-state" style={{ "--c": meta.color }}>
        <span className="sh-dot" />
        <span className="mono">{meta.label}</span>
      </div>
      <div className="sh-spacer" />
      <div className="sh-chip" data-ok={providerReady}>
        <span className="sh-dot" />
        {providerLabel} {providerReady ? "conectado" : "indisponível"}
      </div>
      {model && <div className="sh-chip mono sh-model">{model}</div>}
      <Clock />
    </header>
  );
}

export function SystemFooter({ providerReady, providerLabel, model, messageCount, lastMetrics }) {
  return (
    <footer className="sf mono">
      <span data-ok={providerReady}>
        ● {providerReady ? "BACKEND ONLINE" : "BACKEND OFFLINE"}
      </span>
      <span>PROVEDOR: {providerLabel.toUpperCase()}</span>
      <span>MODELO: {model ?? "—"}</span>
      <span>MENSAGENS NA SESSÃO: {messageCount}</span>
      <span className="sf-end">
        ÚLTIMA GERAÇÃO:{" "}
        {lastMetrics?.totalMs != null ? `${(lastMetrics.totalMs / 1000).toFixed(1)}s` : "—"}
      </span>
    </footer>
  );
}

export default function CommandCenter({ banner, weather, header, left, core, right, footer, overlay }) {
  const [leftOpen, setLeftOpen] = useState(false);
  return (
    <div className="cc">
      {header(() => setLeftOpen((v) => !v))}
      {banner}
      {weather}
      <div className="cc-grid">
        {leftOpen && <div className="cc-overlay" onClick={() => setLeftOpen(false)} aria-hidden="true" />}
        <aside className={`cc-left${leftOpen ? " open" : ""}`} aria-label="Central de informações">
          <button className="cc-left-close" onClick={() => setLeftOpen(false)} aria-label="Fechar">
            ✕
          </button>
          {left}
        </aside>
        <main className="cc-core">{core}</main>
        <section className="cc-right" aria-label="J.A.R.V.I.S. Copilot">
          {right}
        </section>
      </div>
      {footer}
      {overlay}
    </div>
  );
}
