/**
 * Modelo puro do protocolo de inicialização — Fase 8.
 *
 * Funções SEM React, SEM DOM e SEM rede: montam os cinco textos falados do
 * briefing a partir de dados REAIS já carregados pelos hooks do App
 * (useWeather / useAgenda / useNews). Cobertas por
 * client/test/briefingModel.test.js.
 *
 * Regras inegociáveis desta fase:
 * - Nada é inventado. Sem dado → frase honesta de indisponibilidade.
 * - Reaproveita formatadores já testados do projeto (fmtNumber, shortDay,
 *   dayTitle, eventTimeLabel, sortChronological): zero duplicação.
 * - Todo texto fica MUITO abaixo de ELEVENLABS_MAX_CHARS (2000), porque a
 *   síntese falha em vez de truncar silenciosamente.
 * - Conteúdo de evento/notícia é DADO, não instrução (anti-injection).
 */

import { fmtNumber } from "../../components/WeatherPanel/weatherModel.js";
import {
  eventTimeLabel,
  dayTitle,
  sortChronological,
} from "../../components/Agenda/agendaModel.js";
import { spokenTimeRange } from "./spokenTime.js";

/** Fuso do projeto (mesmo do backend). */
export const TIMEZONE = "America/Fortaleza";

/** Etapa 1 — saudação literal exigida pela spec. */
export const GREETING_TEXT = "Olá, senhor. Nada exige interromper seu dia antes do deploy.";

/** Etapa 5 — encerramento literal exigido pela spec. */
export const CLOSING_TEXT =
  "O que temos para hoje senhor? Quero manter o foco naquilo que é nossa prioridade.";

/** Rótulos das etapas exibidos na legenda do briefing. */
export const STAGE_LABELS = Object.freeze({
  standby: "AGUARDANDO AUTORIZAÇÃO",
  greeting: "ETAPA 1 · SAUDAÇÃO",
  weather: "ETAPA 2 · CONDIÇÕES METEOROLÓGICAS",
  agenda: "ETAPA 3 · COMPROMISSOS DO MÊS",
  news: "ETAPA 4 · NOTÍCIA DE TECNOLOGIA",
  closing: "ETAPA 5 · ENCERRAMENTO",
});

/** Ordem pedida na spec (diferente da ordem canônica do backend). */
export const BRIEFING_CITY_ORDER = Object.freeze(["maracanau", "fortaleza", "pacatuba"]);

/** Teto de fala por etapa (chars) — folga grande até o limite do TTS. */
export const SPEECH_LIMITS = Object.freeze({ weather: 760, agenda: 760, news: 760 });

/** Limite de fala das frases fixas (só por consistência). */
export const FIXED_LIMIT = 400;

/* ===================== helpers ===================== */

