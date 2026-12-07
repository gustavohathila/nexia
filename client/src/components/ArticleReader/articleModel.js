import {
  safeNewsUrl,
  fmtNewsDate,
  fmtRelativeTime,
  newsCategoryLabel,
} from "../LeftSidebar/newsModel.js";

/**
 * Modelo puro do leitor de matérias — expansão da Fase 4.2.
 *
 * Sem React e sem DOM: transforma {item do card, payload de
 * GET /api/news/article} no view-model da página de leitura. Nada é
 * inventado — campos ausentes viram null/"—" e blocos desconhecidos ou
 * com URL não-http(s) são descartados antes de chegar ao render
 * (última barreira do cliente; o backend já sanitiza).
 */

const CONTENT_STATUSES = new Set(["full", "partial", "none"]);
const MAX_BLOCK_TEXT = 6000;
const MAX_LIST_ITEMS = 60;
const MAX_VIEW_BLOCKS = 400;

/** Avisos de conteúdo limitado (§4: nunca é uma matéria "completa" falsa). */
export const NOTICE_TEXT = Object.freeze({
  partial:
    "A fonte disponibilizou apenas parte do conteúdo desta matéria na página pública.",
  none:
    "Não foi possível obter o corpo desta matéria. Exibimos os dados disponíveis da publicação.",
});

/**
 * Texto limpo em uma linha: colapsa espaços, remove não-strings e aplica
 * teto com "…". Vazio → null (campo simplesmente não é renderizado).
 */
export function cleanLine(text, limit = 300) {
  if (typeof text !== "string") return null;
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  if (trimmed.length <= limit) return trimmed;
  return `${trimmed.slice(0, limit - 1)}…`;
}

/** Tempo estimado de leitura: <60 palavras → null (não exibir). */
export function fmtReadingTime(wordCount) {
  if (!Number.isFinite(wordCount) || wordCount < 60) return null;
  const minutes = Math.max(1, Math.round(wordCount / 200));
  return `≈ ${minutes} min de leitura`;
}

/**
 * Valida os blocos vindos do backend para renderização segura:
 * tipos conhecidos, texto string dentro do teto, imagem somente http(s)
 * (safeNewsUrl) e tetos de quantidade. Lista desconhecida → [].
 */
export function validateBlocks(blocks) {
  if (!Array.isArray(blocks)) return [];
  const out = [];
  for (const raw of blocks) {
    if (out.length >= MAX_VIEW_BLOCKS) break;
    if (!raw || typeof raw !== "object") continue;

    if (raw.type === "p" || raw.type === "quote") {
      const text = cleanLine(raw.text, MAX_BLOCK_TEXT);
      if (text) out.push({ type: raw.type, text });
    } else if (raw.type === "heading") {
      const text = cleanLine(raw.text, MAX_BLOCK_TEXT);
      if (text) {
        const level =
          Number.isInteger(raw.level) && raw.level >= 2 && raw.level <= 4 ? raw.level : 2;
        out.push({ type: "heading", level, text });
      }
    } else if (raw.type === "list") {
      const items = (Array.isArray(raw.items) ? raw.items : [])
        .map((item) => cleanLine(item, MAX_BLOCK_TEXT))
        .filter(Boolean)
        .slice(0, MAX_LIST_ITEMS);
      if (items.length > 0) out.push({ type: "list", ordered: raw.ordered === true, items });
    } else if (raw.type === "image") {
      const src = safeNewsUrl(raw.src);
      if (src) {
        out.push({
          type: "image",
          src,
          alt: cleanLine(raw.alt, 300) ?? "",
          caption: cleanLine(raw.caption, 300),
        });
      }
    }
    // tipos desconhecidos são descartados (nunca renderizados)
  }
  return out;
}

/**
 * Payload + item do card → view-model da página de leitura.
 * Sem payload (carregando), os metadados já disponíveis do card preenchem
 * cabeçalho/título enquanto o corpo chega.
 */
export function buildArticleView(item, payload) {
  const article =
    payload && typeof payload === "object" && payload.article ? payload.article : null;

  /* URL do payload tem prioridade; se inválida, cai para a do card */
  const url = safeNewsUrl(article?.url) ?? safeNewsUrl(item?.url ?? null);
  const title = cleanLine(article?.title ?? item?.title, 300) ?? "Sem título";
  const description = cleanLine(article?.description, 600);
  const summary = cleanLine(article?.summary ?? item?.summary, 300);
  const source = cleanLine(article?.source ?? item?.source, 120) ?? "Fonte não identificada";
  const author = cleanLine(article?.author, 120);
  const publishedAt =
    (typeof article?.publishedAt === "string" && article.publishedAt) ||
    (typeof item?.publishedAt === "string" && item.publishedAt) ||
    null;
  const status = CONTENT_STATUSES.has(article?.contentStatus) ? article.contentStatus : null;
  const wordCount =
    Number.isFinite(article?.wordCount) && article.wordCount > 0 ? article.wordCount : null;
  const blocks = validateBlocks(article?.blocks);

  return {
    url,
    title,
    description,
    summary,
    source,
    author,
    publishedAt,
    dateLabel: fmtNewsDate(publishedAt),
    relative: fmtRelativeTime(publishedAt),
    categoryLabel: newsCategoryLabel(article?.category ?? item?.category),
    imageUrl: safeNewsUrl(article?.imageUrl ?? null),
    origin: article?.origin === "feed" || article?.origin === "page" ? article.origin : null,
    contentStatus: status,
    notice: status && status !== "full" ? NOTICE_TEXT[status] : null,
    truncated: article?.truncated === true,
    wordCount,
    readingTime: fmtReadingTime(wordCount),
    disclaimer: cleanLine(article?.disclaimer, 400),
    hasBlocks: blocks.length > 0,
    blocks,
  };
}
