import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_INPUT_LENGTH } from "../../services/api.js";
import MessageItem from "./MessageItem.jsx";
import { VoiceWaves } from "./VoiceBits.jsx";
import { voiceLabel, voiceProviderLabel } from "./voiceLabels.js";
import "./Copilot.css";

const COMMANDS = [
  "Explique este conceito de forma simples",
  "Resuma em tópicos objetivos",
  "Escreva um exemplo de código comentado",
];

function History({ conversations, activeId, onSelect, onDelete, onClose }) {
  return (
    <div className="hist" role="dialog" aria-label="Histórico de conversas">
      <ul>
        {[...conversations].reverse().map((c) => (
          <li key={c.id} className={c.id === activeId ? "active" : ""}>
            <button className="hist-main" onClick={() => { onSelect(c.id); onClose(); }}>
              <span>{c.title}</span>
              <span className="mono">{new Date(c.createdAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</span>
            </button>
            <button className="hist-del" onClick={() => onDelete(c.id)} aria-label={`Excluir conversa ${c.title}`}>✕</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Composer({ onSend, onStop, streaming, disabled, onTypingChange, latency }) {
  const [text, setText] = useState("");
  const [focus, setFocus] = useState(false);
  const [listening, setListening] = useState(false);
  const [speechSupported] = useState(() => typeof window !== "undefined" && !!(window.SpeechRecognition || window.webkitSpeechRecognition));
  const [micError, setMicError] = useState("");
  const ref = useRef(null);
  const composing = useRef(false);
  const recognitionRef = useRef(null);
  const finalTextRef = useRef("");

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
  }, [text]);
  useEffect(() => { onTypingChange((focus || listening) && text.trim().length > 0 && !streaming); }, [focus, listening, text, streaming, onTypingChange]);

  const canSend = text.trim().length > 0 && text.length <= MAX_INPUT_LENGTH && !streaming && !disabled;

  const submit = useCallback((value) => {
    const content = String(value ?? text).trim();
    if (!content || content.length > MAX_INPUT_LENGTH || streaming || disabled) return;
    onSend(content);
    setText("");
    setMicError("");
  }, [text, streaming, disabled, onSend]);

  const stopListening = useCallback(() => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      try { rec.onresult = null; rec.onerror = null; rec.onend = null; rec.stop(); } catch {}
    }
    setListening(false);
  }, []);

  useEffect(() => () => stopListening(), [stopListening]);

  useEffect(() => {
    if ((streaming || disabled) && listening) stopListening();
  }, [streaming, disabled, listening, stopListening]);

  const startListening = useCallback(() => {
    if (listening) { stopListening(); return; }
    if (streaming || disabled) return;
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      setMicError("Microfone por voz não suportado neste navegador.");
      return;
    }
    setMicError("");
    finalTextRef.current = "";
    const rec = new SR();
    recognitionRef.current = rec;
    rec.lang = "pt-BR";
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      let interim = "";
      let finalChunk = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result?.[0]?.transcript ?? "";
        if (result.isFinal) finalChunk += transcript;
        else interim += transcript;
      }
      if (finalChunk) finalTextRef.current = (finalTextRef.current + " " + finalChunk).trim();
      const combined = (finalTextRef.current + " " + interim).trim();
      if (combined) setText(combined);
    };

    rec.onerror = (event) => {
      const code = event?.error;
      if (code === "not-allowed" || code === "service-not-allowed") {
        setMicError("Permissão do microfone negada.");
      } else if (code === "no-speech") {
        setMicError("Nenhuma fala detectada. Tente novamente.");
      } else if (code === "audio-capture") {
        setMicError("Microfone não encontrado.");
      } else if (code !== "aborted") {
        setMicError("Não foi possível usar o microfone.");
      }
      setListening(false);
      recognitionRef.current = null;
    };

    rec.onend = () => {
      const finalText = (finalTextRef.current || "").trim();
      setListening(false);
      recognitionRef.current = null;
      if (finalText) {
        setText(finalText);
        // Envia automaticamente a fala reconhecida para o sistema.
        submit(finalText);
        finalTextRef.current = "";
      }
    };

    try {
      rec.start();
      setListening(true);
    } catch {
      setMicError("Não foi possível iniciar o microfone.");
      setListening(false);
      recognitionRef.current = null;
    }
  }, [listening, streaming, disabled, stopListening, submit]);

  return (
    <div className="cmp">
      <form className="cmp-shell" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <label htmlFor="message-input" className="sr-only">Mensagem para a NexIA</label>
        <textarea
          id="message-input" ref={ref} rows={1} value={text} disabled={disabled}
          maxLength={MAX_INPUT_LENGTH + 500}
          placeholder={disabled ? "Backend indisponível..." : (listening ? "Ouvindo... fale agora" : "Instruir NexIA")}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={() => { composing.current = false; }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !composing.current) { e.preventDefault(); submit(); }
          }}
        />
        {!streaming && (
          <button
            type="button"
            className={`cmp-mic${listening ? " on" : ""}`}
            onClick={startListening}
            disabled={disabled || !speechSupported}
            aria-label={listening ? "Parar microfone" : "Falar com a NexIA"}
            aria-pressed={listening}
            title={!speechSupported ? "Reconhecimento de voz não suportado neste navegador" : (listening ? "Ouvindo... clique para parar" : "Falar com a NexIA")}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/>
              <path d="M19 11a7 7 0 0 1-14 0"/>
              <path d="M12 18v4"/>
              <path d="M8 22h8"/>
            </svg>
          </button>
        )}
        {streaming ? (
          <button type="button" className="cmp-btn stop" onClick={onStop} aria-label="Interromper geração">■</button>
        ) : (
          <button type="submit" className="cmp-btn" disabled={!canSend} aria-label="Enviar mensagem">➤</button>
        )}
      </form>
      <div className="cmp-foot mono">
        <span>{listening ? "Ouvindo... sua fala vira texto e é enviada" : (micError || "Shift + Enter: nova linha")}</span>
        <span className={text.length > MAX_INPUT_LENGTH ? "over" : ""}>
          {text.length > 200 ? `${text.length}/${MAX_INPUT_LENGTH}` : latency != null ? `1º token: ${Math.round(latency)} ms` : (speechSupported ? "Microfone disponível" : "")}
        </span>
      </div>
    </div>
  );
}

