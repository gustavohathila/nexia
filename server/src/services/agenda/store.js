/**
 * Regras de domínio da agenda interna — Fase 6.
 *
 * Camada entre o SQLite (`db.js`) e o resto do sistema: valida, normaliza e
 * devolve eventos em um formato único. Nenhuma lógica de rede, nenhum
 * acesso direto do Gemini ao banco (o modelo fala com `agendaContext.js`,
 * que usa SOMENTE as funções públicas deste módulo).
 *
 * Modelo normalizado de evento:
 *   { id, title, description, location, day, startTime, endTime, allDay,
 *     category, priority, status, createdAt, updatedAt, done, overdue }
 *
 * Datas: `day` = "YYYY-MM-DD" (America/Fortaleza), `startTime`/`endTime` =
 * "HH:MM". Sem conversão UTC em nenhum ponto — ver `timezone.js`.
 */

import { randomUUID } from "node:crypto";
import { DB_LIMITS, query, run } from "./db.js";
import { dayISO, dayLabel, addMinutesLocal, localISO, timeLabel, partsOf } from "../timezone.js";

/** Categorias aceitas (lista fechada — evita sujeira no banco). */
export const CATEGORIES = [
  "geral",
  "trabalho",
  "saude",
  "estudo",
  "pessoal",
  "financas",
  "lazer",
  "familia",
];

/** Prioridades aceitas. */
export const PRIORITIES = ["baixa", "media", "alta"];

/** Status aceitos: pendente é o padrão; concluído só por ação explícita. */
export const STATUSES = ["pendente", "concluido"];

/** Limites do serviço (espelham os do Fase 5 para manter o mesmo rigor). */
export const AGENDA_LIMITS = {
  maxResults: 50,
  maxResultsCap: 200,
  defaultDurationMinutes: 60,
  windowDays: 7,
};

export class AgendaError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "AgendaError";
    this.code = code;
    this.status = status;
  }
}

// ---------------------------------------------------------------------------
// Validação e normalização
// ---------------------------------------------------------------------------

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Confere se a string é uma data civil real (recusa 2026-02-31). */
export function isValidDay(day) {
  if (typeof day !== "string" || !DAY_RE.test(day)) return false;
  const parsed = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === day;
}

/** Confere "HH:MM" (00:00–23:59). */
export function isValidTime(time) {
  return typeof time === "string" && TIME_RE.test(time);
}

