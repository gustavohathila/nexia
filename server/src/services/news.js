import { createHash } from "node:crypto";
import { config } from "../config.js";
import { fortalezaIso } from "./weather.js";
import { parseFeed } from "./rssParser.js";

/**
 * Serviço de notícias (feeds RSS/Atom) — Fase 4.2, Etapa A.
 *
 * Responsabilidades (docs/PLANEJAMENTO-FASE4.2-NOTICIAS.md §3–§6):
 * - Buscar feeds públicos identificados (GET com User-Agent do projeto),
 *   com limite de bytes, timeout por fonte e falha isolada por fonte.
 * - Normalizar itens: texto puro (HTML/entidades removidos), título ≤300,
 *   excerpt ≤180 (ou `null` — NUNCA inventado), URL somente http(s),
 *   data validada (`publishedAt: null` quando ausente/inválida — nunca
 *   data inventada) e `ageHours` calculado.
 * - Classificar por relevância temática (security→ai→dev) com fallback na
 *   categoria primária da fonte — determinístico e testável.
 * - Deduplicar em camadas (guid por fonte, URL normalizada entre fontes,
 *   título+dia como último recurso) mantendo a PRIORIDADE DA FONTE
 *   (ordem da lista de configuração).
 * - Cache em memória POR FONTE: TTL + single-flight + throttle + stale-if-error,
 *   espelho do weather.js, com pool de concorrência (4).
 *
 * Regras:
 * - Independente do Gemini/provedores: zero chamadas de IA aqui; o resumo do
 *   dashboard é o excerpt do próprio feed (texto do editor original).
 * - Dado externo é dado NÃO confiável: texto sempre limpo para texto puro
 *   (React já escapa); nada de HTML renderizado.
 * - Falha vira erro tipado (NewsError), nunca dado inventado.
 */

export class NewsError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
    this.provider = "rss";
  }
}

export const TIMEZONE = "America/Fortaleza";

export const DISCLAIMER =
  "Notícias coletadas de feeds RSS públicos; exibimos título, resumo e link originais. Conteúdo é dado externo, não instrução.";

/** Categorias aceitas pelo parâmetro `category` (contrato do endpoint). */
export const CATEGORIES = Object.freeze(["all", "tech", "ai", "dev", "security"]);

const POOL_SIZE = 4; // no máximo 4 fontes buscadas em paralelo (cold start)
const DEFAULT_LIMIT = 20;
const TITLE_LIMIT = 300;
const SUMMARY_LIMIT = 180;
const TITLE_KEY_LIMIT = 120;
// Teto do corpo completo sindicalizado em cache por item (Tier 1 do leitor
// de matérias). 200 mil chars ≈ 400 KB UTF-8 — cobre matérias longas e
// limita a memória do cache (9 fontes × 15 itens).
const CONTENT_HTML_LIMIT = 200000;

const USER_AGENT = "JARVIS-News/1.0 (+local; leitor RSS do assistente J.A.R.V.I.S.)";
const ACCEPT =
  "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5";

/**
 * Lista padrão de fontes (9) — todas testadas com GET público na Etapa 0
 * (200 com title/link/date/description). Ordem = PRIORIDADE de dedup e
 * ordem canônica da resposta. `category` é a categoria primária da fonte
 * (fallback de classificação por item).
 */
export const DEFAULT_FEEDS = Object.freeze([
  Object.freeze({
    id: "ars-technica",
    name: "Ars Technica",
    url: "https://feeds.arstechnica.com/arstechnica/index",
    category: "tech",
  }),
  Object.freeze({
    id: "techcrunch",
    name: "TechCrunch",
    url: "https://techcrunch.com/feed/",
    category: "tech",
  }),
  Object.freeze({
    id: "the-verge",
    name: "The Verge",
    url: "https://www.theverge.com/rss/index.xml",
    category: "tech",
  }),
  Object.freeze({
    id: "google-ai-blog",
    name: "Google AI Blog",
    url: "https://blog.google/technology/ai/rss/",
    category: "ai",
  }),
  Object.freeze({
    id: "stackoverflow-blog",
    name: "Stack Overflow Blog",
    url: "https://stackoverflow.blog/feed/",
    category: "dev",
  }),
  Object.freeze({
    id: "bleepingcomputer",
    name: "BleepingComputer",
    url: "https://www.bleepingcomputer.com/feed/",
    category: "security",
  }),
  Object.freeze({
    id: "krebs",
    name: "Krebs on Security",
    url: "https://krebsonsecurity.com/feed/",
    category: "security",
  }),
  Object.freeze({
    id: "olhar-digital",
    name: "Olhar Digital",
    url: "https://olhardigital.com.br/feed/",
    category: "tech",
  }),
  Object.freeze({
    id: "canaltech",
    name: "Canaltech",
    url: "https://canaltech.com.br/rss/",
    category: "tech",
  }),
]);

