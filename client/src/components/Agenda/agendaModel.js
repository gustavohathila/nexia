/**
 * Lógica pura da agenda interna no frontend — Fase 6.
 *
 * Substitui o antigo `Google/googleModel.js` (Gmail/OAuth removidos).
 *
 * Regras do projeto aplicadas aqui:
 * - Nenhum segredo circula neste módulo (só a visão pública das operações,
 *   que o backend já expurga).
 * - O backend é a fonte da verdade: aqui só DERIVAMOS estados de exibição a
 *   partir do que ele envia (nunca inventamos compromissos ou horários).
 * - Datas: strings civis "YYYY-MM-DD" (America/Fortaleza). NUNCA passamos
 *   por `new Date("YYYY-MM-DD")` (interpretação UTC desloca o dia).
 * - Módulo sem efeitos colaterais → testável com `node --test`.
 */

/* ===================== operações pendentes ===================== */

/** Estados exibidos no card (espelha services/pending.js). */
export const OP_STATES = ["pending", "executing", "done", "cancelled", "expired", "failed"];

export const OP_STATE_LABEL = {
  pending: "Aguardando confirmação",
  executing: "Executando…",
  done: "Concluída",
  cancelled: "Cancelada",
  expired: "Expirada",
  failed: "Falhou",
};

/** Tom visual por estado (classes CSS .tone-* do card). */
export const OP_STATE_TONE = {
  pending: "warn",
  executing: "run",
  done: "ok",
  cancelled: "off",
  expired: "off",
  failed: "bad",
};

/**
 * Estado de EXIBição da operação.
 *
 * Além do status do backend, aplica a expiração local: um pendente cujo
 * `expiresAt` já passou é exibido como "expired" mesmo antes do backend
 * varrer — o botão de confirmar desaparece na hora.
 */
export function opState(operation, now = Date.now()) {
  if (!operation || typeof operation !== "object") return null;
  // Estado desconhecido (versão nova do backend) → "failed": exige ação
  // humana e nunca mostra botão de confirmação para algo que não entendemos.
  const status = OP_STATES.includes(operation.status) ? operation.status : "failed";
  if (status === "pending" && Number(operation.expiresAt) <= now) return "expired";
  return status;
}

/** Só um pendente não expirado pode ser confirmado/cancelado. */
export function canConfirm(operation, now = Date.now()) {
  return opState(operation, now) === "pending";
}

export function canCancel(operation, now = Date.now()) {
  return opState(operation, now) === "pending";
}

/** Rótulo do serviço em pt-BR. */
export function serviceLabel(service) {
  if (service === "agenda") return "Agenda";
  return typeof service === "string" && service.trim() ? service : "Agenda";
}

/** Título da operação (o backend já envia um resumo legível). */
export function actionLabel(operation) {
  if (!operation) return "Operação";
  const title = typeof operation.title === "string" ? operation.title.trim() : "";
  return title || serviceLabel(operation.service);
}

/** Limite de pares exibidos no card (o backend já corta em 12). */
export const DETAIL_MAX_ROWS = 8;
/** Valores maiores que isso são truncados com "…" (o texto completo fica no title). */
export const DETAIL_MAX_LEN = 160;

/**
 * Pares {label, value} formatados para a lista do card.
 * Trunca valores longos e descarta linhas vazias.
 */
export function detailRows(operation, { max = DETAIL_MAX_ROWS, maxLen = DETAIL_MAX_LEN } = {}) {
  const details = Array.isArray(operation?.details) ? operation.details : [];
  return details
    .slice(0, max)
    .map((d) => {
      const raw = d?.value == null ? "" : String(d.value);
      const truncated = raw.length > maxLen;
      return {
        label: d?.label == null ? "" : String(d.label),
        value: truncated ? `${raw.slice(0, maxLen)}…` : raw,
        full: raw,
        truncated,
      };
    })
    .filter((row) => row.label || row.value);
}

/**
 * Restante de validade da confirmação em texto curto.
 * @returns {string|null} "4:32" | "12s" | "expirada" | null
 */
