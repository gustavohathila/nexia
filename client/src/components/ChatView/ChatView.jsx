import { useEffect, useRef } from "react";
import DigitalGlobe from "../DigitalGlobe/DigitalGlobe.jsx";
import "./ChatView.css";

const SUGGESTIONS = [
  "Explique o que é energia solar em poucas linhas",
  "Me ajude a organizar uma rotina de estudos",
  "O que é streaming de dados?",
];

function formatMetrics(metrics) {
  if (!metrics) return null;
  const parts = [];
  if (metrics.firstTokenMs != null) parts.push(`${(metrics.firstTokenMs / 1000).toFixed(1)}s até a 1ª resposta`);
  if (metrics.totalMs != null) parts.push(`${(metrics.totalMs / 1000).toFixed(1)}s total`);
  if (metrics.evalRate != null) parts.push(`${metrics.evalRate.toFixed(1)} tok/s`);
  return parts.join(" · ");
}

function MessageItem({ message }) {
  if (message.role === "user") {
    return (
      <article className="msg msg-user">
        <div className="msg-role">Você</div>
        <div className="msg-bubble msg-bubble-user">{message.content}</div>
      </article>
    );
  }

  return (
    <article className="msg msg-assistant">
      <div className="msg-role">
        J.A.R.V.I.S.
        {message.model && <span className="msg-model">{message.model}</span>}
      </div>
      <div className="msg-bubble msg-bubble-assistant">
        {message.status === "streaming" && message.content === "" ? (
          <span className="msg-thinking" role="status">
            <span className="msg-dot" />
            <span className="msg-dot" />
            <span className="msg-dot" />
            <span className="sr-only">Gerando resposta</span>
          </span>
        ) : (
          <>
            <span className="msg-text">
              {message.content}
              {message.status === "streaming" && <span className="msg-caret" aria-hidden="true" />}
            </span>
            {message.status === "cancelled" && (
              <div className="msg-note">Geração interrompida.</div>
            )}
            {message.status === "error" && (
              <div className="msg-note msg-note-error" role="alert">
                {message.error ?? "Falha ao gerar resposta."}
              </div>
            )}
            {message.status === "complete" && message.metrics && (
              <div className="msg-metrics">{formatMetrics(message.metrics)}</div>
            )}
          </>
        )}
      </div>
    </article>
  );
}

export default function ChatView({ conversation, onSuggest, streaming }) {
  const scrollRef = useRef(null);
  const stickToBottomRef = useRef(true);
  const messages = conversation?.messages ?? [];

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  });

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  return (
    <div className="chat" ref={scrollRef} onScroll={onScroll}>
      {messages.length === 0 ? (
        <div className="chat-empty">
          <DigitalGlobe size={330} />
          <h2 className="chat-greeting">
            Olá, sou o <span className="chat-greeting-name">J.A.R.V.I.S.</span>
          </h2>
          <p className="chat-hint">
            Assistente pessoal que roda inteiramente no seu computador, com um modelo de IA local
            via Ollama. Suas conversas não saem daqui.
          </p>
          <div className="chat-suggestions">
            {SUGGESTIONS.map((text) => (
              <button
                key={text}
                className="chat-suggestion"
                onClick={() => onSuggest(text)}
                disabled={streaming}
              >
                {text}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="chat-messages">
          {messages.map((message) => (
            <MessageItem key={message.id} message={message} />
          ))}
        </div>
      )}
    </div>
  );
}
