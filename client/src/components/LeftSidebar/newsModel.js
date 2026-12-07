/**
 * Modelo puro do card de notícias — Fase 4.2, Etapa C.
 *
 * Funções sem React e sem DOM, usadas pelo LeftSidebar e cobertas por
 * testes (client/test/newsModel.test.js). Nenhum dado é inventado:
 * tudo provém exclusivamente do payload de GET /api/news; o "resumo" é o
 * excerpt do próprio feed, a data vem de `publishedAt` (ou "—" quando o
 * backend não a informou) e links fora de http(s) são descartados.
 */

/** Fuso do projeto (mesmo do backend). */
export const TIMEZONE = "America/Fortaleza";

/** Itens exibidos no card (§9 do plano). */
export const NEWS_CARD_ITEMS = 5;

/** Excerpt exibido por notícia (1 linha — §9). */
export const NEWS_SUMMARY_LIMIT = 120;

/** Rótulos pt-BR das categorias do contrato (`all|tech|ai|dev|security`). */
const CATEGORY_LABELS = Object.freeze({
  security: "SEGURANÇA",
  ai: "IA",
  dev: "DEV",
  tech: "TECNOLOGIA",
});

/** Prioridade de exibição: a categoria mais específica vence. */
const CATEGORY_PRIORITY = Object.freeze(["security", "ai", "dev", "tech"]);

const DATE_FMT = new Intl.DateTimeFormat("pt-BR", {
  timeZone: TIMEZONE,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * Tempo relativo pt-BR determinístico (sem dependência de biblioteca):
 * "agora" · "há 12 min" · "há 3h" · "ontem" · "há 2 dias" · futuro/inválido → "—".
 * Nenhuma data é inventada: sem `publishedAt` válido, retorna "—".
 */
export function fmtRelativeTime(iso, now = Date.now()) {
  if (typeof iso !== "string" || iso.trim() === "") return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  const diff = ms - now;
  if (diff > 60000) return "—"; // futuro (relógio do feed/ambiente) → sem afirmação
  const abs = Math.abs(diff);
  const MINUTE = 60000;
  const HOUR = 3600000;
  const DAY = 86400000;
  if (abs < MINUTE) return "agora";
  if (abs < HOUR) return `há ${Math.max(1, Math.round(abs / MINUTE))} min`;
  if (abs < DAY) return `há ${Math.max(1, Math.floor(abs / HOUR))}h`;
  if (abs < 2 * DAY) return "ontem";
  return `há ${Math.floor(abs / DAY)} dias`;
}

/** Data absoluta em America/Fortaleza → "dd/mm/aaaa hh:mm"; inválida → "—". */
export function fmtNewsDate(iso) {
  if (typeof iso !== "string" || iso.trim() === "") return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  const parts = DATE_FMT.formatToParts(ms);
  const get = (type) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")} ${get("hour")}:${get("minute")}`;
}

/**
 * Excerpt de 1 linha: corta em `limit` com "…"; ausente/vazio → null
 * (a linha de resumo simplesmente não é renderizada — nunca inventada).
 */
export function excerptLine(text, limit = NEWS_SUMMARY_LIMIT) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.length <= limit) return trimmed;
  return `${trimmed.slice(0, limit - 1)}…`;
}

/** Rótulo da categoria mais específica (null → sem chip). */
export function newsCategoryLabel(categories) {
  if (!Array.isArray(categories)) return null;
  for (const key of CATEGORY_PRIORITY) {
    if (categories.includes(key)) return CATEGORY_LABELS[key];
  }
  return null;
}

/**
 * Link seguro: somente http(s) válido chega ao `href` (o backend já valida;
 * aqui é a última barreira antes do DOM). Qualquer outro caso → null.
 */
export function safeNewsUrl(url) {
  if (typeof url !== "string" || url.trim() === "") return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return url;
}

/**
 * Payload → view-model das linhas do card (máx. `limit`).
 * Campos ausentes viram null/"—" — nada é preenchido com dado inventado.
 */
export function buildNewsItems(payload, limit = NEWS_CARD_ITEMS, now = Date.now()) {
  const raw = Array.isArray(payload?.items) ? payload.items : [];
  return raw.slice(0, Math.max(0, limit)).map((item, index) => {
    const publishedAt = typeof item?.publishedAt === "string" ? item.publishedAt : null;
    const title = typeof item?.title === "string" ? item.title.trim() : "";
    const url = safeNewsUrl(item?.url);
    return {
      id: typeof item?.id === "string" && item.id ? item.id : `sem-id-${index}`,
      title: title || "Sem título",
      summary: excerptLine(item?.summary),
      source: typeof item?.source === "string" && item.source.trim() ? item.source : "Fonte não identificada",
      categoryLabel: newsCategoryLabel(item?.category),
      url,
      publishedAt,
      relative: fmtRelativeTime(publishedAt, now),
      dateLabel: fmtNewsDate(publishedAt),
    };
  });
}

/**
 * Aviso de sucesso parcial: "2 de 8 fontes indisponíveis" (§9).
 * Sem fontes caídas (ou sem a lista) → null.
 */
export function sourcesWarning(payload) {
  const sources = Array.isArray(payload?.sources) ? payload.sources : [];
  if (sources.length === 0) return null;
  const failed = sources.filter((source) => source && source.ok === false).length;
  if (failed === 0) return null;
  return `${failed} de ${sources.length} fontes indisponíveis nesta atualização.`;
}

/**
 * Badge de status do card (espelha `weatherStatus` do clima):
 * carregando → atualizando… → erro / desatualizado / atualizado.
 */
export function newsStatusBadge(news) {
  if (!news) return undefined;
  if (news.phase === "loading") return "carregando";
  if (news.refreshing) return "atualizando…";
  if (news.phase === "error" && !news.data) return "erro";
  if (news.data?.stale) return "desatualizado";
  if (news.data) return "atualizado";
  return undefined;
}