/** "HH:MM" → minutos desde 00:00 (inválido → null). */
export function minutesOf(time) {
  if (!isValidTime(time)) return null;
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

/**
 * Normaliza texto para busca: minúsculas e sem acento (NFD + strip de
 * combining marks). Usado nos dois lados da comparação em `listEvents`.
 */
function normalizeSearch(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function requireText(value, field, max, { required = true } = {}) {
  if (value == null || value === "") {
    if (required) throw new AgendaError("AGENDA_BAD_REQUEST", `Campo obrigatório: ${field}.`);
    return null;
  }
  if (typeof value !== "string") {
    throw new AgendaError("AGENDA_BAD_REQUEST", `Campo "${field}" inválido.`);
  }
  const clean = value.replace(/\s+/g, " ").trim();
  if (!clean) {
    if (required) throw new AgendaError("AGENDA_BAD_REQUEST", `Campo obrigatório: ${field}.`);
    return null;
  }
  if (clean.length > max) {
    throw new AgendaError(
      "AGENDA_BAD_REQUEST",
      `Campo "${field}" longo demais (máx. ${max} caracteres).`
    );
  }
  return clean;
}

/**
 * Valida e normaliza a ENTRADA de um compromisso (criação ou edição parcial).
 *
 * @param {object} input
 * @param {object} [options]
 * @param {boolean} [options.partial] edição: só valida o que veio preenchido
 * @param {string|null} [options.now] data civil atual (testes)
 * @returns {object} payload pronto para o banco
 */
export function validateInput(input = {}, { partial = false, now = Date.now() } = {}) {
  const out = {};

  if (input.title !== undefined || !partial) {
    out.title = requireText(input.title, "título", DB_LIMITS.title);
  }
  if (input.description !== undefined) {
    out.description = requireText(input.description, "descrição", DB_LIMITS.description, {
      required: false,
    });
  }
  if (input.location !== undefined) {
    out.location = requireText(input.location, "local", DB_LIMITS.location, { required: false });
  }

  if (input.day !== undefined || !partial) {
    if (!isValidDay(input.day)) {
      throw new AgendaError("AGENDA_BAD_REQUEST", "Data inválida (use AAAA-MM-DD).");
    }
    out.day = input.day;
  }

  const allDay = input.allDay === undefined ? undefined : Boolean(input.allDay);
  if (allDay !== undefined) out.allDay = allDay;

  // Horários: obrigatórios em compromisso datado; ausentes em dia inteiro.
  const effectiveAllDay = allDay ?? (partial ? undefined : false);
  if (input.startTime !== undefined) {
    if (input.startTime === null || input.startTime === "") {
      out.startTime = null;
    } else if (!isValidTime(input.startTime)) {
      throw new AgendaError("AGENDA_BAD_REQUEST", "Horário inicial inválido (use HH:MM).");
    } else {
      out.startTime = input.startTime;
    }
  } else if (!partial && effectiveAllDay !== true) {
    out.startTime = null; // validado depois junto com a regra de obrigatoriedade
  }

  if (input.endTime !== undefined) {
    if (input.endTime === null || input.endTime === "") {
      out.endTime = null;
    } else if (!isValidTime(input.endTime)) {
      throw new AgendaError("AGENDA_BAD_REQUEST", "Horário final inválido (use HH:MM).");
    } else {
      out.endTime = input.endTime;
    }
  }

  if (input.category !== undefined && input.category !== null && input.category !== "") {
    const category = String(input.category).toLowerCase().trim();
    if (!CATEGORIES.includes(category)) {
      throw new AgendaError(
        "AGENDA_BAD_REQUEST",
        `Categoria inválida. Use uma de: ${CATEGORIES.join(", ")}.`
      );
    }
    out.category = category;
  } else if (!partial) {
    out.category = "geral";
  }

  if (input.priority !== undefined && input.priority !== null && input.priority !== "") {
    const priority = String(input.priority).toLowerCase().trim();
    if (!PRIORITIES.includes(priority)) {
      throw new AgendaError(
        "AGENDA_BAD_REQUEST",
        `Prioridade inválida. Use uma de: ${PRIORITIES.join(", ")}.`
      );
    }
    out.priority = priority;
  } else if (!partial) {
    out.priority = "media";
  }

  if (input.status !== undefined && input.status !== null && input.status !== "") {
    const status = String(input.status).toLowerCase().trim();
    if (!STATUSES.includes(status)) {
      throw new AgendaError(
        "AGENDA_BAD_REQUEST",
        `Status inválido. Use um de: ${STATUSES.join(", ")}.`
      );
    }
    out.status = status;
  } else if (!partial) {
    out.status = "pendente";
  }

  // Regras de coerência temporal (só quando temos o quadro completo).
  const day = out.day;
  const startTime = out.startTime;
  const endTime = out.endTime;
  if (!partial && day && !out.allDay) {
    if (!startTime) {
      throw new AgendaError("AGENDA_BAD_REQUEST", "Informe o horário inicial (HH:MM).");
    }
  }
  if (day && startTime && endTime) {
    const start = minutesOf(startTime);
    const end = minutesOf(endTime);
    if (start !== null && end !== null && end <= start) {
      throw new AgendaError(
        "AGENDA_BAD_REQUEST",
        "O horário final deve ser depois do inicial."
      );
    }
  }
  if (out.allDay && startTime) {
    throw new AgendaError(
      "AGENDA_BAD_REQUEST",
      "Compromisso de dia inteiro não aceita horário inicial."
    );
  }

  if (day) out.day = day;
  void now;
  return out;
}

/**
 * Horário final efetivo: quando ausente, assume a duração padrão (60 min) —
 * apenas para exibição e detecção de conflitos; o banco guarda `NULL`.
 */
export function effectiveEnd(event) {
  if (event.allDay || !event.startTime) return event.endTime ?? null;
  if (event.endTime) return event.endTime;
  return addMinutesLocal(`2000-01-01T${event.startTime}:00`, AGENDA_LIMITS.defaultDurationMinutes)
    .slice(11, 16);
}

// ---------------------------------------------------------------------------
// Mapeamento linha ↔ evento
// ---------------------------------------------------------------------------

function rowToEvent(row, now = Date.now()) {
  if (!row) return null;
  const allDay = Boolean(row.all_day);
  // A linha é snake_case: passar `row` direto fazia `effectiveEnd` cair em
  // `!startTime` e virar null SEMPRE — o fim do compromisso sumia dos blocos
  // de leitura do chat ("Quando termina a FEPROTEC?").
  const end = allDay
    ? null
    : effectiveEnd({ allDay, startTime: row.start_time, endTime: row.end_time });
  const overdue =
    row.status === "pendente" && !isFuture({ day: row.day, startTime: row.startTime, allDay }, now);
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? null,
    location: row.location ?? null,
    day: row.day,
    startTime: row.start_time ?? null,
    endTime: row.end_time ?? null,
    effectiveEnd: end,
    allDay,
    category: row.category,
    priority: row.priority,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    done: row.status === "concluido",
    overdue,
    dayLabel: dayLabel(row.day),
  };
}

/**
 * O compromisso ainda está no futuro? Dia inteiro vale o dia INTEIRO
 * (um evento de hoje só fica "atrasado" quando o dia termina).
 */
export function isFuture({ day, startTime, allDay }, now = Date.now()) {
  const today = dayISO(now);
  if (day > today) return true;
  if (day < today) return false;
  if (allDay || !startTime) return true; // de hoje: ainda há tempo
  const parts = partsOf(now);
  if (!parts) return true;
  const nowMinutes = Number(parts.time.slice(0, 2)) * 60 + Number(parts.time.slice(3, 5));
  return minutesOf(startTime) > nowMinutes;
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

const COLUMNS =
  "id, title, description, day, start_time, end_time, all_day, location, category, priority, status, created_at, updated_at";

/**
 * Cria um compromisso. Valida antes de escrever e detecta conflitos.
 * @returns {{event: object, conflicts: object[]}}
 */
export function createEvent(input, { now = Date.now() } = {}) {
  const data = validateInput(input, { now });

  // Regra de obrigatoriedade para compromissos com horário.
  if (!data.allDay && !data.startTime) {
    throw new AgendaError("AGENDA_BAD_REQUEST", "Informe o horário inicial (HH:MM).");
  }

  const id = randomUUID();
  const ts = now;
  run(
    `INSERT INTO events (id, title, description, day, start_time, end_time, all_day,
                         location, category, priority, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      data.title,
      data.description ?? null,
      data.day,
      data.allDay ? null : data.startTime ?? null,
      data.allDay ? null : data.endTime ?? null,
      data.allDay ? 1 : 0,
      data.location ?? null,
      data.category ?? "geral",
      data.priority ?? "media",
      data.status ?? "pendente",
      ts,
      ts,
    ]
  );

  const event = getEvent(id, { now });
  return { event, conflicts: findConflicts(event, { now }) };
}

/** Busca por id (devolve null se não existir). */
export function getEvent(id, { now = Date.now() } = {}) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
  const rows = query(`SELECT ${COLUMNS} FROM events WHERE id = ?`, [id]);
  return rows.length > 0 ? rowToEvent(rows[0], now) : null;
}

/**
 * Lista compromissos com filtros opcionais — sempre em ordem cronológica.
 *
 * @param {object} [filters]
 * @param {string} [filters.from]      dia inicial (inclusive) YYYY-MM-DD
 * @param {string} [filters.to]        dia final (inclusive) YYYY-MM-DD
 * @param {string} [filters.q]         busca em título/descrição/local
 * @param {string} [filters.category]  categoria exata
 * @param {string} [filters.status]    "pendente" | "concluido"
 * @param {number} [filters.limit]
 * @param {boolean} [filters.upcoming] só compromissos ainda não concluídos
 */
export function listEvents(filters = {}, { now = Date.now() } = {}) {
  const clauses = [];
  const params = [];

  if (filters.from) {
    if (!isValidDay(filters.from)) {
      throw new AgendaError("AGENDA_BAD_REQUEST", "Data inicial inválida.");
    }
    clauses.push("day >= ?");
    params.push(filters.from);
  }
  if (filters.to) {
    if (!isValidDay(filters.to)) {
      throw new AgendaError("AGENDA_BAD_REQUEST", "Data final inválida.");
    }
    clauses.push("day <= ?");
    params.push(filters.to);
  }
  if (filters.category) {
    const category = String(filters.category).toLowerCase().trim();
    if (!CATEGORIES.includes(category)) {
      throw new AgendaError("AGENDA_BAD_REQUEST", "Categoria inválida.");
    }
    clauses.push("category = ?");
    params.push(category);
  }
  if (filters.status) {
    const status = String(filters.status).toLowerCase().trim();
    if (!STATUSES.includes(status)) {
      throw new AgendaError("AGENDA_BAD_REQUEST", "Status inválida.");
    }
    clauses.push("status = ?");
    params.push(status);
  }
  const term = filters.q ? normalizeSearch(String(filters.q)) : "";

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const limit = Math.min(
    Math.max(Number(filters.limit) || AGENDA_LIMITS.maxResults, 1),
    AGENDA_LIMITS.maxResultsCap
  );

  // Ordenação cronológica: dia e depois horário. Dia inteiro (NULL) vem
  // primeiro no dia; desempate por prioridade decrescente e criação.
  // A busca textual sai do SQL porque LIKE do SQLite não ignora acento e
  // maiúscula ("reuniao" não casaria com "Reunião"): com conjunto local
  // pequeno, filtrar em JS é rápido e garante o mesmo tratamento.
  const rows = query(
    `SELECT ${COLUMNS} FROM events ${where}
     ORDER BY day ASC,
              (start_time IS NULL) DESC,
              start_time ASC,
              CASE priority WHEN 'alta' THEN 0 WHEN 'media' THEN 1 ELSE 2 END ASC,
              created_at ASC`,
    params
  );

  let events = rows.map((row) => rowToEvent(row, now));
  if (term) {
    events = events.filter((event) =>
      [event.title, event.description, event.location].some((field) =>
        normalizeSearch(field).includes(term)
      )
    );
  }
  if (filters.upcoming) events = events.filter((event) => !event.done);
  return events.slice(0, limit);
}

/**
 * Atualiza campos de um compromisso (patch parcial). Valida cada campo
 * presente; mantém o restante intacto.
 * @returns {{event: object, conflicts: object[]}}
 */
export function updateEvent(id, patch = {}, { now = Date.now() } = {}) {
  const existing = getEvent(id, { now });
  if (!existing) {
    throw new AgendaError("AGENDA_NOT_FOUND", "Compromisso não encontrado.", 404);
  }

  const data = validateInput(patch, { partial: true, now });

  // Junta o estado atual com o patch para validar coerência temporal.
  const merged = {
    allDay: data.allDay ?? existing.allDay,
    startTime: "startTime" in data ? data.startTime : existing.startTime,
    endTime: "endTime" in data ? data.endTime : existing.endTime,
  };
  if (!merged.allDay && !merged.startTime) {
    throw new AgendaError("AGENDA_BAD_REQUEST", "Informe o horário inicial (HH:MM).");
  }
  if (merged.startTime && merged.endTime) {
    const start = minutesOf(merged.startTime);
    const end = minutesOf(merged.endTime);
    if (start !== null && end !== null && end <= start) {
      throw new AgendaError("AGENDA_BAD_REQUEST", "O horário final deve ser depois do inicial.");
    }
  }
  if (merged.allDay && merged.startTime) {
    throw new AgendaError(
      "AGENDA_BAD_REQUEST",
      "Compromisso de dia inteiro não aceita horário inicial."
    );
  }

  const fields = [];
  const params = [];
  const SET = {
    title: "title",
    description: "description",
    location: "location",
    day: "day",
    category: "category",
    priority: "priority",
    status: "status",
  };
  for (const [key, column] of Object.entries(SET)) {
    if (data[key] !== undefined) {
      fields.push(`${column} = ?`);
      params.push(data[key]);
    }
  }
  if (data.allDay !== undefined) {
    fields.push("all_day = ?");
    params.push(data.allDay ? 1 : 0);
  }
  if ("startTime" in data) {
    fields.push("start_time = ?");
    params.push(data.allDay ? null : data.startTime ?? null);
  }
  if ("endTime" in data) {
    fields.push("end_time = ?");
    params.push(data.allDay ? null : data.endTime ?? null);
  }

  if (fields.length === 0) {
    throw new AgendaError("AGENDA_BAD_REQUEST", "Nada para alterar.");
  }

  fields.push("updated_at = ?");
  params.push(now, id);
  run(`UPDATE events SET ${fields.join(", ")} WHERE id = ?`, params);

  const event = getEvent(id, { now });
  return { event, conflicts: findConflicts(event, { now }) };
}

/**
 * Exclui um compromisso pelo id. Só acontece após confirmação explícita
 * (o chamador é o executor, já validado pela rota de confirmação).
 * @returns {object} o evento que era
 */
export function deleteEvent(id, { now = Date.now() } = {}) {
  const existing = getEvent(id, { now });
  if (!existing) {
    throw new AgendaError("AGENDA_NOT_FOUND", "Compromisso não encontrado.", 404);
  }
  run("DELETE FROM events WHERE id = ?", [id]);
  return existing;
}

/** Marca/desmarca como concluído (usado pela interface e pela IA). */
export function setStatus(id, status, { now = Date.now() } = {}) {
  if (!STATUSES.includes(status)) {
    throw new AgendaError("AGENDA_BAD_REQUEST", `Status inválido: ${status}.`);
  }
  return updateEvent(id, { status }, { now });
}

// ---------------------------------------------------------------------------
// Organização: conflitos, contagens, janelas
// ---------------------------------------------------------------------------

/** Sobreposição real de dois horários ("HH:MM"), respeitando dia inteiro. */
export function overlaps(a, b) {
  if (a.allDay || b.allDay) {
    // Dia inteiro só conflita com outro de dia inteiro no mesmo dia.
    return a.allDay && b.allDay && a.day === b.day;
  }
  if (a.day !== b.day) return false;
  const aStart = minutesOf(a.startTime);
  const bStart = minutesOf(b.startTime);
  if (aStart === null || bStart === null) return false;
  const aEnd = minutesOf(effectiveEnd(a)) ?? aStart;
  const bEnd = minutesOf(effectiveEnd(b)) ?? bStart;
  return aStart < bEnd && bStart < aEnd;
}

/**
 * Compromissos que colidem com o evento informado (exclui ele próprio).
 * Usado na criação (aviso no card) e na edição.
 */
export function findConflicts(event, { now = Date.now() } = {}) {
  if (!event) return [];
  const candidates = listEvents(
    { from: event.day, to: event.day, limit: AGENDA_LIMITS.maxResultsCap },
    { now }
  );
  return candidates.filter((other) => other.id !== event.id && overlaps(event, other));
}

/** Contagens para a interface: pendentes, concluídos, hoje, conflitos. */
export function agendaStats({ now = Date.now() } = {}) {
  const today = dayISO(now);
  const rows = query(
    "SELECT status, day, COUNT(*) AS n FROM events GROUP BY status, day"
  );
  let pending = 0;
  let done = 0;
  let todayCount = 0;
  for (const row of rows) {
    if (row.status === "concluido") done += Number(row.n);
    else pending += Number(row.n);
    if (row.day === today) todayCount += Number(row.n);
  }

  const todayEvents = listEvents({ from: today, to: today, limit: AGENDA_LIMITS.maxResultsCap }, { now });
  let conflicts = 0;
  for (let i = 0; i < todayEvents.length; i += 1) {
    for (let j = i + 1; j < todayEvents.length; j += 1) {
      if (overlaps(todayEvents[i], todayEvents[j])) conflicts += 1;
    }
  }

  return { pending, done, today: todayCount, conflicts, db: null };
}

/** Rótulo legível de um horário para blocos de prompt/cards. */
export function whenLabel(event) {
  if (event.allDay) return `${event.dayLabel ?? event.day} (dia inteiro)`;
  const start = event.startTime ?? "?";
  const end = event.endTime ?? null;
  return `${event.dayLabel ?? event.day} ${start}${end ? `–${end}` : ""}`;
}

/** Exportado para o contexto de prompt (formatação de hora local). */
export { timeLabel, localISO };
