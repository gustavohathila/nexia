/**
 * Rotas da agenda interna — Fase 6 (substitui routes/google.js).
 *
 * Superfície HTTP (todas sob /api/agenda):
 * - GET  /status                      → estado + estatísticas (sem segredos)
 * - GET  /events                      → lista de compromissos (filtros)
 * - GET  /events/:id                  → detalhe de um compromisso
 * - GET  /stats                       → contagens para a interface
 * - POST /operations                  → PREPARA operação (não escreve nada)
 * - GET  /pending                     → operações aguardando confirmação
 * - GET  /pending/:id                 → uma operação
 * - POST /pending/:id/confirm         → EXECUTA (uso único, validado)
 * - POST /pending/:id/cancel          → cancela (estado explícito)
 *
 * Garantias:
 * - Escrita SÓ pela rota de confirmação (beginExecution → executeOperation).
 * - `/operations` apenas valida e cria o pendente: nenhum toque no banco.
 * - Ids seguros (^[A-Za-z0-9_-]{1,256}$) e params congelados no backend.
 * - O Gemini nunca executa SQL: este arquivo fala apenas com store/executor.
 */

import { sendJson } from "./health.js";
import { config } from "../config.js";
import {
  PendingError,
  beginExecution,
  cancelPending,
  completeExecution,
  createPending,
  failExecution,
  getPending,
  listPending,
  startSweeper,
} from "../services/pending.js";
import { executeOperation, hasAction, listActions } from "../services/agenda/executor.js";
import * as store from "../services/agenda/store.js";
import { currentDbPath } from "../services/agenda/db.js";
import { dayISO, addDaysISO } from "../services/timezone.js";

/** Mapeia erros dos serviços para { status, code, message } sem segredos. */
function errorInfo(error) {
  if (error instanceof PendingError || error instanceof store.AgendaError) {
    return { status: error.status, code: error.code, message: error.message };
  }
  return { status: 500, code: "INTERNAL", message: "Erro inesperado na agenda." };
}

function sendError(res, error) {
  const info = errorInfo(error);
  sendJson(res, info.status, { error: { code: info.code, message: info.message } });
}

function requireId(pathname, prefix) {
  const rest = pathname.slice(prefix.length);
  const id = rest.split("/").filter(Boolean)[0] ?? "";
  // UUIDs do pendente e ids do banco são conservadores: alfanumérico, - e _.
  if (!id || !/^[A-Za-z0-9_-]{1,256}$/.test(id)) return null;
  return id;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 64 * 1024) {
        reject(new store.AgendaError("AGENDA_BAD_REQUEST", "Corpo da requisição grande demais.", 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new store.AgendaError("AGENDA_BAD_REQUEST", "JSON inválido.", 400));
      }
    });
    req.on("error", reject);
  });
}

// ---------------------------------------------------------------------------
// Handler único (encaminhado pelo server.js)
// ---------------------------------------------------------------------------

