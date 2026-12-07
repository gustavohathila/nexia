/**
 * Fuso horário e utilitários de data do projeto — Agenda interna (Fase 6).
 *
 * Módulo puro e sem dependências (nenhuma importação de rede, config ou
 * armazenamento): o detector de intenções e o construtor de contexto
 * precisam de datas reais em America/Fortaleza sem tocar em nenhum serviço.
 *
 * Todas as funções aceitam `now` injetado para testes determinísticos.
 *
 * Regra de datas: o projeto NÃO converte para UTC ao armazenar. Datas civis
 * são strings `YYYY-MM-DD` e instantes locais carregam o offset `-03:00`
 * explicitamente — isso elimina o clássico "erro de um dia" provocado por
 * round-trips UTC.
 */

export const TIMEZONE = "America/Fortaleza";

/** Offset fixo do projeto (Fortaleza não observa horário de verão desde 2019). */
export const TIMEZONE_OFFSET = "-03:00";

const DAY_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Data civil em America/Fortaleza no formato YYYY-MM-DD. */
export function dayISO(now = Date.now(), offsetDays = 0) {
  const base = typeof now === "number" ? now : Date.parse(now);
  const ms = Number.isFinite(base) ? base : Date.now();
  return DAY_FMT.format(new Date(ms + offsetDays * 86400000));
}

/** Rótulo humano "dd/mm/aaaa" (America/Fortaleza) a partir de YYYY-MM-DD. */
export function dayLabel(isoDay) {
  if (typeof isoDay !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(isoDay)) return null;
  const [, m, d] = isoDay.split("-");
  return `${d}/${m}/${isoDay.slice(0, 4)}`;
}

/** ISO com offset -03:00 (Fortaleza não observa horário de verão desde 2019). */
export function localISO(isoDay, hhmm) {
  return `${isoDay}T${hhmm}:00${TIMEZONE_OFFSET}`;
}

/** Soma dias a uma data YYYY-MM-DD (usado para o fim de eventos de dia inteiro). */
export function addDaysISO(isoDay, days) {
  const ms = Date.parse(`${isoDay}T12:00:00Z`) + days * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

/** "YYYY-MM-DD" de uma data explícita dd/mm (ano atual em Fortaleza). */
export function fromDayMonth(day, month, now = Date.now()) {
  const year = Number(dayISO(now).slice(0, 4));
  const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) && Number(month) >= 1 && Number(month) <= 12 &&
    Number(day) >= 1 && Number(day) <= 31
    ? iso
    : null;
}

/** Índice 0..6 do dia da semana em Fortaleza (0 = domingo). */
export function weekdayIndex(now = Date.now()) {
  const iso = dayISO(now);
  return new Date(`${iso}T12:00:00Z`).getUTCDay();
}

const WEEKDAY_OFFSET = { domingo: 0, segunda: 1, terca: 2, quarta: 3, quinta: 4, sexta: 5, sabado: 6 };

/**
 * Próxima ocorrência de um dia da semana (offset 0..6 a partir de hoje,
 * incluindo hoje quando o nome casa com hoje). `name` sem acento.
 */
export function nextWeekdayISO(name, now = Date.now()) {
  const target = WEEKDAY_OFFSET[name];
  if (target === undefined) return null;
  const today = weekdayIndex(now);
  const delta = (target - today + 7) % 7;
  return dayISO(now, delta);
}

/** Primeiro dia (YYYY-MM-DD) da semana civil que contém `isoDay` (segunda-feira). */
export function weekStartISO(isoDay) {
  const wd = new Date(`${isoDay}T12:00:00Z`).getUTCDay(); // 0 = domingo
  const backToMonday = (wd + 6) % 7; // domingo → 6 dias atrás
  return addDaysISO(isoDay, -backToMonday);
}

/** Primeiro dia do mês civil que contém `isoDay`. */
export function monthStartISO(isoDay) {
  return `${isoDay.slice(0, 7)}-01`;
}

/** Último dia do mês civil que contém `isoDay`. */
export function monthEndISO(isoDay) {
  const year = Number(isoDay.slice(0, 4));
  const month = Number(isoDay.slice(5, 7));
  const next = new Date(Date.UTC(month === 12 ? year + 1 : year, month === 12 ? 0 : month, 1));
  return new Date(next.getTime() - 86400000).toISOString().slice(0, 10);
}

/** "HH:MM" de um instante ISO no fuso do projeto (não inventa horário). */
export function timeLabel(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const hour = parts.find((p) => p.type === "hour")?.value ?? "--";
  const minute = parts.find((p) => p.type === "minute")?.value ?? "--";
  return `${hour}:${minute}`;
}

/**
 * Soma minutos a um instante local `YYYY-MM-DDTHH:MM:SS-03:00`, mantendo o
 * offset local (não passa por UTC — evita deslocamento de dia).
 */
export function addMinutesLocal(iso, minutes) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return toLocalOffset(new Date(ms + minutes * 60000));
}

/** Normaliza qualquer instante para o formato local do projeto (-03:00). */
export function toLocalOffset(value) {
  const ms = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return String(value);
  const shifted = new Date(ms + 3 * 3600000); // rota para o fuso de Fortaleza
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}` +
    `T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}` +
    TIMEZONE_OFFSET
  );
}

/** Componentes civis (dia + horário) de um instante, em America/Fortaleza. */
export function partsOf(value) {
  const ms = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const get = (type) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${get("hour")}:${get("minute")}`,
    seconds: get("second"),
  };
}

export { WEEKDAY_OFFSET };