export default function CopilotChat({
  conversations, conversation, onSelect, onNew, onDelete, onSend, onStop, streaming,
  disabled, models, model, onModelChange, onTypingChange, lastMetrics, coreState,
  onAgendaOperationUpdate, voice, voiceActions,
}) {
  const [showHistory, setShowHistory] = useState(false);
  const scrollRef = useRef(null);
  const stick = useRef(true);
  const messages = conversation?.messages ?? [];

  // Identidade estável: MessageItem é memo e re-renderiza a cada delta.
  const handleAgendaOperationUpdate = useCallback(
    (messageId, operation) => onAgendaOperationUpdate?.(messageId, operation),
    [onAgendaOperationUpdate]
  );

  useEffect(() => {
    const el = scrollRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  return (
    <>
      <header className="cp-head">
        <span className="cp-avatar" aria-hidden="true">J</span>
        <div className="cp-title">
          <strong>NexIA Copilot</strong>
          <span className="mono">{coreState}</span>
        </div>
        {voice && voiceActions && (
          <div className="cp-voice" role="status" aria-live="polite">
            {voice.enabled && voice.needsUnlock ? (
              <button
                type="button"
                className="cp-voice-unlock"
                onClick={voiceActions.unlock}
                title="O navegador bloqueou a reprodução automática — clique para ativar"
              >
                Ativar áudio
              </button>
            ) : (
              <button
                type="button"
                className="cp-ico cp-voice-btn"
                aria-pressed={voice.enabled}
                aria-label={voice.enabled ? "Desativar resposta por voz" : "Ativar resposta por voz"}
                title={voice.enabled ? "Resposta por voz: ativada (clique para desativar)" : "Resposta por voz: desativada (clique para ativar)"}
                onClick={voiceActions.toggle}
              >
                {voice.enabled ? "🔊" : "🔇"}
              </button>
            )}
            {(!voice.enabled || (voice.status !== "idle" && voice.status !== "off")) && (
              <span
                className="cp-voice-status mono"
                title={voice.error?.message ?? undefined}
              >
                {voice.enabled && <VoiceWaves status={voice.status} />}
                <span className="cvs-label">
                  {voiceLabel(voice.enabled ? voice.status : "off")}
                  {/* Indicador discreto do mecanismo (migração Edge-TTS). */}
                  {voice.enabled && voice.provider && (
                    <span className="cvs-provider"> · {voiceProviderLabel(voice.provider)}</span>
                  )}
                </span>
              </span>
            )}
          </div>
        )}
        <button className="cp-ico" onClick={() => setShowHistory((v) => !v)} aria-expanded={showHistory} aria-label="Histórico de conversas" title="Histórico">☰</button>
        <button className="cp-ico" onClick={onNew} aria-label="Nova conversa" title="Nova conversa">+</button>
      </header>
      {models.length > 1 && (
        <select className="cp-model mono" value={model ?? ""} onChange={(e) => onModelChange(e.target.value)} aria-label="Modelo" disabled={streaming}>
          {models.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
        </select>
      )}
      {showHistory && (
        <History conversations={conversations} activeId={conversation?.id} onSelect={onSelect} onDelete={onDelete} onClose={() => setShowHistory(false)} />
      )}
      <div
        className="cp-scroll" ref={scrollRef}
        onScroll={() => {
          const el = scrollRef.current;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {messages.length === 0 ? (
          <div className="cp-empty">
            <h2>Como posso ajudar?</h2>
            <p>Pergunte, peça código ou use um dos comandos abaixo.</p>
          </div>
        ) : (
          messages.map((m) => (
            <MessageItem
              key={m.id}
              message={m}
              onAgendaOperationUpdate={handleAgendaOperationUpdate}
              voice={voice}
              voiceActions={voiceActions}
            />
          ))
        )}
      </div>
      <div className="cp-cmds" aria-label="Sugestões de comandos">
        {COMMANDS.map((c) => (
          <button key={c} onClick={() => onSend(c)} disabled={streaming || disabled}>{c}</button>
        ))}
      </div>
      <Composer onSend={onSend} onStop={onStop} streaming={streaming} disabled={disabled} onTypingChange={onTypingChange} latency={lastMetrics?.firstTokenMs} />
    </>
  );
}