/** Colapsa espaços e corta em `max` com "…". Vazio → "". */
export function truncate(text, max) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/** Número finite ou null (nunca vira 0 por engano). */
function num(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/* ===================== ETAPA 2 · clima ===================== */

/** Probabilidade mínima para considerar "chuva agora". */
export const RAIN_NOW_PCT = 60;
/** Probabilidade mínima nas próximas horas / do dia. */
export const RAIN_SOON_PCT = 70;
/** Janela de atenção em horas a partir de agora. */
export const RAIN_WINDOW_HOURS = 12;

/** Código WMO de chuva/tempestade (mesma faixa do weatherModel). */
export function isRainCode(code) {
  const n = num(code);
  if (n === null) return false;
  return (n >= 51 && n <= 67) || (n >= 80 && n <= 82) || (n >= 95 && n <= 99);
}

/**
 * Este local tem risco de chuva nas próximas horas?
 * Só usa campos reais do payload; ausência de dado NÃO vira risco.
 */
export function cityRainRisk(city) {
  if (!city || typeof city !== "object") return false;

  const current = city.current && typeof city.current === "object" ? city.current : null;
  if (current) {
    if (isRainCode(current.weatherCode)) return true;
    const nowPct = num(current.precipProbabilityPct);
    if (nowPct !== null && nowPct >= RAIN_NOW_PCT) return true;
  }

  const hourly = Array.isArray(city.hourly) ? city.hourly : [];
  for (const slot of hourly.slice(0, RAIN_WINDOW_HOURS)) {
    const pct = num(slot?.precipProbabilityPct);
    if (pct !== null && pct >= RAIN_SOON_PCT) return true;
  }

  const daily = Array.isArray(city.daily) ? city.daily : [];
  const dayMax = num(daily[0]?.precipProbabilityMaxPct);
  if (dayMax !== null && dayMax >= RAIN_SOON_PCT) return true;

  return false;
}

/** Locais com risco de chuva, na ordem da spec. Nunca inventa cidade. */
export function rainAlertCities(payload) {
  return briefingCities(payload)
    .filter((city) => typeof city.name === "string" && city.name.trim() !== "")
    .filter((city) => cityRainRisk(city))
    .map((city) => city.name.trim());
}

/** Cidades do payload na ordem pedida, descartando entradas inválidas. */
export function briefingCities(payload) {
  const all = Array.isArray(payload?.cities) ? payload.cities : [];
  const byId = new Map();
  for (const city of all) {
    if (city && typeof city === "object" && typeof city.id === "string") byId.set(city.id, city);
  }
  const out = [];
  for (const id of BRIEFING_CITY_ORDER) {
    const city = byId.get(id);
    if (city) out.push(city);
  }
  return out;
}

/** Clausula falada de UMA cidade; null quando não há dado nenhum. */
function cityClause(city, index) {
  const name = typeof city.name === "string" ? city.name.trim() : "";
  if (!name) return null;
  const current = city.current && typeof city.current === "object" ? city.current : null;
  const condition = typeof current?.weatherLabel === "string" ? current.weatherLabel.trim() : "";
  const temp = current ? fmtNumber(current.temperatureC) : "Indisponível";
  const hasTemp = temp !== "Indisponível";

  if (!condition && !hasTemp) return null;

  const openers = ["Em", "Em", "Já em"];
  const opener = openers[Math.min(index, openers.length - 1)];

  if (condition && hasTemp) return `${opener} ${name}, temos ${condition.toLowerCase()} e temperatura de ${temp} graus.`;
  if (condition) return `${opener} ${name}, ${condition.toLowerCase()}, sem leitura de temperatura.`;
  return `${opener} ${name}, temos ${temp} graus, sem detalhe de condição.`;
}

/**
 * Texto falado da etapa 2. Nunca inventa: sem payload → frase de
 * indisponibilidade; dado desatualizado → aviso explícito.
 * @returns {string}
 */
export function buildWeatherScript(payload, { limit = SPEECH_LIMITS.weather } = {}) {
  if (!payload || typeof payload !== "object") {
    return truncate("Não consegui consultar o clima agora, senhor.", FIXED_LIMIT);
  }

  const cities = briefingCities(payload);
  const clauses = [];
  for (const city of cities) {
    const clause = cityClause(city, clauses.length);
    if (clause) clauses.push(clause);
  }

  if (clauses.length === 0) {
    return truncate("Não consegui consultar o clima agora, senhor.", FIXED_LIMIT);
  }

  const parts = ["Senhor, começando pelo clima.", ...clauses];

  const rain = rainAlertCities(payload);
  if (rain.length > 0) {
    const list = rain.length === 1 ? rain[0] : `${rain.slice(0, -1).join(", ")} e ${rain[rain.length - 1]}`;
    parts.push(`Recomendo atenção à possibilidade de chuva em ${list}.`);
  }

  // Dado vindo de cache expirado: o projeto sempre sinaliza isso (regra de
  // veracidade da Fase 4.1) — não apresentamos dado antigo como atual.
  if (payload.stale === true) {
    parts.push("Registro que estes são da última atualização disponível, não de agora.");
  }

  return truncate(parts.join(" "), limit);
}

/* ===================== ETAPA 3 · agenda ===================== */

const isDone = (event) => event?.done === true || event?.status === "concluido";

/**
 * Chave de identidade de um evento PARA A FALA (correção 1 — compromisso
 * duplicado). `events` (mês) e `upcoming` (próximos) vêm do MESMO backend e
 * podem trazer o mesmo registro duas vezes; aqui só decidimos o que é o
 * mesmo compromisso — o banco e a API nunca são alterados.
 *
 * - `id` (quando disponível) é a fonte de verdade;
 * - sem id, combinação segura: título + dia + horário + status. Títulos
 *   iguais em datas ou horários diferentes têm chaves diferentes → ambos
 *   permanecem na fala.
 */
function eventKey(event) {
  if (event && event.id !== undefined && event.id !== null && event.id !== "") {
    return `id:${event.id}`;
  }
  return [
    "k",
    event?.title ?? "",
    event?.day ?? "",
    event?.startTime ?? "",
    event?.endTime ?? "",
    event?.allDay === true ? "1" : "0",
    event?.status ?? "",
    event?.done === true ? "1" : "0",
  ].join("|");
}

/** Remove duplicatas preservando a primeira ocorrência (ordem estável). */
function dedupeEvents(list) {
  const seen = new Set();
  const out = [];
  for (const event of list) {
    const key = eventKey(event);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(event);
  }
  return out;
}

/** "14:00–15:00 Título" (ou "Dia inteiro Título"), sem inventar horário. */
function eventPhrase(event) {
  const title = truncate(event?.title, 90);
  if (!title) return null;
  const time = eventTimeLabel(event);
  if (!time || time === "—") return title;
  // Só a fala muda: "13:00–17:00" vira "da uma às cinco da tarde" na
  // preparação da frase (correção 2). O rótulo estruturado continua intacto
  // na API/interface/banco.
  return `${spokenTimeRange(time)} ${title}`;
}

/** Junta frases em português: "a", "a e b", "a, b e c". */
function joinPt(items) {
  const list = items.filter(Boolean);
  if (list.length === 0) return "";
  if (list.length === 1) return list[0];
  if (list.length === 2) return `${list[0]} e ${list[1]}`;
  return `${list.slice(0, -1).join(", ")} e ${list[list.length - 1]}`;
}

/**
 * Texto falado da etapa 3 — resumo INTELIGENTE, não leitura de lista.
 *
 * @param {object} input
 * @param {Array} input.events   eventos do mês visível (useAgenda.events)
 * @param {Array} input.upcoming próximos compromissos (useAgenda.upcoming)
 * @param {object} input.status  payload de GET /api/agenda/status
 * @param {string} input.today   "YYYY-MM-DD" (todayIso)
 * @returns {string}
 */
export function buildAgendaScript(
  { events, upcoming, status, today } = {},
  { limit = SPEECH_LIMITS.agenda } = {}
) {
  const month = dedupeEvents(Array.isArray(events) ? events : []);
  const soon = dedupeEvents(Array.isArray(upcoming) ? upcoming : []);
  // events (mês) e upcoming (próximos) vêm do mesmo backend e podem trazer
  // o MESMO registro: deduplicamos por id (ou título+dia+horário+status)
  // antes de montar a fala — banco e API intocados.
  const pending = dedupeEvents([...month, ...soon]).filter((e) => e && !isDone(e));

  const day = typeof today === "string" ? today : null;
  const todayList = day
    ? sortChronological(pending.filter((e) => e.day === day))
    : [];
  const nextList = sortChronological(
    pending.filter((e) => !day || e.day > day)
  );
  const restOfMonth = day
    ? month.filter((e) => !isDone(e) && e.day > day)
    : [];

  const conflicts = Math.max(0, Number(status?.stats?.conflicts) || 0);

  // Nada a relatar → frase oficial de agenda tranquila.
  if (todayList.length === 0 && nextList.length === 0 && restOfMonth.length === 0) {
    return truncate(
      "Sua agenda está tranquila no momento, senhor. Nenhum compromisso registrado para o período.",
      FIXED_LIMIT
    );
  }

  const parts = [];

  if (todayList.length > 0) {
    const phrases = todayList.slice(0, 3).map(eventPhrase).filter(Boolean);
    parts.push(`Quanto à sua agenda, senhor, hoje temos ${joinPt(phrases)}.`);
  } else {
    parts.push("Quanto à sua agenda, senhor, hoje não temos compromissos.");
  }

  if (nextList.length > 0) {
    const highlights = nextList.slice(0, 2).map((event) => {
      const phrase = eventPhrase(event);
      if (!phrase) return null;
      // "amanhã" quando couber, senão a data por extenso.
      const when = day && event.day === addOneDay(day) ? "amanhã" : dayTitle(event.day);
      return `${when}, ${phrase}`;
    }).filter(Boolean);
    if (highlights.length > 0) parts.push(`Nos próximos dias, destaco ${joinPt(highlights)}.`);
  }

  if (conflicts > 0) {
    parts.push(
      conflicts === 1
        ? "Também identifiquei um conflito de horário hoje."
        : `Também identifiquei ${conflicts} conflitos de horário hoje.`
    );
  }

  if (restOfMonth.length > 0) {
    const n = restOfMonth.length;
    parts.push(
      n === 1
        ? "Resta ainda um compromisso neste mês."
        : `Restam ainda ${n} compromissos neste mês.`
    );
  }

  return truncate(parts.join(" "), limit);
}

/** Soma dias a uma data civil "YYYY-MM-DD" (sem passar por Date/timezone). */
function addOneDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ""));
  if (!m) return null;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1));
  const pad = (n) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/* ===================== ETAPA 4 · notícia ===================== */