export async function handleAgenda(req, res, url) {
  const { pathname } = url;
  const method = req.method;

  try {
    // ------------------------------ estado ------------------------------
    if (method === "GET" && pathname === "/api/agenda/status") {
      handleStatus(res);
      return;
    }
    if (method === "GET" && pathname === "/api/agenda/stats") {
      handleStats(res);
      return;
    }

    // ------------------------------ leituras ----------------------------
    if (method === "GET" && pathname === "/api/agenda/events") {
      handleList(res, url);
      return;
    }
    if (method === "GET" && pathname.startsWith("/api/agenda/events/")) {
      const id = requireId(pathname, "/api/agenda/events/");
      if (!id) {
        sendJson(res, 400, { error: { code: "AGENDA_BAD_REQUEST", message: "Identificador inválido." } });
        return;
      }
      const event = store.getEvent(id);
      if (!event) {
        sendJson(res, 404, { error: { code: "AGENDA_NOT_FOUND", message: "Compromisso não encontrado." } });
        return;
      }
      sendJson(res, 200, { event });
      return;
    }

    // ---------------------- preparação de operação ----------------------
    if (method === "POST" && pathname === "/api/agenda/operations") {
      await handlePrepare(req, res);
      return;
    }

    // ---------------------- operações pendentes -------------------------
    if (method === "GET" && pathname === "/api/agenda/pending") {
      sendJson(res, 200, { operations: listPending() });
      return;
    }
    if (method === "GET" && pathname.startsWith("/api/agenda/pending/")) {
      const rest = pathname.slice("/api/agenda/pending/".length);
      if (rest === "" || rest.includes("/")) {
        sendJson(res, 404, { error: { code: "OPERATION_NOT_FOUND", message: "Operação não encontrada." } });
        return;
      }
      const operation = getPending(rest);
      if (!operation) {
        sendJson(res, 404, { error: { code: "OPERATION_NOT_FOUND", message: "Operação não encontrada." } });
        return;
      }
      sendJson(res, 200, { operation });
      return;
    }
    if (method === "POST" && pathname.endsWith("/confirm")) {
      const id = requireId(pathname.replace(/\/confirm$/, ""), "/api/agenda/pending/");
      if (!id) {
        sendJson(res, 400, { error: { code: "OPERATION_NOT_FOUND", message: "Operação não encontrada." } });
        return;
      }
      await handleConfirm(res, id);
      return;
    }
    if (method === "POST" && pathname.endsWith("/cancel")) {
      const id = requireId(pathname.replace(/\/cancel$/, ""), "/api/agenda/pending/");
      if (!id) {
        sendJson(res, 400, { error: { code: "OPERATION_NOT_FOUND", message: "Operação não encontrada." } });
        return;
      }
      const operation = cancelPending(id);
      sendJson(res, 200, { operation });
      return;
    }

    sendJson(res, 404, { error: { code: "NOT_FOUND", message: "Rota não encontrada." } });
  } catch (error) {
    sendError(res, error);
  }
}

// ------------------------------- status ------------------------------------

function handleStatus(res) {
  sendJson(res, 200, {
    enabled: config.agenda.enabled,
    timezone: config.agenda.timezone,
    // Caminho do banco para o usuário saber onde está o backup
    // (apenas o caminho local — nenhum segredo).
    storage: { file: currentDbPath() },
    pendingCount: listPending().length,
    categories: store.CATEGORIES,
    priorities: store.PRIORITIES,
    actions: listActions().map((a) => a.name),
    stats: store.agendaStats(),
  });
}

function handleStats(res) {
  sendJson(res, 200, store.agendaStats());
}

// ------------------------------- leituras ----------------------------------

function handleList(res, url) {
  const p = url.searchParams;
  const now = Date.now();
  const today = dayISO(now);

  const filters = {};
  const from = p.get("from");
  const to = p.get("to");
  const period = p.get("period");

  if (from || to) {
    filters.from = from || undefined;
    filters.to = to || undefined;
  } else if (period === "today") {
    filters.from = today;
    filters.to = today;
  } else if (period === "tomorrow") {
    filters.from = addDaysISO(today, 1);
    filters.to = addDaysISO(today, 1);
  } else if (period === "week") {
    filters.from = today;
    filters.to = addDaysISO(today, 6);
  } else if (period === "upcoming") {
    filters.from = today;
  } else if (period === "month") {
    filters.from = `${today.slice(0, 7)}-01`;
    filters.to = `${today.slice(0, 7)}-31`;
  }

  if (p.get("q")) filters.q = p.get("q");
  if (p.get("category")) filters.category = p.get("category");
  if (p.get("status")) filters.status = p.get("status");
  if (p.get("limit")) filters.limit = Number(p.get("limit"));
  if (p.get("upcoming") === "1" || p.get("upcoming") === "true") filters.upcoming = true;

  const events = store.listEvents(filters, { now });
  sendJson(res, 200, { events, count: events.length });
}

// --------------------------- preparação ------------------------------------

/**
 * PREPARA uma operação a partir da interface (não escreve nada): valida os
 * parâmetros, monta o card e cria o pendente. A escrita só acontece no
 * /confirm — mesmo fluxo do chat (mesma máquina de estados).
 */
async function handlePrepare(req, res) {
  const body = await readBody(req);
  const action = body?.action;
  const params = body?.params;

  if (!hasAction(action)) {
    sendJson(res, 400, {
      error: { code: "AGENDA_BAD_REQUEST", message: `Ação desconhecida: ${String(action).slice(0, 60)}.` },
    });
    return;
  }
  if (!params || typeof params !== "object") {
    sendJson(res, 400, { error: { code: "AGENDA_BAD_REQUEST", message: "Parâmetros ausentes." } });
    return;
  }

  // Valida os params ANTES de criar o pendente (mesma validação do executor).
  try {
    validateActionParams(action, params);
  } catch (error) {
    sendError(res, error);
    return;
  }

  const details = buildDetails(action, params);
  const operation = createPending({
    service: "agenda",
    action,
    params,
    title: titleFor(action),
    details,
  });
  sendJson(res, 201, { operation });
}