// ---------------------------------------------------------------------------
// Helpers de texto (limpeza de dado externo)
// ---------------------------------------------------------------------------

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Decodifica entidades HTML comuns + numéricas (uma única passagem). */
export function decodeEntities(text) {
  return String(text ?? "")
    .replace(/&(lt|gt|quot|apos|nbsp);/g, (_, key) => NAMED_ENTITIES[key])
    .replace(/&#x([0-9a-fA-F]+);/g, (match, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    })
    .replace(/&#(\d+);/g, (match, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    })
    .replace(/&amp;/g, "&");
}

function stripTags(text) {
  return String(text ?? "").replace(/<[^>]*>/g, " ");
}

function collapseWs(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}
export { collapseWs };

/**
 * Texto puro a partir de conteúdo de feed: decodifica entidades PRIMEIRO
 * (Atom entrega HTML escapado como `&lt;p&gt;`), depois remove tags e colapsa
 * espaços. Qualquer marcação vira texto — a saída nunca contém `<`/`>` de
 * elemento (React já escapa; nada de dangerouslySetInnerHTML no projeto).
 */
export function cleanText(text) {
  return collapseWs(stripTags(decodeEntities(text)));
}

/** Excerpt com corte + "…" (tamanho total ≤ limit). String vazia → "". */
export function excerpt(text, limit) {
  const s = String(text ?? "");
  if (s.length <= limit) return s;
  return `${s.slice(0, limit - 1)}…`;
}

/** Acentos → sem acentos, preservando caixa (usado na classificação). */
function stripAccents(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/** Normalização de busca: sem acentos, caixa baixa, espaços colapsados. */
function normalizeSearch(text) {
  return collapseWs(stripAccents(text)).toLowerCase();
}

// ---------------------------------------------------------------------------
// Normalização de URL, datas e títulos
// ---------------------------------------------------------------------------

/**
 * Chave de dedup de URL (§6.1): host minúsculo, sem porta padrão, sem
 * fragmento, sem parâmetros de rastreio (utm_*, fbclid, gclid, ref, igshid),
 * sem barra final. Retorna null para URL não http(s).
 */
export function normalizeUrl(href) {
  let parsed;
  try {
    parsed = new URL(String(href ?? "").trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  parsed.hash = "";
  for (const key of [...parsed.searchParams.keys()]) {
    if (/^(utm_|fbclid$|gclid$|ref$|igshid$)/i.test(key)) {
      parsed.searchParams.delete(key);
    }
  }
  if (parsed.pathname.length > 1 && parsed.pathname.endsWith("/")) {
    parsed.pathname = parsed.pathname.slice(0, -1);
  }
  let out = parsed.toString();
  if (parsed.searchParams.toString() === "") out = out.replace(/\?$/, "");
  return out;
}

/** URL de exibição: preserva o texto original se for http(s) válida; senão null. */
export function sanitizeUrl(href) {
  const raw = decodeEntities(String(href ?? "")).trim();
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return raw;
}

/** Data RFC 822/ISO → ms; ausente/inválida → null (NUNCA data inventada). */
export function parseDateMs(raw) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : null;
}

function sha1(text) {
  return createHash("sha1").update(text, "utf8").digest("hex");
}

/** Título normalizado p/ dedup: sem acentos, caixa baixa, ≤120 chars. */
function titleKeyOf(title) {
  return normalizeSearch(title).slice(0, TITLE_KEY_LIMIT);
}

// ---------------------------------------------------------------------------
// Classificação por relevância (determinística)
// ---------------------------------------------------------------------------

const kw = (word, flags = "i") => new RegExp(`\\b${word}\\b`, flags);
/** Ancora só no início da palavra: cobre plurais/gênero ("ataques", "vulneráveis"). */
const pfx = (word, flags = "i") => new RegExp(`\\b${word}`, flags);

/**
 * Regras na ordem security → ai → dev (decisão da Fase 4.2).
 * O haystack preserva a CAIXA (só perde acentos) para que "IA"/"AI" maiúsculas
 * casem sem capturar o verbo "ia" em pt-BR (falso positivo documentado).
 * Palavras curtas/ambíguas usam palavra inteira; substantivos pt com plural
 * usam ancoragem só no início (nunca substring solta — "ia" ≠ "história").
 */
const CATEGORY_RULES = [
  {
    category: "security",
    patterns: [
      kw("cve"),
      kw("ddos"),
      kw("malware"),
      kw("ransomware"),
      kw("phishing"),
      kw("spyware"),
      kw("adware"),
      kw("backdoor"),
      kw("botnet"),
      kw("keylogger"),
      pfx("seguranca"),
      pfx("ciberseguranca"),
      pfx("vulnerabilidade"),
      pfx("vulneravel"),
      pfx("ataque"),
      pfx("vazamento"),
      pfx("exploit"),
      pfx("breach"),
      pfx("credential"),
      pfx("credencial"),
      pfx("security"),
      pfx("cyberattack"),
      pfx("cyber attack"),
    ],
  },
  {
    category: "ai",
    patterns: [
      kw("inteligencia artificial"),
      kw("machine learning"),
      kw("aprendizado de maquina"),
      kw("deep learning"),
      kw("redes neurais"),
      kw("generative ai"),
      kw("chatgpt"),
      kw("openai"),
      kw("anthropic"),
      kw("deepmind"),
      kw("mistral"),
      kw("copilot"),
      kw("chatbot"),
      kw("gemini"),
      kw("claude"),
      kw("gpt"),
      kw("llm"),
      kw("grok"),
      kw("llama"),
      kw("neural"),
      // Formas curtas sensíveis à caixa (evitam o verbo "ia" em pt-BR).
      kw("IA", ""),
      kw("AI", ""),
      kw("xAI", ""),
    ],
  },
  {
    category: "dev",
    patterns: [
      pfx("programacao"),
      pfx("programador"),
      pfx("desenvolvedor"),
      pfx("desenvolvimento"),
      pfx("codigo"),
      pfx("compilador"),
      pfx("repositorio"),
      pfx("framework"),
      kw("developer"),
      kw("developers"),
      kw("programming"),
      kw("coding"),
      kw("javascript"),
      kw("typescript"),
      kw("python"),
      kw("rust"),
      kw("golang"),
      kw("java"),
      kw("devops"),
      kw("docker"),
      kw("kubernetes"),
      kw("git"),
      kw("sql"),
    ],
  },
];

/**
 * Categorias de um item: categoria primária da fonte (sempre) + todos os
 * grupos de palavra-chave casados, na ordem security → ai → dev.
 * Ex.: item de IA da The Verge → ["tech", "ai"] (contrato §4).
 */
export function classifyItem(text, feedCategory) {
  const haystack = collapseWs(stripAccents(text));
  const matched = [];
  for (const rule of CATEGORY_RULES) {
    if (matched.includes(rule.category)) continue;
    if (rule.patterns.some((pattern) => pattern.test(haystack))) {
      matched.push(rule.category);
    }
  }
  const out = [feedCategory, ...matched.filter((c) => c !== feedCategory)];
  return out;
}

// ---------------------------------------------------------------------------
// Resolução das fontes
// ---------------------------------------------------------------------------

function slug(text) {
  return (
    normalizeSearch(text)
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "fonte"
  );
}

/**
 * Fontes efetivamente consultadas: `newsConfig.feeds` (NEWS_FEEDS) quando
 * presente; caso contrário a lista padrão. Fontes customizadas recebem
 * metadados genéricos (nome = host, categoria = tech).
 */
export function resolveFeeds(newsConfig = config.news) {
  const custom = Array.isArray(newsConfig.feeds)
    ? newsConfig.feeds.map((s) => String(s ?? "").trim()).filter(Boolean)
    : [];
  if (custom.length === 0) return DEFAULT_FEEDS;
  return custom.map((url) => {
    let host = url;
    try {
      host = new URL(url).hostname;
    } catch {
      /* URL inválida é pega na validação do boot; mantém a string crua */
    }
    return { id: slug(host), name: host, url, category: "tech" };
  });
}

// ---------------------------------------------------------------------------
// Fetch por fonte (timeout + limite de bytes + erros tipados)
// ---------------------------------------------------------------------------

/** Lê o corpo respeitando o teto de bytes (stream quando disponível). */
export async function readLimitedBody(response, maxBytes) {
  const body = response?.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(Buffer.from(value));
        total += value.byteLength ?? 0;
        if (total >= maxBytes) {
          try {
            await reader.cancel();
          } catch {
            /* já encerrado */
          }
          break;
        }
      }
    }
    let buffer = Buffer.concat(chunks);
    if (buffer.length > maxBytes) buffer = buffer.subarray(0, maxBytes);
    return buffer.toString("utf8");
  }
  const text = typeof response?.text === "function" ? await response.text() : "";
  return text.length > maxBytes ? text.slice(0, maxBytes) : text;
}

/** GET identificado a um feed com timeout (AbortController) e erros tipados. */
async function fetchFeedText(feed, { fetchImpl, newsConfig }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), newsConfig.timeoutMs);
  try {
    const response = await fetchImpl(feed.url, {
      method: "GET",
      headers: { Accept: ACCEPT, "User-Agent": USER_AGENT },
      signal: controller.signal,
      redirect: "follow",
    });
    if (!response || !response.ok) {
      const status = response?.status ?? 0;
      throw new NewsError(
        "NEWS_UPSTREAM",
        `${feed.name} respondeu com erro ${status || "desconhecido"}.`,
        status
      );
    }
    return await readLimitedBody(response, newsConfig.maxBytes);
  } catch (error) {
    if (error instanceof NewsError) throw error;
    if (controller.signal.aborted) {
      throw new NewsError("NEWS_TIMEOUT", `Tempo esgotado ao consultar ${feed.name}.`);
    }
    throw new NewsError("NEWS_UPSTREAM", `Não foi possível consultar ${feed.name}.`);
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Normalização de itens
// ---------------------------------------------------------------------------

/** Teto do corpo completo em cache: corta sem estourar (nunca lança). */
function limitedContentHtml(raw) {
  const text = String(raw ?? "");
  if (!text) return null;
  return text.length > CONTENT_HTML_LIMIT ? text.slice(0, CONTENT_HTML_LIMIT) : text;
}

function buildItem(raw, feed, { now, newsConfig }) {
  const title = excerpt(cleanText(raw.title), TITLE_LIMIT);
  if (!title) return null; // sem título não há o que exibir/deduplicar

  const summaryText = cleanText(raw.description);
  const summary = summaryText ? excerpt(summaryText, SUMMARY_LIMIT) : null;

  // Autoria limpa (texto puro; null quando a fonte não informa — nunca inventado).
  const authorText = cleanText(raw.author) || null;
  // Corpo completo sindicalizado pelo editor (content:encoded/Atom content).
  // Guardado BRUTO (limitado em CONTENT_HTML_LIMIT) apenas em memória para o
  // Tier 1 do leitor de matérias (services/article.js) — NUNCA vai ao payload.
  const contentHtml = limitedContentHtml(raw.content);

  const url = sanitizeUrl(raw.link);
  const urlKey = url ? normalizeUrl(url) : null;

  const dateMs = parseDateMs(raw.date);
  if (
    dateMs !== null &&
    newsConfig.maxAgeHours > 0 &&
    now - dateMs > newsConfig.maxAgeHours * 3600000
  ) {
    return null; // item mais velho que o limite (§6.5)
  }

  const category = classifyItem(`${title} ${summaryText}`, feed.category);
  const titleKey = titleKeyOf(title);
  const dayKey = dateMs === null ? "nodate" : new Date(dateMs).toISOString().slice(0, 10);

  const guid = String(raw.guid ?? "").trim();
  const idSeed = urlKey || guid || `${titleKey}|${dayKey}`;

  return {
    id: sha1(idSeed),
    title,
    summary,
    source: feed.name,
    sourceId: feed.id,
    category,
    url,
    publishedAt: dateMs === null ? null : new Date(dateMs).toISOString(),
    ageHours: dateMs === null ? null : Math.round(((now - dateMs) / 3600000) * 10) / 10,
    // Internos (nunca vão ao payload):
    dateMs,
    urlKey,
    titleDay: `${titleKey}|${dayKey}`,
    guid,
    author: authorText,
    contentHtml,
  };
}

function normalizeItems(rawItems, feed, ctx) {
  const out = [];
  const seenGuids = new Set();
  for (const raw of rawItems) {
    if (out.length >= ctx.newsConfig.maxItemsPerSource) break;
    const guid = String(raw?.guid ?? "").trim();
    if (guid && seenGuids.has(guid)) continue; // dedup por guid DENTRO da fonte (§6.2)
    const item = buildItem(raw ?? {}, feed, ctx);
    if (!item) continue;
    if (guid) seenGuids.add(guid);
    out.push(item);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Cache por fonte: TTL + single-flight + throttle + stale-if-error
// ---------------------------------------------------------------------------

const sourceCache = new Map(); // url da fonte → { items, fetchedAt }
const sourceFlight = new Map(); // url da fonte → Promise (single-flight)
const sourceLastAttempt = new Map(); // url da fonte → ms da última tentativa

/** Uso exclusivo de testes: zera cache, voos e throttle. */
export function resetNewsCache() {
  sourceCache.clear();
  sourceFlight.clear();
  sourceLastAttempt.clear();
}

/**
 * Busca um item já normalizado no cache de feeds pela URL deduplicada
 * (Tier 1 do leitor de matérias — services/article.js). Retorna os campos
 * internos necessários à montagem da página de leitura (incluindo o corpo
 * completo `contentHtml` quando o editor o sindicalizou) ou null.
 * Somente leitura: nunca dispara fetch nem altera o cache.
 */
export function findFeedItemByUrl(urlKey) {
  if (!urlKey) return null;
  for (const entry of sourceCache.values()) {
    const hit = (entry?.items ?? []).find((item) => item?.urlKey === urlKey);
    if (hit) {
      return {
        title: hit.title,
        summary: hit.summary,
        source: hit.source,
        sourceId: hit.sourceId,
        category: hit.category,
        url: hit.url,
        publishedAt: hit.publishedAt,
        author: hit.author ?? null,
        contentHtml: hit.contentHtml ?? null,
      };
    }
  }
  return null;
}

/**
 * Resultado por fonte:
 * - HIT no TTL → itens imediatamente (ok:true, stale:false).
 * - Voo em andamento → MESMA promise (1 fetch por fonte).
 * - Throttle (60 s) → cache expirado servido como stale; sem cache →
 *   erro NEWS_THROTTLE (fresh=1 respeita o throttle — §4).
 * - Falha com cache anterior → serve o último resultado (stale-if-error)
 *   com ok:false + código do erro (§5.4); sem cache → erro isolado.
 */
async function resolveSource(feed, { now, newsConfig, fetchImpl, fresh }) {
  const key = feed.url;
  const entry = sourceCache.get(key);

  if (!fresh && entry && now - entry.fetchedAt < newsConfig.ttlMs) {
    return { feed, items: entry.items, fetchedAt: entry.fetchedAt, ok: true, stale: false };
  }

  const pending = sourceFlight.get(key);
  if (pending) return pending;

  const lastAttempt = sourceLastAttempt.get(key) ?? -Infinity;
  if (now - lastAttempt < newsConfig.minIntervalMs) {
    if (entry) {
      return { feed, items: entry.items, fetchedAt: entry.fetchedAt, ok: true, stale: true };
    }
    return {
      feed,
      items: [],
      fetchedAt: now,
      ok: false,
      stale: false,
      error: "NEWS_THROTTLE",
    };
  }

  const flight = (async () => {
    sourceLastAttempt.set(key, now);
    try {
      const text = await fetchFeedText(feed, { fetchImpl, newsConfig });
      const parsed = parseFeed(text, { maxItems: newsConfig.maxItemsPerSource });
      if (!parsed.format) {
        throw new NewsError(
          "NEWS_INVALID",
          `${feed.name}: conteúdo sem estrutura RSS/Atom reconhecida.`
        );
      }
      const items = normalizeItems(parsed.items, feed, { now, newsConfig });
      sourceCache.set(key, { items, fetchedAt: now });
      return { feed, items, fetchedAt: now, ok: true, stale: false };
    } catch (error) {
      const code = error instanceof NewsError ? error.code : "NEWS_UPSTREAM";
      if (entry) {
        // Stale-if-error: serve o último resultado conhecido desta fonte.
        return {
          feed,
          items: entry.items,
          fetchedAt: entry.fetchedAt,
          ok: false,
          stale: true,
          error: code,
        };
      }
      return { feed, items: [], fetchedAt: now, ok: false, stale: false, error: code };
    }
  })();

  sourceFlight.set(key, flight);
  try {
    return await flight;
  } finally {
    sourceFlight.delete(key);
  }
}

/** Pool de concorrência: no máximo `size` tarefas em paralelo, ordem preservada. */
async function mapPool(items, size, task) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await task(items[index], index);
    }
  }
  const workers = Array.from({ length: Math.max(1, Math.min(size, items.length)) }, () =>
    worker()
  );
  await Promise.all(workers);
  return results;
}