export function expiresInLabel(expiresAt, now = Date.now()) {
  const left = Number(expiresAt) - now;
  if (!Number.isFinite(left)) return null;
  if (left <= 0) return "expirada";
  const total = Math.ceil(left / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes > 0 ? `${minutes}:${String(seconds).padStart(2, "0")}` : `${seconds}s`;
}

/**
 * Resumo do resultado em uma linha (best-effort, nunca inventa: se não
 * reconhecemos a forma, devolvemos null e o card só mostra "Concluída").
 */
export function resultSummary(result) {
  if (!result || typeof result !== "object") return null;
  const parts = [];
  if (result.title) parts.push(result.title);
  if (result.day) {
    parts.push(
      result.allDay
        ? `${result.day} (dia inteiro)`
        : `${result.day}${result.startTime ? ` ${result.startTime}${result.endTime ? `–${result.endTime}` : ""}` : ""}`
    );
  }
  if (result.deleted) parts.push("excluído");
  if (result.status === "concluido") parts.push("marcado como concluído");
  if (result.status === "pendente") parts.push("marcado como pendente");
  if (typeof result.conflictCount === "number" && result.conflictCount > 0) {
    parts.push(`${result.conflictCount} conflito(s) de horário`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

/* ===================== mensagens de erro estáveis ===================== */

/** Códigos estáveis do backend → mensagem amigável (sem segredos). */
export const AGENDA_ERROR_MESSAGES = {
  AGENDA_BAD_REQUEST: "Dados do compromisso inválidos. Corrija e tente de novo.",
  AGENDA_NOT_FOUND: "Compromisso não encontrado (pode ter sido removido). Atualize a agenda.",
  AGENDA_DISABLED: "A agenda está desativada no backend (AGENDA_ENABLED=false).",
  AGENDA_ACTION_FAILED: "A operação falhou na agenda. Tente novamente.",
  AGENDA_ERROR: "A agenda não está disponível agora. Tente novamente.",
  OPERATION_NOT_FOUND: "Operação não encontrada (o servidor pode ter reiniciado). Peça novamente.",
  OPERATION_EXPIRED: "A confirmação expirou. Peça a operação novamente.",
  OPERATION_CONSUMED: "Esta confirmação já foi utilizada.",
  ALREADY_RUNNING: "Esta operação já está em execução.",
  INVALID_OPERATION: "Operação inválida.",
  BACKEND_UNREACHABLE: "Não foi possível conectar ao servidor local. Verifique se o backend está em execução.",
  HTTP_ERROR: "O servidor respondeu com erro. Tente novamente.",
  INTERNAL: "Erro inesperado na agenda.",
};

/** Mensagem estável para um código (ou um fallback genérico). */
export function agendaErrorMessage(code, fallback = "Falha na agenda.") {
  if (code && AGENDA_ERROR_MESSAGES[code]) return AGENDA_ERROR_MESSAGES[code];
  return fallback;
}

/* ===================== datas civis (sem deslocamento UTC) ===================== */

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "YYYY-MM-DD" → {y, m, d} | null (nunca passa por Date(string)). */
export function parseIsoDay(iso) {
  const m = DAY_RE.exec(String(iso ?? ""));
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return { y, m: mo, d };
}

/** Data civil → objeto Date em UTC (apenas para formatação com timeZone UTC). */
function utcDateOf(iso) {
  const p = parseIsoDay(iso);
  if (!p) return null;
  return new Date(Date.UTC(p.y, p.m - 1, p.d));
}

/** "AAAA-MM-DD" → "dd/mm" (ou "—" sem inventar). */
export function shortDay(iso) {
  const p = parseIsoDay(iso);
  if (!p) return "—";
  return `${String(p.d).padStart(2, "0")}/${String(p.m).padStart(2, "0")}`;
}

/** Rótulo por extenso: "segunda-feira, 10 de novembro" (America/Fortaleza). */
export function dayTitle(iso) {
  const dt = utcDateOf(iso);
  if (!dt) return String(iso ?? "—");
  const text = dt.toLocaleDateString("pt-BR", {
    weekday: "long",
    day: "2-digit",
    month: "long",
    timeZone: "UTC",
  });
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Data civil de hoje (fuso local da máquina usada apenas como relógio). */
export function todayIso(now = Date.now()) {
  const d = new Date(now);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Soma dias a uma data civil (sem passar por Date/timezone). */
export function addDays(iso, days) {
  const p = parseIsoDay(iso);
  if (!p) return iso;
  const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + days));
  const pad = (n) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/* ===================== exibição de eventos ===================== */

/** Horário do evento: "14:00–15:00" | "Dia inteiro" | "—" (sem inventar). */
export function eventTimeLabel(event) {
  if (!event) return "—";
  if (event.allDay) return "Dia inteiro";
  const start = event.startTime ?? null;
  const end = event.effectiveEnd ?? event.endTime ?? null;
  if (!start) return "—";
  return end ? `${start}–${end}` : start;
}

/**
 * Estado VISUAL de um compromisso para marcadores/indicadores.
 * @returns {{label: string, tone: "ok"|"warn"|"bad"|"off", done: boolean, overdue: boolean}}
 */
export function eventState(event) {
  if (!event) return { label: "—", tone: "off", done: false, overdue: false };
  const done = event.done === true || event.status === "concluido";
  const overdue = !done && event.overdue === true;
  if (done) return { label: "Concluído", tone: "ok", done, overdue };
  if (overdue) return { label: "Atrasado", tone: "bad", done, overdue };
  return { label: "Pendente", tone: "warn", done, overdue };
}

/** Ordenação cronológica estável (dia → horário → prioridade → criação). */
export function sortChronological(events) {
  const priorityRank = { alta: 0, media: 1, baixa: 2 };
  return [...(events ?? [])].sort((a, b) => {
    if (a.day !== b.day) return a.day < b.day ? -1 : 1;
    const at = a.startTime ?? "";
    const bt = b.startTime ?? "";
    if (at !== bt) {
      if (!at) return -1; // dia inteiro primeiro
      if (!bt) return 1;
      return at < bt ? -1 : 1;
    }
    const ap = priorityRank[a.priority] ?? 1;
    const bp = priorityRank[b.priority] ?? 1;
    if (ap !== bp) return ap - bp;
    return Number(a.createdAt ?? 0) - Number(b.createdAt ?? 0);
  });
}

/** Mapa dia → eventos daquele dia (para marcadores do calendário). */
export function groupByDay(events) {
  const map = new Map();
  for (const event of sortChronological(events)) {
    const key = event?.day;
    if (!key) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(event);
  }
  return map;
}

/**
 * Marcadores de um dia: ponto visual do calendário.
 * Prioridade visual: atrasado > pendente > concluído.
 * @returns {null | {tone: "bad"|"warn"|"ok", pending: number, done: number, overdue: number}}
 */
export function dayMarker(events) {
  const list = Array.isArray(events) ? events : [];
  if (list.length === 0) return null;
  let pending = 0;
  let done = 0;
  let overdue = 0;
  for (const e of list) {
    const state = eventState(e);
    if (state.done) done += 1;
    else {
      pending += 1;
      if (state.overdue) overdue += 1;
    }
  }
  const tone = overdue > 0 ? "bad" : pending > 0 ? "warn" : "ok";
  return { tone, pending, done, overdue };
}

/**
 * Células do mês para o grid do calendário (6 semanas × 7 dias).
 * @param {number} year ex.: 2026
 * @param {number} month 0-based (0 = janeiro)
 * @returns {Array<{iso: string, day: number, inMonth: boolean, isToday: boolean}|null>}
 */
export function monthCells(year, month, today = todayIso()) {
  const firstWeekday = new Date(Date.UTC(year, month, 1)).getUTCDay(); // 0 = domingo
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const cells = [];
  for (let i = 0; i < firstWeekday; i += 1) cells.push(null);
  const pad = (n) => String(n).padStart(2, "0");
  for (let d = 1; d <= daysInMonth; d += 1) {
    const iso = `${year}-${pad(month + 1)}-${pad(d)}`;
    cells.push({ iso, day: d, inMonth: true, isToday: iso === today });
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

/** Título do mês: "Novembro de 2026". */
export function monthTitle(year, month) {
  const dt = new Date(Date.UTC(year, month, 1));
  const text = dt.toLocaleDateString("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Próximos compromissos (a partir de hoje, ainda não concluídos).
 * @param {object[]} events
 * @param {number} [limit]
 * @param {string} [today]
 */
export function upcomingEvents(events, limit = 5, today = todayIso()) {
  return sortChronological(events)
    .filter((e) => e && e.day >= today && !(e.done === true || e.status === "concluido"))
    .slice(0, Math.max(0, limit));
}

/** Eventos de UM dia, em ordem cronológica. */
export function eventsOfDay(events, iso) {
  return sortChronological(events).filter((e) => e?.day === iso);
}

/** Contagens para o rodapé do card (pendentes/concluídos/atrasados). */
export function agendaCounts(events) {
  const list = Array.isArray(events) ? events : [];
  let pending = 0;
  let done = 0;
  let overdue = 0;
  for (const e of list) {
    const state = eventState(e);
    if (state.done) done += 1;
    else {
      pending += 1;
      if (state.overdue) overdue += 1;
    }
  }
  return { total: list.length, pending, done, overdue };
}
