/**
 * Operações pendentes + confirmação explícita — Fase 6 (genérico).
 *
 * REGRA DE OURO: nenhuma escrita na agenda acontece sem que o usuário
 * tenha clicado em "Confirmar" na interface, com o backend validando.
 * (Módulo genérico: herdado da Fase 5, desacoplado do Google.)
 *
 * Garantias implementadas:
 * - Identificador único por operação (UUID v4).
 * - Parâmetros congelados na criação: a confirmação envia SÓ o id — o
 *   frontend não pode alterar parâmetros de uma operação preparada.
 * - Expiração (padrão 5 min) e estado explícito.
 * - Uso único: confirmar duas vezes → 409 (nunca executa em duplicidade).
 * - Cancelamento explícito e expiração por varredura periódica (sweep).
 * - "sim" do Gemini NUNCA confirma: só a rota HTTP de confirmação.
 * - Estado em memória (a agenda em si vive no SQLite; a fila é transitória).
 *
 * Estados: pending → executing → done | failed; pending → cancelled | expired.
 */

import { randomUUID } from "node:crypto";
import { config } from "../config.js";

/** @typedef {"pending"|"executing"|"done"|"failed"|"cancelled"|"expired"} OpStatus */

const TERMINAL = new Set(["done", "failed", "cancelled", "expired"]);

const store = new Map(); // id → registro
const recentByFingerprint = new Map(); // fingerprint → { id, at } (anti-duplicidade)

/** TTL do registro terminais (para auditoria em memória, não p/ reexecução). */
const TERMINAL_TTL_MS = 10 * 60 * 1000;

let sweepTimer = null;

/** Reset para testes. */
export function resetPendingOps() {
  store.clear();
  recentByFingerprint.clear();
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
}

/** Agenda varredura periódica de expirados (uma vez por minuto). */
export function startSweeper() {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [id, op] of store) {
      if (op.status === "pending" && op.expiresAt <= now) {
        op.status = "expired";
        op.finishedAt = now;
      } else if (TERMINAL.has(op.status) && op.finishedAt && now - op.finishedAt > TERMINAL_TTL_MS) {
        store.delete(id);
      }
    }
  }, 60_000);
  sweepTimer.unref?.();
}

/** Fingerprint estável do pedido (evita operação duplicada por reenvio). */
function fingerprintOf({ service, action, params }) {
  return `${service}::${action}::${JSON.stringify(params ?? {})}`;
}

/**
 * Cria uma operação pendente.
 *
 * @param {object} p
 * @param {string} p.service       identificador do serviço (ex.: "agenda")
 * @param {string} p.action        identificador da ação (ex.: "create_event")
 * @param {object} p.params        parâmetros congelados (validados antes)
 * @param {string} p.title         resumo exibido ao usuário
 * @param {Array<{label:string,value:string}>} [p.details] pares para o card
 * @returns {{id:string,status:OpStatus,expiresAt:number,...}}
 */
export function createPending({ service, action, params, title, details = [] }) {
  if (!service || !action || !params || typeof params !== "object") {
    throw new PendingError("INVALID_OPERATION", "Operação malformada.", 400);
  }
  if (!title || typeof title !== "string") {
    throw new PendingError("INVALID_OPERATION", "Operação sem título.", 400);
  }

  // Varredura de expirados antes de criar (mantém a memória enxuta).
  sweepExpired();

  const now = Date.now();
  const fp = fingerprintOf({ service, action, params });

  // Anti-duplicidade: mesma operação preparada há instantes → reutiliza o
  // pendente (clique repetido / reenvio da requisição não cria nova ordem).
  const recent = recentByFingerprint.get(fp);
  if (recent) {
    const existing = store.get(recent.id);
    if (existing && existing.status === "pending" && existing.expiresAt > now) {
      return publicView(existing);
    }
    recentByFingerprint.delete(fp);
  }

  const id = randomUUID();
  const ttl = config.agenda.pendingTtlMs;
  const record = {
    id,
    service,
    action,
    params: structuredClone(params),
    title,
    details: Array.isArray(details) ? details.slice(0, 12) : [],
    status: "pending",
    createdAt: now,
    expiresAt: now + ttl,
    finishedAt: null,
    result: null,
    error: null,
    executions: 0,
  };
  store.set(id, record);
  recentByFingerprint.set(fp, { id, at: now });

  // Poda dos fingerprints antigos (máx. 50 entradas).
  if (recentByFingerprint.size > 50) {
    const oldest = [...recentByFingerprint.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) recentByFingerprint.delete(oldest[0]);
  }

  return publicView(record);
}

export class PendingError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "PendingError";
    this.code = code;
    this.status = status;
  }
}

function sweepExpired() {
  const now = Date.now();
  for (const op of store.values()) {
    if (op.status === "pending" && op.expiresAt <= now) {
      op.status = "expired";
      op.finishedAt = now;
    }
  }
}

/**
 * Reserva a operação para execução (transição atômica em JS single-thread).
 * Reconfirmar → PendingError CONSUMED (idempotente e nunca em duplicidade).
 *
 * @returns {object} registro completo (com params) para o executor
 */
export function beginExecution(id) {
  sweepExpired();
  const op = store.get(id);
  if (!op) throw new PendingError("OPERATION_NOT_FOUND", "Operação não encontrada.", 404);
  if (op.status === "executing") {
    throw new PendingError("ALREADY_RUNNING", "Esta operação já está em execução.", 409);
  }
  if (op.status !== "pending") {
    throw new PendingError(
      op.status === "expired" ? "OPERATION_EXPIRED" : "OPERATION_CONSUMED",
      op.status === "expired"
        ? "A confirmação expirou. Peça a operação novamente."
        : "Esta confirmação já foi utilizada.",
      409
    );
  }
  op.status = "executing";
  op.executions += 1;
  return op;
}

/** Conclui com sucesso. */
export function completeExecution(id, result) {
  const op = store.get(id);
  if (!op) return null;
  op.status = "done";
  op.result = result ?? null;
  op.finishedAt = Date.now();
  return publicView(op);
}

/** Falha na execução (mantém o erro visível ao usuário, sem segredos). */
export function failExecution(id, error) {
  const op = store.get(id);
  if (!op) return null;
  op.status = "failed";
  op.error = {
    code: error?.code ?? "AGENDA_ACTION_FAILED",
    message: error?.message ?? "A operação falhou.",
  };
  op.finishedAt = Date.now();
  return publicView(op);
}

/** Cancelamento explícito do usuário. */
export function cancelPending(id) {
  const op = store.get(id);
  if (!op) throw new PendingError("OPERATION_NOT_FOUND", "Operação não encontrada.", 404);
  if (op.status !== "pending") {
    throw new PendingError(
      "OPERATION_CONSUMED",
      `Operação não está mais pendente (estado: ${op.status}).`,
      409
    );
  }
  op.status = "cancelled";
  op.finishedAt = Date.now();
  return publicView(op);
}

/** Consulta (o frontend só recebe a visão pública, nunca os params crus). */
export function getPending(id) {
  sweepExpired();
  const op = store.get(id);
  return op ? publicView(op) : null;
}

export function listPending() {
  sweepExpired();
  return [...store.values()]
    .filter((op) => op.status === "pending")
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(publicView);
}

/** Visão pública: sem params (o frontend confirma só pelo id). */
function publicView(op) {
  return {
    id: op.id,
    service: op.service,
    action: op.action,
    title: op.title,
    details: op.details,
    status: op.status,
    createdAt: op.createdAt,
    expiresAt: op.expiresAt,
    result: op.result,
    error: op.error,
  };
}