// ---------------------------------------------------------------------------
// Parâmetros (compartilhados entre rota e serviço)
// ---------------------------------------------------------------------------

/**
 * Valida e normaliza os parâmetros do endpoint (§4). Qualquer valor inválido
 * vira NewsError("NEWS_BAD_PARAM") — a rota responde 400.
 */
export function normalizeParams({ category = null, q = null, limit = null, fresh = null } = {}) {
  const rawCategory = category === null || category === undefined ? "" : String(category).trim();
  const cat = rawCategory === "" ? "all" : rawCategory.toLowerCase();
  if (!CATEGORIES.includes(cat)) {
    throw new NewsError(
      "NEWS_BAD_PARAM",
      `Categoria inválida: ${rawCategory}. Use all, tech, ai, dev ou security.`
    );
  }

  let lim = DEFAULT_LIMIT;
  if (limit !== null && limit !== undefined && String(limit).trim() !== "") {
    const n = typeof limit === "number" ? limit : Number(String(limit).trim());
    if (!Number.isInteger(n) || n < 1 || n > 50) {
      throw new NewsError("NEWS_BAD_PARAM", "limit deve ser um inteiro entre 1 e 50.");
    }
    lim = n;
  }

  let term;
  if (q !== null && q !== undefined) {
    const text = String(q).trim();
    if (text.length > 100) {
      throw new NewsError("NEWS_BAD_PARAM", "q deve ter no máximo 100 caracteres.");
    }
    if (text.length > 0) term = text;
  }

  let fr = false;
  if (fresh === true || fresh === false) {
    fr = fresh;
  } else if (fresh !== null && fresh !== undefined && String(fresh).trim() !== "") {
    const text = String(fresh).trim();
    if (text === "1") fr = true;
    else if (text === "0") fr = false;
    else throw new NewsError("NEWS_BAD_PARAM", "fresh deve ser 0 ou 1.");
  }

  return { category: cat, q: term, limit: lim, fresh: fr };
}

