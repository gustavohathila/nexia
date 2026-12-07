import { useEffect, useRef, useState } from "react";
import { MAX_INPUT_LENGTH } from "../../services/api.js";
import { IconSend, IconStop } from "../icons.jsx";
import "./MessageInput.css";

export default function MessageInput({ onSend, onStop, streaming, disabled }) {
  const [text, setText] = useState("");
  const textareaRef = useRef(null);
  const composingRef = useRef(false);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);

  const canSend = text.trim().length > 0 && !streaming && !disabled;

  const submit = () => {
    if (!canSend) return;
    onSend(text);
    setText("");
  };

  const onKeyDown = (event) => {
    if (event.key === "Enter" && !event.shiftKey && !composingRef.current) {
      event.preventDefault();
      submit();
    }
  };

  const overLimit = text.length > MAX_INPUT_LENGTH;

  return (
    <div className="input-bar">
      <form
        className="input-shell"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <label htmlFor="message-input" className="sr-only">
          Mensagem para o J.A.R.V.I.S.
        </label>
        <textarea
          id="message-input"
          ref={textareaRef}
          className="input-textarea"
          placeholder={
            disabled
              ? "Conecte-se ao Ollama para começar a conversar…"
              : "Escreva sua mensagem… (Enter para enviar, Shift+Enter para nova linha)"
          }
          rows={1}
          value={text}
          maxLength={MAX_INPUT_LENGTH + 500}
          disabled={disabled}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
        />
        {streaming ? (
          <button type="button" className="input-btn input-btn-stop" onClick={onStop} aria-label="Interromper geração">
            <IconStop />
          </button>
        ) : (
          <button
            type="submit"
            className="input-btn"
            disabled={!canSend}
            aria-label="Enviar mensagem"
          >
            <IconSend />
          </button>
        )}
      </form>
      <div className="input-footer">
        <span className={overLimit ? "input-counter over" : "input-counter"}>
          {text.length > 200 ? `${text.length} / ${MAX_INPUT_LENGTH}` : ""}
        </span>
        <span className="input-tip">Modelos locais podem cometer erros — confirme informações importantes.</span>
      </div>
    </div>
  );
}