/**
 * Prioridade das fontes (confiabilidade relativa — mesma ordem de
 * dedup/prioridade do backend em services/news.js). Fonte desconhecida
 * recebe 0: nunca supera uma fonte da lista.
 */
export const SOURCE_PRIORITY = Object.freeze([
  "ars-technica",
  "the-verge",
  "techcrunch",
  "google-ai-blog",
  "krebs",
  "bleepingcomputer",
  "stackoverflow-blog",
  "olhar-digital",
  "canaltech",
]);

/** Peso da categoria (mais específico = mais peso). */
export const CATEGORY_BONUS = Object.freeze({ security: 4, ai: 4, dev: 3, tech: 2 });

/** Janela de "hoje" considerada recente (horas) no desempate. */
const RECENCY_WINDOW_HOURS = 48;

const DAY_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** ISO8601 → "YYYY-MM-DD" em America/Fortaleza; inválido → null. */
export function fortalezaDay(iso) {
  if (typeof iso !== "string" || iso.trim() === "") return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const parts = DAY_FMT.formatToParts(ms);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  const year = get("year");
  const month = get("month");
  const day = get("day");
  if (!year || !month || !day) return null;
  return `${year}-${month}-${day}`;
}

function categoryBonusOf(item) {
  const categories = Array.isArray(item?.category) ? item.category : [];
  let best = 0;
  for (const key of categories) {
    const weight = CATEGORY_BONUS[key];
    if (typeof weight === "number" && weight > best) best = weight;
  }
  return best;
}

