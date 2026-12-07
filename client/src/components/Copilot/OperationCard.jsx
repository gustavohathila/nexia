import { memo, useCallback, useEffect, useState } from "react";
import { cancelAgendaOperation, confirmAgendaOperation, getAgendaOperation } from "../../services/api.js";
import { notifyAgendaChanged } from "../../services/agendaEvents.js";
import {
  OP_STATE_LABEL,
  OP_STATE_TONE,
  actionLabel,
  agendaErrorMessage,
  canCancel,
  canConfirm,
  detailRows,
  expiresInLabel,
  opState,
  resultSummary,
  serviceLabel,
} from "../Agenda/agendaModel.js";

/**
 * Card de confirmação de operação da agenda interna (Fase 6).
 *
 * O backend é o dono do estado: aqui só exibimos a visão pública recebida no
 * evento `agenda_op` e enviamos o ID de volta em confirm/cancel — nunca
 * reenviamos parâmetros (que já estão congelados no servidor).
 *
 * Estados exibidos: pending → executing → done | failed,
 *                    pending → cancelled | expired.
 */
function OperationCard({ operation, onUpdate }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [, setTick] = useState(0);

  const state = opState(operation);

  // Re-render por segundo enquanto pendente: faz a contagem regressiva e
  // transição para "expired" acontecerem sem tocar no backend.
  useEffect(() => {
    if (state !== "pending") return undefined;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [state]);

  const applyOperation = useCallback(
    (next) => {
      if (next) onUpdate?.(next);
    },
    [onUpdate]
  );

  const confirm = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const data = await confirmAgendaOperation(operation.id);
      applyOperation(data?.operation);
    } catch (err) {
      // Rede morta: mantém o card como está (o pendente continua válido).
      if (err?.code === "BACKEND_UNREACHABLE") {
        setError(err.message);
      } else {
        // Erro de estado (expirada/já usada) ou falha de execução: o backend
        // já registrou o desfecho — re-sincroniza em vez de adivinhar.
        try {
          const data = await getAgendaOperation(operation.id);
          applyOperation(data?.operation);
        } catch {
          setError(agendaErrorMessage(err?.code, err?.message));
        }
      }
    } finally {
      setBusy(false);
      notifyAgendaChanged();
    }
  }, [applyOperation, busy, operation.id]);

  const cancel = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const data = await cancelAgendaOperation(operation.id);
      applyOperation(data?.operation);
    } catch (err) {
      if (err?.code === "BACKEND_UNREACHABLE") {
        setError(err.message);
      } else {
        try {
          const data = await getAgendaOperation(operation.id);
          applyOperation(data?.operation);
        } catch {
          setError(agendaErrorMessage(err?.code, err?.message));
        }
      }
    } finally {
      setBusy(false);
      notifyAgendaChanged();
    }
  }, [applyOperation, busy, operation.id]);

  const rows = detailRows(operation);
  const showConfirm = canConfirm(operation) && !busy;
  const showCancel = canCancel(operation) && !busy;
  const summary = state === "done" ? resultSummary(operation.result) : null;
  const failure = state === "failed" ? operation.error : null;

  return (
    <div className="gop" data-state={state} role="group" aria-label={`Operação da agenda: ${actionLabel(operation)}`}>
      <div className="gop-head">
        <span className="gop-svc">{serviceLabel(operation.service)}</span>
        <span className="gop-title">{actionLabel(operation)}</span>
        <span className="gop-state" data-tone={OP_STATE_TONE[state]}>
          {busy ? "Executando…" : OP_STATE_LABEL[state]}
        </span>
      </div>

      {rows.length > 0 && (
        <dl className="gop-details">
          {rows.map((row, index) => (
            <div key={`${row.label}-${index}`} className="gop-row">
              <dt>{row.label}</dt>
              <dd title={row.truncated ? row.full : undefined}>{row.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {state === "pending" && (
        <p className="gop-expiry mono">
          Expira em {expiresInLabel(operation.expiresAt)}
        </p>
      )}

      {state === "done" && <p className="gop-note ok">{summary ?? "Operação concluída."}</p>}
      {state === "cancelled" && <p className="gop-note">Operação cancelada. Nada foi alterado.</p>}
      {state === "expired" && <p className="gop-note">A confirmação expirou. Peça a operação novamente.</p>}
      {state === "failed" && (
        <p className="gop-note bad" role="alert">
          {failure?.message ?? agendaErrorMessage(failure?.code)}
        </p>
      )}
      {error && <p className="gop-note bad" role="alert">{error}</p>}

      {(showConfirm || showCancel) && (
        <div className="gop-actions">
          {showConfirm && (
            <button type="button" className="gop-btn primary" onClick={confirm}>
              Confirmar
            </button>
          )}
          {showCancel && (
            <button type="button" className="gop-btn" onClick={cancel}>
              Cancelar
            </button>
          )}
          <span className="gop-hint">A escrita só acontece após confirmação.</span>
        </div>
      )}

      {busy && (
        <p className="gop-busy" role="status">
          <span className="gop-spin" aria-hidden="true" />
          Executando na agenda…
        </p>
      )}
    </div>
  );
}
export default memo(OperationCard);