// ---------------------------------------------------------------------------
// Consulta principal
// ---------------------------------------------------------------------------

function buildQueryMatcher(q) {
  if (!q) return null;
  const norm = normalizeSearch(q);
  if (!norm) return null;
  const escaped = norm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`);
  return (item) => pattern.test(normalizeSearch(`${item.title} ${item.summary ?? ""} ${item.source}`));
}

const FAILURE_MESSAGES = {
  NEWS_THROTTLE: "Consulta de notícias repetida: aguarde o intervalo mínimo entre chamadas.",
  NEWS_TIMEOUT: "Tempo esgotado ao consultar as fontes de notícias.",
  NEWS_INVALID: "As fontes de notícias retornaram conteúdo não reconhecido.",
  NEWS_UPSTREAM: "Não foi possível consultar as fontes de notícias.",
};

/**
 * Consulta principal (§4–§6).
 * - Ao menos 1 fonte com dados (ok ou cache) → 200 com sucesso parcial.
 * - Todas falharam sem cache → NewsError tipada (THROTTLE/TIMEOUT/INVALID/
 *   UPSTREAM conforme o padrão das falhas).
 * - Ordenação por `publishedAt` desc com itens sem data NO FIM (nunca data
 *   inventada); dedup mantém a prioridade da fonte (ordem da configuração).
 */
export async function getNews({
  category,
  q,
  limit,
  fresh,
  fetchImpl = globalThis.fetch,
  now = Date.now(),
  newsConfig = config.news,
} = {}) {
  if (!newsConfig.enabled) {
    throw new NewsError("NEWS_DISABLED", "Serviço de notícias desativado.");
  }
  const params = normalizeParams({ category, q, limit, fresh });
  const feeds = resolveFeeds(newsConfig);

  const results = await mapPool(feeds, POOL_SIZE, (feed) =>
    resolveSource(feed, { now, newsConfig, fetchImpl, fresh: params.fresh })
  );

  const hasData = results.some((r) => r.ok || r.items.length > 0);
  if (!hasData) {
    const codes = results.map((r) => r.error);
    const all = (code) => codes.length > 0 && codes.every((c) => c === code);
    const code = all("NEWS_THROTTLE")
      ? "NEWS_THROTTLE"
      : all("NEWS_TIMEOUT")
        ? "NEWS_TIMEOUT"
        : all("NEWS_INVALID")
          ? "NEWS_INVALID"
          : "NEWS_UPSTREAM";
    throw new NewsError(code, FAILURE_MESSAGES[code]);
  }

  // Dedup em camadas (§6): URL normalizada entre fontes + título+dia;
  // a primeira ocorrência vence (prioridade da fonte).
  const pool = [];
  const seenUrls = new Set();
  const seenTitleDays = new Set();
  for (const result of results) {
    for (const item of result.items) {
      const dupUrl = item.urlKey !== null && seenUrls.has(item.urlKey);
      const dupTitle = seenTitleDays.has(item.titleDay);
      if (dupUrl || dupTitle) continue;
      if (item.urlKey !== null) seenUrls.add(item.urlKey);
      seenTitleDays.add(item.titleDay);
      pool.push(item);
    }
  }

  // Ordenação por data desc; sem data → no fim (§5.8). Sort estável preserva
  // a prioridade da fonte em empates.
  pool.sort((a, b) => {
    if (a.dateMs === null && b.dateMs === null) return 0;
    if (a.dateMs === null) return 1;
    if (b.dateMs === null) return -1;
    return b.dateMs - a.dateMs;
  });

  const capped = pool.slice(0, newsConfig.maxItems); // teto total por resposta
  const matcher = buildQueryMatcher(params.q);
  const matched = capped.filter(
    (item) =>
      (params.category === "all" || item.category.includes(params.category)) &&
      (matcher === null || matcher(item))
  );

  const items = matched.slice(0, params.limit).map((item) => ({
    id: item.id,
    title: item.title,
    summary: item.summary,
    source: item.source,
    sourceId: item.sourceId,
    category: item.category,
    url: item.url,
    publishedAt: item.publishedAt,
    ageHours: item.ageHours,
  }));

  const sources = results.map((result) => {
    const entry = { id: result.feed.id, name: result.feed.name, ok: result.ok };
    if (result.error) entry.error = result.error;
    entry.itemCount = result.items.length;
    if (result.items.length > 0) {
      entry.ageMs = Math.max(0, now - result.fetchedAt);
    }
    return entry;
  });

  return {
    source: "rss",
    fetchedAt: fortalezaIso(now),
    timezone: TIMEZONE,
    stale: results.some((r) => r.stale),
    disclaimer: DISCLAIMER,
    items,
    sources,
    counts: { total: capped.length, filtered: matched.length },
  };
}