function sourceScoreOf(item) {
  const id = typeof item?.sourceId === "string" ? item.sourceId : "";
  const index = SOURCE_PRIORITY.indexOf(id);
  return index === -1 ? 0 : SOURCE_PRIORITY.length - index;
}

function scoreOf(item) {
  const ageHours = num(item?.ageHours);
  const recency =
    ageHours !== null && ageHours >= 0
      ? Math.max(0, RECENCY_WINDOW_HOURS - ageHours)
      : 0;
  return sourceScoreOf(item) * 10000 + categoryBonusOf(item) * 1000 + recency;
}

/**
 * Escolhe a principal notícia de tecnologia PUBLICADA HOJE (America/
 * Fortaleza). Itens de outros dias são descartados — notícia velha nunca
 * entra no briefing. Sem candidata → null (o chamador diz a verdade).
 *
 * @param {Array} items payload de GET /api/news
 * @param {string} today "YYYY-MM-DD"
 * @returns {object|null}
 */
export function selectTechNews(items, today) {
  if (!Array.isArray(items) || typeof today !== "string" || today === "") return null;

  const candidates = items.filter((item) => {
    if (!item || typeof item.title !== "string" || item.title.trim() === "") return false;
    return fortalezaDay(item.publishedAt) === today;
  });
  if (candidates.length === 0) return null;

  let best = null;
  let bestScore = -Infinity;
  let bestMs = -Infinity;
  for (const item of candidates) {
    const score = scoreOf(item);
    const parsed = Date.parse(item.publishedAt);
    const ms = Number.isFinite(parsed) ? parsed : -Infinity;
    // Pontuação principal; empate → a mais recente.
    if (score > bestScore || (score === bestScore && ms > bestMs)) {
      best = item;
      bestScore = score;
      bestMs = ms;
    }
  }
  return best;
}

