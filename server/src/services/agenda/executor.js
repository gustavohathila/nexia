/**
 * Executor de operações confirmadas — Fase 6 (agenda interna).
 *
 * Ponto ÚNICO de escrita no banco da agenda: chamado pela rota de
 * confirmação após `beginExecution()` (uso único + não expirado). O Gemini
 * nunca chama este módulo; o frontend nunca envia parâmetros na confirmação
 * (apenas o id — os params são os congelados na criação do pendente).
 *
 * Cada ação valida os próprios parâmetros antes de escrever — uma operação
 * preparada com dados ruins falha aqui, com erro claro e sem efeito colateral.
 */

import { AgendaError, CATEGORIES, PRIORITIES, STATUSES, validateInput, getEvent } from "./store.js";
import * as store from "./store.js";

/** Registro de ações: nome → validação + execução + resumo de sucesso. */
const ACTIONS = {
  "agenda.create_event": {
    service: "agenda",
    label: "Criar compromisso",
    validate(p) {
      // Validação completa: título, data, horários, categoria, prioridade.
      validateInput(p, { partial: false });
      if (!p.allDay && !p.startTime) {
        throw new AgendaError("AGENDA_BAD_REQUEST", "Informe o horário inicial (HH:MM).");
      }
    },
    run(p) {
      const { event, conflicts } = store.createEvent(p);
      return {
        eventId: event.id,
        title: event.title,
        day: event.day,
        dayLabel: event.dayLabel,
        startTime: event.startTime,
        endTime: event.effectiveEnd,
        allDay: event.allDay,
        conflictCount: conflicts.length,
        conflicts: conflicts.slice(0, 3).map((c) => ({
          title: c.title,
          startTime: c.startTime,
        })),
      };
    },
  },
  "agenda.update_event": {
    service: "agenda",
    label: "Alterar compromisso",
    validate(p) {
      requireText(p.eventId, "evento", 64);
      const patch = { ...p };
      delete patch.eventId;
      if (Object.keys(patch).length === 0) {
        throw new AgendaError("AGENDA_BAD_REQUEST", "Nada para alterar.");
      }
      validateInput(patch, { partial: true });
    },
    run(p) {
      const patch = { ...p };
      delete patch.eventId;
      const { event, conflicts } = store.updateEvent(p.eventId, patch);
      return {
        eventId: event.id,
        title: event.title,
        day: event.day,
        dayLabel: event.dayLabel,
        startTime: event.startTime,
        endTime: event.effectiveEnd,
        allDay: event.allDay,
        conflictCount: conflicts.filter((c) => c.id !== event.id).length,
      };
    },
  },
  "agenda.delete_event": {
    service: "agenda",
    label: "Excluir compromisso",
    validate(p) {
      requireText(p.eventId, "evento", 64);
    },
    run(p) {
      // Busca antes de excluir: o card mostrou os detalhes reais; aqui
      // garantimos que o id ainda existe (evita excluir o errado).
      const before = store.getEvent(p.eventId);
      if (!before) {
        throw new AgendaError("AGENDA_NOT_FOUND", "Compromisso não encontrado.", 404);
      }
      store.deleteEvent(p.eventId);
      return { eventId: p.eventId, title: before.title, deleted: true };
    },
  },
  "agenda.set_status": {
    service: "agenda",
    label: "Alterar status",
    validate(p) {
      requireText(p.eventId, "evento", 64);
      if (!STATUSES.includes(p.status)) {
        throw new AgendaError("AGENDA_BAD_REQUEST", `Status inválido: ${p.status}.`);
      }
    },
    run(p) {
      const { event } = store.setStatus(p.eventId, p.status);
      return {
        eventId: event.id,
        title: event.title,
        status: event.status,
        done: event.done,
      };
    },
  },
};

// --------------------------- validações ---------------------------

function requireText(value, field, max) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new AgendaError("AGENDA_BAD_REQUEST", `Campo obrigatório: ${field}.`, 400);
  }
  if (value.length > max) {
    throw new AgendaError(
      "AGENDA_BAD_REQUEST",
      `Campo "${field}" longo demais (máx. ${max} caracteres).`,
      400
    );
  }
}

// --------------------------- API pública ---------------------------

export function listActions() {
  return Object.entries(ACTIONS).map(([name, def]) => ({
    name,
    service: def.service,
    label: def.label,
  }));
}

export function hasAction(name) {
  return Object.prototype.hasOwnProperty.call(ACTIONS, name);
}

/**
 * Executa uma operação JÁ CONFIRMADA (o chamador fez beginExecution).
 * Qualquer falha vira AgendaError com código estável — sem vazar detalhes
 * internos.
 *
 * @param {{action:string, params:object}} op
 */
export async function executeOperation(op) {
  const def = ACTIONS[op.action];
  if (!def) {
    throw new AgendaError("AGENDA_BAD_REQUEST", `Ação desconhecida: ${op.action}.`, 400);
  }
  try {
    def.validate(op.params ?? {});
  } catch (error) {
    if (error instanceof AgendaError) throw error;
    throw new AgendaError("AGENDA_BAD_REQUEST", "Parâmetros da operação inválidos.", 400);
  }
  return def.run(op.params ?? {});
}

export { CATEGORIES, PRIORITIES, STATUSES, getEvent };
