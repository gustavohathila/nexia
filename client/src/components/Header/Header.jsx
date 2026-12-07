import { IconSidebar } from "../icons.jsx";
import "./Header.css";

const STATUS_LABELS = {
  idle: "Pronto",
  connecting: "Conectando…",
  streaming: "Gerando resposta…",
  error: "Erro na última geração",
};

export default function Header({
  providerReady,
  providerLabel = "OpenRouter",
  providerError,
  model,
  generationStatus,
  onToggleSidebar,
  onRecheck,
}) {
  return (
    <header className="header">
      <button
        className="header-menu"
        onClick={onToggleSidebar}
        aria-label="Abrir menu de conversas"
      >
        <IconSidebar />
      </button>

      <div className="header-identity">
        <h1 className="header-name">J.A.R.V.I.S.</h1>
        <span className="header-status" data-status={generationStatus}>
          <span className="header-status-dot" aria-hidden="true" />
          {STATUS_LABELS[generationStatus] ?? "Pronto"}
        </span>
      </div>

      <div className="header-meta">
        <div
          className={`header-conn${providerReady ? " ok" : " down"}`}
          title={providerReady ? `${providerLabel} conectado` : (providerError ?? `${providerLabel} indisponível`)}
        >
          <span className="header-conn-dot" aria-hidden="true" />
          <span className="header-conn-label">{providerLabel}</span>
          <span className="header-conn-state">{providerReady ? "conectado" : "indisponível"}</span>
        </div>
        {model && <div className="header-model">{model}</div>}
        {!providerReady && (
          <button className="header-retry" onClick={onRecheck}>
            Tentar novamente
          </button>
        )}
      </div>
    </header>
  );
}