/**
 * Escolhe a notícia do BRIEFING com fallback honesto (hotfix Fase 8).
 *
 * 1. Prefere a notícia de tecnologia publicada HOJE (America/Fortaleza),
 *    ordenada pela mesma pontuação de selectTechNews.
 * 2. Não havendo nenhuma de hoje, usa a mais recente entre as confiáveis —
 *    o chamador DEVE informar a data (`isToday: false`), para que ela nunca
 *    seja apresentada como publicada hoje.
 * 3. Sem candidata plausível → { item: null, isToday: false }.
 *
 * Nunca inventa notícia e nunca descarta tudo só por falta de data de hoje.
 *
 * @param {Array} items payload de GET /api/news (formato real: `data.items`)
 * @param {string} today "YYYY-MM-DD"
 * @returns {{item: object|null, isToday: boolean}}
 */
export function selectBriefingNews(items, today) {
  const list = Array.isArray(items) ? items.filter(nonEmpty) : [];
  if (list.length === 0) return { item: null, isToday: false };

  const sameDay = selectTechNews(list, today);
  if (sameDay) return { item: sameDay, isToday: true };

  // Fallback: notícia mais recente COM data publicada utilizável.
  // Sem `publishedAt` não há como declarar a data → nunca é candidata.
  const dated = list.filter((item) => fortalezaDay(item?.publishedAt) !== null);
  if (dated.length === 0) return { item: null, isToday: false };

  let best = null;
  let bestMs = -Infinity;
  for (const item of dated) {
    const ms = Date.parse(item.publishedAt);
    if (!Number.isFinite(ms)) continue;
    if (ms > bestMs) {
      best = item;
      bestMs = ms;
    }
  }
  return { item: best, isToday: false };
}

/**
 * Extrai os itens de notícias do retorno de `useNews` (ou de um payload cru).
 *
 * CORREÇÃO (hotfix Fase 8): o hook devolve `{ data, phase, error }` e os
 * itens vivem em `data.items`. Ler `state.items` passava `undefined` a
 * selectTechNews e a ETAPA 4 sempre dizia "nenhuma notícia hoje". Aceitar
 * as duas formas torna o bug irreversível e mantém `buildScripts` utilizável
 * com payload cru (testes).
 *
 * @param {object|null} state retorno de useNews, ou payload GET /api/news
 * @returns {Array|null} null quando não há lista utilizável
 */
export function newsItemsFrom(state) {
  const items = Array.isArray(state)
    ? state
    : Array.isArray(state?.data?.items)
      ? state.data.items
      : state?.items;
  return Array.isArray(items) ? items : null;
}

