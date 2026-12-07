import { memo, useEffect, useState } from "react";
import Markdown from "./Markdown.jsx";
import OperationCard from "./OperationCard.jsx";
import { VoiceWaves } from "./VoiceBits.jsx";
import { voiceLabel } from "./voiceLabels.js";
import { exportFile } from "../../services/api.js";

// Limita a re-renderização do Markdown durante o streaming (~12x/s).
function useThrottled(value, active, ms = 80) {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    if (!active) return undefined;
    const id = setTimeout(() => setShown(value), ms);
    return () => clearTimeout(id);
  }, [value, active, ms]);
  return active ? shown : value;
}

function formatMetrics(m) {
  if (!m) return null;
  const parts = [];
  if (m.firstTokenMs != null) parts.push(`${(m.firstTokenMs / 1000).toFixed(1)}s até a 1ª resposta`);
  if (m.totalMs != null) parts.push(`${(m.totalMs / 1000).toFixed(1)}s total`);
  if (m.evalRate != null) parts.push(`${m.evalRate.toFixed(1)} tok/s`);
  return parts.join(" · ");
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || "arquivo";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function defaultName(message, ext) {
  const base = (message.content || "nexia-export")
    .replace(/[#*`>\[\]()_|~]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 32) || "nexia-export";
  const stamp = new Date().toISOString().slice(0, 10);
  return base + "-" + stamp + "." + ext;
}

function MessageItem({ message, onAgendaOperationUpdate, voice, voiceActions }) {
  const streaming = message.status === "streaming";
  const text = useThrottled(message.content, streaming);
  const isUser = message.role === "user";
  const [exporting, setExporting] = useState(null);
  const [exportError, setExportError] = useState(null);
  // Fase 7: estado de voz DESTA resposta (nunca para mensagens do usuário).
  const vs = !isUser && voice?.responses ? voice.responses[message.id] : null;

  async function handleExport(format) {
    if (!message.content || exporting) return;
    setExportError(null);
    setExporting(format);
    try {
      const ext = format === "markdown" ? "md" : format;
      const { blob, filename } = await exportFile({
        format,
        filename: defaultName(message, ext),
        title: "Exportação NexIA",
        content: message.content,
      });
      triggerDownload(blob, filename);
    } catch (err) {
      setExportError(err?.message || "Falha ao exportar.");
    } finally {
      setExporting(null);
    }
  }

  return (
    <article className={`mi ${isUser ? "mi-user" : "mi-bot"}`}>
      <div className="mi-head">
        <span className="mi-avatar" aria-hidden="true">{isUser ? "V" : "J"}</span>
        <span className="mi-name">{isUser ? "Você" : "NexIA"}</span>
        {!isUser && message.model && <span className="mi-model mono">{message.model}</span>}
      </div>
      <div className="mi-body">
        {isUser ? (
          <div className="mi-plain">{message.content}</div>
        ) : streaming && message.content === "" && !message.agendaOperation ? (
          <span className="mi-think" role="status"><i /><i /><i /><span className="sr-only">Gerando resposta</span></span>
        ) : (
          <>
            <div className="md"><Markdown content={text} /></div>
            {streaming && <span className="mi-caret" aria-hidden="true" />}
            {message.status === "cancelled" && <div className="mi-note">Geração interrompida.</div>}
            {message.status === "error" && (
              <div className="mi-note mi-err" role="alert">{message.error ?? "Falha ao gerar resposta."}</div>
            )}
            {message.status === "complete" && message.metrics && (
              <div className="mi-metrics mono">{formatMetrics(message.metrics)}</div>
            )}
            {message.agendaOperation && (
              <OperationCard
                operation={message.agendaOperation}
                onUpdate={(operation) => onAgendaOperationUpdate?.(message.id, operation)}
              />
            )}
            {!isUser && message.status === "complete" && message.content && (
              <div className="mi-export">
                <span className="mi-export-label mono">Baixar:</span>
                <button type="button" className="mi-export-btn" disabled={!!exporting} onClick={() => handleExport("txt")}>{exporting === "txt" ? "..." : "TXT"}</button>
                <button type="button" className="mi-export-btn" disabled={!!exporting} onClick={() => handleExport("csv")}>{exporting === "csv" ? "..." : "CSV"}</button>
                <button type="button" className="mi-export-btn" disabled={!!exporting} onClick={() => handleExport("pdf")}>{exporting === "pdf" ? "..." : "PDF"}</button>
                {exportError && <span className="mi-export-err" role="alert">{exportError}</span>}
              </div>
            )}
            {vs && vs.status !== "idle" && (
              <div className="mi-voice" role="status">
                <VoiceWaves status={vs.status} />
                <span className="mono mi-voice-label">{voiceLabel(vs.status)}</span>
                {vs.error && (
                  <span className="mi-voice-err" title={vs.error}>⚠</span>
                )}
                {voiceActions && (
                  <span className="mi-voice-btns">
                    {(vs.status === "playing" || vs.status === "paused" || vs.status === "generating") && (
                      <button
                        type="button"
                        onClick={() => voiceActions.stopResponse(message.id)}
                        aria-label="Interromper áudio desta resposta"
                        title="Interromper áudio"
                      >
                        ■
                      </button>
                    )}
                    {vs.status === "playing" && (
                      <button
                        type="button"
                        onClick={() => voiceActions.pauseResponse(message.id)}
                        aria-label="Pausar áudio"
                        title="Pausar"
                      >
                        ❚❚
                      </button>
                    )}
                    {vs.status === "paused" && (
                      <button
                        type="button"
                        onClick={() => voiceActions.resumeResponse(message.id)}
                        aria-label="Continuar áudio"
                        title="Continuar"
                      >
                        ▶
                      </button>
                    )}
                    {(vs.status === "done" || vs.status === "error") && (
                      <button
                        type="button"
                        onClick={() => voiceActions.replayResponse(message.id)}
                        aria-label="Reproduzir áudio novamente"
                        title="Reproduzir"
                      >
                        ↻
                      </button>
                    )}
                  </span>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </article>
  );
}
export default memo(MessageItem);
