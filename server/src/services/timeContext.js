import { normalizeText } from "./weatherIntent.js";

/**
 * Contexto determinístico de hora/data (America/Fortaleza).
 * Sem rede, sem LLM. Garante resposta correta para "que horas são", etc.
 */

const TIME_RE = /\b(que horas?(?: sao| s[aã]o| e| é)?|hora atual|horas? agora|hora certa|que horas tem|me diga as horas?|qual a hora|qual e a hora|qual é a hora)\b/;
const DATE_RE = /\b(que dia (?:e|é) hoje|data de hoje|qual a data|dia de hoje|em que dia estamos|hoje e que dia|que data e hoje|qual e a data de hoje|data atual)\b/;
const WEEKDAY_RE = /\b(que dia da semana|qual dia da semana)\b/;
const NOW_RE = /\b(data e hora|hora e data|momento atual|agora sao que horas|agora são que horas)\b/;

export function detectTimeIntent(text) {
  const t = normalizeText(text);
  if (!t) return null;
  const wantsTime = TIME_RE.test(t) || NOW_RE.test(t);
  const wantsDate = DATE_RE.test(t) || NOW_RE.test(t) || WEEKDAY_RE.test(t);
  // avoid false positives like "quantas horas por semana" / "há quantas horas"
  const isDuration = /\b(quantas horas|por quantas horas|horas por|hora de estudo|horas de sono|ha quantas horas|ha quanto tempo|daqui a|em quantas horas|durante|por quanto tempo)\b/.test(t);
  if (isDuration && !wantsDate) return null;
  if (!wantsTime && !wantsDate) return null;
  return { wantsTime, wantsDate };
}

function formatNow(now = new Date(), timeZone = "America/Fortaleza") {
  const fmt = new Intl.DateTimeFormat("pt-BR", {
    timeZone,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = fmt.formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type)?.value ?? "";
  const weekday = get("weekday");
  const day = get("day");
  const month = get("month");
  const year = get("year");
  const hour = get("hour");
  const minute = get("minute");
  const second = get("second");
  const iso = new Intl.DateTimeFormat("sv-SE", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).format(now).replace(" ", "T");
  const shortDate = new Intl.DateTimeFormat("pt-BR", { timeZone, day: "2-digit", month: "2-digit", year: "numeric" }).format(now);
  const shortTime = `${hour}:${minute}`;
  return { weekday, day, month, year, hour, minute, second, iso, shortDate, shortTime, timeZone };
}

export function buildTimeBlock(now = new Date(), timeZone = "America/Fortaleza") {
  const f = formatNow(now, timeZone);
  return [
    "[HORA/DATA ATUAL FORNECIDA PELO BACKEND — fonte: relógio do sistema, fuso America/Fortaleza. Use estes valores como verdade para responder sobre hora/data atual.]",
    `Data: ${f.weekday}, ${f.day} de ${f.month} de ${f.year} (${f.shortDate})`,
    `Hora atual: ${f.shortTime}:${f.second} (${f.timeZone}, UTC-03:00)`,
    `ISO local: ${f.iso}-03:00`,
    "Regras: responda de forma direta e natural; se o usuário pedir só a hora, dê a hora; se pedir data, dê a data; não invente fuso diferente; este bloco é exceção à limitação de tempo real.",
  ].join("\n");
}

export function resolveTimeContext(text, { now = new Date(), timeZone = "America/Fortaleza" } = {}) {
  const intent = detectTimeIntent(text);
  if (!intent) return "";
  return buildTimeBlock(now, timeZone);
}