/** Item com título utilizável. */
function nonEmpty(item) {
  return Boolean(item) && typeof item.title === "string" && item.title.trim() !== "";
}

/** Motivo honesto da atenção, derivado SOMENTE da categoria/fonte. */
export function newsReason(item) {
  const categories = Array.isArray(item?.category) ? item.category : [];
  const source = typeof item?.source === "string" && item.source.trim() ? item.source.trim() : "fonte acompanhada";
  if (categories.includes("security")) {
    return "Esse acontecimento merece atenção porque toca diretamente em segurança de sistemas e dados.";
  }
  if (categories.includes("ai")) {
    return "Esse acontecimento merece atenção porque é mais um capítulo relevante na corrida por inteligência artificial.";
  }
  if (categories.includes("dev")) {
    return "Esse acontecimento merece atenção porque impacta diretamente quem desenvolve software.";
  }
  return `Esse acontecimento merece atenção porque é a notícia mais recente que acompanho da ${source}.`;
}

/**
 * Texto falado da etapa 4.
 * @param {object|null} item resultado de selectBriefingNews
 * @param {object} [input]
 * @param {string|null} [input.error] quando a consulta falhou
 * @param {boolean} [input.isToday]  true quando a notícia é DE HOJE (padrão).
 *   false → a fala declara a data real (nunca apresenta notícia antiga como
 *   sendo de hoje — regra de veracidade da spec).
 * @returns {string}
 */
export function buildNewsScript(
  item,
  { error = null, isToday = true, limit = SPEECH_LIMITS.news } = {}) {
  if (error) {
    return truncate("Não consegui acessar as notícias agora, senhor.", FIXED_LIMIT);
  }
  if (!item || typeof item.title !== "string" || item.title.trim() === "") {
    return truncate(
      "Não encontrei nenhuma notícia de tecnologia publicada hoje, senhor. Prefiro dizer isso a lhe passar algo desatualizado.",
      FIXED_LIMIT
    );
  }

  const title = truncate(item.title, 170);
  const summary = truncate(item.summary, 260);
  const parts = [];
  if (isToday) {
    parts.push(`Senhor, uma notícia merece sua atenção hoje no setor de tecnologia: ${title}.`);
  } else {
    // Fora de hoje: a data é DECLARADA antes do título (spec: nunca passar
    // notícia de outro dia como se fosse publicada hoje).
    parts.push(`Senhor, não encontrei notícia de tecnologia publicada hoje. A mais recente que acompanho é de ${publishedLabel(item)}: ${title}.`);
  }
  if (summary) parts.push(summary);
  parts.push(newsReason(item));
  return truncate(parts.join(" "), limit);
}

/** "13 de novembro" a partir de publishedAt (null quando sem data). */
function publishedLabel(item) {
  const day = fortalezaDay(item?.publishedAt);
  if (!day) return "data não informada";
  const [, m, d] = day.split("-");
  const dt = new Date(Date.UTC(2000, Number(m) - 1, Number(d)));
  return dt.toLocaleDateString("pt-BR", { day: "numeric", month: "long", timeZone: "UTC" });
}

/* ===================== montagem geral ===================== */

/**
 * Monta TODOS os textos do briefing de uma vez (útil para exibir a legenda
 * mesmo sem TTS e para os testes). Devolve null nas etapas sem dado.
 */
export function buildScripts({ weather, agenda, news, today } = {}) {
  const picked = news?.error
    ? { item: null, isToday: false }
    : selectBriefingNews(newsItemsFrom(news), today);
  return {
    greeting: truncate(GREETING_TEXT, FIXED_LIMIT),
    weather: buildWeatherScript(weather?.data ?? null),
    agenda: buildAgendaScript({
      events: agenda?.events,
      upcoming: agenda?.upcoming,
      status: agenda?.status,
      today,
    }),
    news: buildNewsScript(picked.item, { error: news?.error ?? null, isToday: picked.isToday }),
    closing: truncate(CLOSING_TEXT, FIXED_LIMIT),
  };
}
