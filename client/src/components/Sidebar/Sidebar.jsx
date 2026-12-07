import { IconChat, IconClose, IconPlus, IconSettings, IconTrash } from "../icons.jsx";
import "./Sidebar.css";

function formatTime(timestamp) {
  return new Date(timestamp).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function Sidebar({
  conversations,
  activeId,
  onSelect,
  onNew,
  onDelete,
  models,
  selectedModel,
  onModelChange,
  providerReady,
  providerLabel = "OpenRouter",
  defaultModel,
  open,
  onClose,
}) {
  return (
    <aside className={`sidebar${open ? " open" : ""}`} aria-label="Menu lateral">
      <div className="sidebar-brand">
        <div className="sidebar-logo" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 26 26" fill="none">
            <circle cx="13" cy="13" r="10" stroke="url(#brand-grad)" strokeWidth="1.6" />
            <circle cx="13" cy="13" r="3.4" fill="#F04AA8" />
            <circle cx="13" cy="3.6" r="1.4" fill="#63B8FF" />
            <defs>
              <linearGradient id="brand-grad" x1="3" y1="3" x2="23" y2="23">
                <stop stopColor="#F04AA8" />
                <stop offset="1" stopColor="#9B6BFF" />
              </linearGradient>
            </defs>
          </svg>
        </div>
        <div>
          <div className="sidebar-title">J.A.R.V.I.S.</div>
          <div className="sidebar-subtitle">Assistente local</div>
        </div>
        {onClose && (
          <button className="sidebar-close" onClick={onClose} aria-label="Fechar menu">
            <IconClose />
          </button>
        )}
      </div>

      <button className="sidebar-new" onClick={onNew}>
        <IconPlus />
        <span>Nova conversa</span>
      </button>

      <nav className="sidebar-list" aria-label="Conversas da sessão">
        <div className="sidebar-section-label">
          <IconChat />
          <span>Conversas</span>
        </div>
        <ul>
          {conversations.map((conv) => (
            <li key={conv.id}>
              <div
                className={`sidebar-item${conv.id === activeId ? " active" : ""}`}
              >
                <button
                  className="sidebar-item-main"
                  onClick={() => onSelect(conv.id)}
                  aria-current={conv.id === activeId ? "page" : undefined}
                >
                  <span className="sidebar-item-title">{conv.title}</span>
                  <span className="sidebar-item-time">{formatTime(conv.createdAt)}</span>
                </button>
                <button
                  className="sidebar-item-delete"
                  onClick={() => onDelete(conv.id)}
                  aria-label={`Excluir conversa "${conv.title}"`}
                >
                  <IconTrash />
                </button>
              </div>
            </li>
          ))}
        </ul>
      </nav>

      <div className="sidebar-settings">
        <div className="sidebar-section-label">
          <IconSettings />
          <span>Configurações</span>
        </div>
        <label className="sidebar-field" htmlFor="model-select">
          <span>Modelo</span>
          <select
            id="model-select"
            value={selectedModel ?? ""}
            onChange={(event) => onModelChange(event.target.value)}
            disabled={!providerReady || models.length === 0}
          >
            {models.length === 0 && <option value="">Nenhum modelo</option>}
            {models.map((m) => (
              <option key={m.name} value={m.name}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <p className="sidebar-model-info">
          {providerReady
            ? selectedModel
              ? `Ativo: ${selectedModel}`
              : `Padrão: ${defaultModel ?? "—"}`
            : `${providerLabel} indisponível`}
        </p>
      </div>
    </aside>
  );
}
