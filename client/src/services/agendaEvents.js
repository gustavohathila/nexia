/**
 * Evento de janela usado para desacoplar o chat (que confirma/cancela
 * operações da agenda) do card de status/calendário do sidebar.
 *
 * Quando uma operação muda de estado, os widgets re-consultam
 * GET /api/agenda/events e atualizam marcadores/contagens sem prop drilling.
 */
export const AGENDA_CHANGED_EVENT = "nexia:agenda-changed";

/** Dispara a re-consulta da agenda (idempotente; seguro em qualquer ambiente). */
export function notifyAgendaChanged() {
  try {
    window.dispatchEvent(new Event(AGENDA_CHANGED_EVENT));
  } catch {
    /* ambiente sem window (testes): nada a fazer */
  }
}

/** Assina o evento; devolve a função de cancelamento. */
export function onAgendaChanged(handler) {
  try {
    window.addEventListener(AGENDA_CHANGED_EVENT, handler);
    return () => window.removeEventListener(AGENDA_CHANGED_EVENT, handler);
  } catch {
    return () => {};
  }
}
