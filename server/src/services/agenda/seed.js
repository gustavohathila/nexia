/**
 * Seed de demonstração da agenda interna — eventos fictícios FEPROTEC
 * (novembro de 2026), exclusivamente para demonstração da Fase 6.
 *
 * REGRAS:
 * - Idempotente: verifica a existência (título + dia + horário de início)
 *   antes de cada inserção — reiniciar o backend NUNCA duplica eventos.
 * - Não apaga, substitui nem modifica nenhum evento já existente: só
 *   insere o que falta, usando o CRUD público de store.js (mesma validação,
 *   mesmos formatos e mesmo status padrão "pendente" do restante da agenda).
 * - Nada de locais, descrições ou campos inventados; fuso America/Fortaleza
 *   (day = "YYYY-MM-DD", startTime/endTime = "HH:MM" — sem conversão UTC).
 * - Sem rede, sem Google, sem OAuth: banco SQLite local apenas.
 *
 * Executado na inicialização do backend (server.js) quando a agenda está
 * habilitada; também chamado diretamente pelos testes.
 */

import * as store from "./store.js";

/** Os quatro compromissos demonstrativos, exatamente como especificados. */
export const DEMO_EVENTS = Object.freeze([
  Object.freeze({
    title: "FEPROTEC",
    day: "2026-11-17",
    startTime: "13:00",
    endTime: "17:00",
  }),
  Object.freeze({
    title: "FEPROTEC - DIA 2",
    day: "2026-11-18",
    startTime: "08:00",
    endTime: "11:00",
  }),
  Object.freeze({
    title: "FEPROTEC - DIA 2",
    day: "2026-11-18",
    startTime: "13:00",
    endTime: "17:00",
  }),
  Object.freeze({
    title: "FEPROTEC - DIA 3",
    day: "2026-11-19",
    startTime: "08:00",
    endTime: "11:00",
  }),
]);

/** Critério de existência: mesmo título + mesmo dia + mesmo início. */
function alreadyExists(existing, demo) {
  return existing.some(
    (event) =>
      event.title === demo.title &&
      event.day === demo.day &&
      event.startTime === demo.startTime
  );
}

/**
 * Insere os eventos demonstrativos que ainda não existem.
 * Nunca duplica, nunca modifica, nunca apaga.
 *
 * @param {object} [deps] { now } — relógio para os testes
 * @returns {{created: number, existing: number, total: number}}
 *   `created` = quantos foram inseridos NESTA chamada.
 */
export function seedDemoEvents(deps = {}) {
  const now = deps.now ?? Date.now();
  const existing = store.listEvents({}, { now });
  let created = 0;

  for (const demo of DEMO_EVENTS) {
    if (alreadyExists(existing, demo)) continue;
    // createEvent aplica validação e o status padrão "pendente".
    store.createEvent({ ...demo }, { now });
    created += 1;
  }

  return { created, existing: DEMO_EVENTS.length - created, total: DEMO_EVENTS.length };
}