function titleFor(action) {
  const map = {
    "agenda.create_event": "Criar compromisso",
    "agenda.update_event": "Alterar compromisso",
    "agenda.delete_event": "Excluir compromisso",
    "agenda.set_status": "Alterar status do compromisso",
  };
  return map[action] ?? action;
}

function validateActionParams(action, params) {
  // Reaproveita a validação do executor (ponto único de regras).
  const probe = PARAM_VALIDATORS[action];
  if (probe) probe(params);
}

const PARAM_VALIDATORS = {
  "agenda.create_event": (p) => store.validateInput(p, { partial: false }),
  "agenda.update_event": (p) => {
    if (!p.eventId) throw new store.AgendaError("AGENDA_BAD_REQUEST", "Campo obrigatório: evento.");
    const patch = { ...p };
    delete patch.eventId;
    if (Object.keys(patch).length === 0) {
      throw new store.AgendaError("AGENDA_BAD_REQUEST", "Nada para alterar.");
    }
    store.validateInput(patch, { partial: true });
  },
  "agenda.delete_event": requireEventId,
  "agenda.set_status": (p) => {
    requireEventId(p);
    if (!store.STATUSES.includes(p.status)) {
      throw new store.AgendaError("AGENDA_BAD_REQUEST", `Status inválido: ${p.status}.`);
    }
  },
};

function requireEventId(p) {
  if (typeof p.eventId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(p.eventId)) {
    throw new store.AgendaError("AGENDA_BAD_REQUEST", "Campo obrigatório: evento.", 400);
  }
}

function buildDetails(action, params) {
  const details = [];
  const event = params.eventId ? store.getEvent(params.eventId) : null;

  if (action === "agenda.create_event") {
    details.push({ label: "Título", value: params.title ?? "—" });
    details.push({
      label: "Data",
      value: params.allDay
        ? `${params.day} (dia inteiro)`
        : `${params.day} ${params.startTime ?? "?"}${params.endTime ? `–${params.endTime}` : ""}`,
    });
    if (params.location) details.push({ label: "Local", value: params.location });
    if (params.description) details.push({ label: "Descrição", value: params.description });
    details.push({ label: "Categoria", value: params.category ?? "geral" });
    details.push({ label: "Prioridade", value: params.priority ?? "media" });
  } else if (event) {
    details.push({ label: "Título", value: event.title });
    details.push({ label: "Quando", value: store.whenLabel(event) });
    details.push({ label: "Status", value: event.done ? "concluído" : "pendente" });
    details.push({ label: "Evento (id)", value: event.id });
    if (action === "agenda.update_event") {
      if (params.day || params.startTime) {
        details.push({
          label: "Novo horário",
          value: `${params.day ?? event.day} ${params.startTime ?? event.startTime}${
            params.endTime ? `–${params.endTime}` : ""
          }`,
        });
      }
      if (params.title) details.push({ label: "Novo título", value: params.title });
    }
    if (action === "agenda.set_status") {
      details.push({ label: "Novo status", value: params.status === "concluido" ? "concluído" : "pendente" });
    }
  }
  return details;
}

// --------------------------- confirmação -----------------------------------

/**
 * PONTO ÚNICO de escrita: beginExecution (uso único + não expirado) →
 * executeOperation (valida parâmetros) → complete/fail. O frontend envia
 * APENAS o id; os params congelados vêm do backend.
 */
async function handleConfirm(res, id) {
  let op;
  try {
    op = beginExecution(id);
  } catch (error) {
    sendError(res, error); // 404/409: não encontrada, expirada ou já usada
    return;
  }

  try {
    const result = await executeOperation({ action: op.action, params: op.params });
    const operation = completeExecution(id, result);
    sendJson(res, 200, { operation });
  } catch (error) {
    const info = errorInfo(error);
    failExecution(id, error);
    // O card recebe o estado "failed" + o motivo estável (sem segredos).
    sendJson(res, info.status, {
      operation: getPending(id),
      error: { code: info.code, message: info.message },
    });
  }
}

// Inicia a varredura de expirados assim que as rotas entram no servidor.
startSweeper();
