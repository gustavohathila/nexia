import { promises as dnsPromises } from "node:dns";
import { config } from "../config.js";
import {
  cleanText,
  decodeEntities,
  collapseWs,
  normalizeUrl,
  readLimitedBody,
  findFeedItemByUrl,
} from "./news.js";
import { fortalezaIso } from "./weather.js";

/**
 * Leitura de matérias (expansão da Fase 4.2) — GET /api/news/article.
 *
 * Objetivo: quando o usuário clica no título de uma notícia no J.A.R.V.I.S.,
 * a página de leitura é montada DENTRO do assistente, sem sair para outro site.
 *
 * Estratégia de obtenção (2 tiers + fallback), sempre com atribuição:
 * - Tier 1 — corpo completo que o editor já sindicalizou no feed
 *   (content:encoded / Atom content) servido do cache da Fase 4.2.
 *   Nenhuma requisição extra: o próprio feed autorizou a redistribuição.
 * - Tier 2 — extração da página PÚBLICA original (HTML estático, sem
 *   JavaScript, sem paywall/autenticação, sem contorno de proteção).
 * - Fallback — se a página não puder ser obtida e o feed tiver o item,
 *   devolve metadados + trecho permitido do feed com contentStatus "none".
 *
 * Segurança (anti-SSRF):
 * - Somente http(s), porta padrão (80/443), sem credenciais na URL.
 * - Hosts internos bloqueados (localhost, *.local, *.internal, …).
 * - IPs literais e resolvidos por DNS verificados contra intervalos
 *   privados/loopback/link-local/metadata/multicast (fail-closed).
 * - Cada hop de redirecionamento é revalidado por completo (máx. 3).
 * - Timeout global, teto de bytes lidos e cache por URL (single-flight).
 *
 * Direitos autorais:
 * - Nada é reescrito, resumido ou inventado: os blocos são o texto público
 *   da publicação, com título, fonte, data e link originais preservados.
 * - Paywall/restrição não é contornado: sem conteúdo → aviso + link
 *   "Ler matéria completa no site original" no frontend.
 * - HTML externo NUNCA é reemitido: a extração converte em blocos
 *   estruturados (texto/URLs validados), renderizados pelo React sem
 *   dangerouslySetInnerHTML.
 */

export class ArticleError extends Error {
  constructor(code, message, status = 503) {
    super(message);
    this.code = code;
    this.status = status;
    this.provider = "article";
  }
}

export const ARTICLE_DISCLAIMER =
  "Matéria exibida localmente no J.A.R.V.I.S. a partir do conteúdo público da fonte, com atribuição e link originais. Sem paywall, autenticação ou JavaScript externo. Havendo restrição, mostramos apenas título, descrição e trecho permitidos.";

/** Texto mínimo para considerar que o corpo da matéria foi extraído. */
export const FULL_TEXT_MIN = 400;
/** Tetos de extração (nunca lançam: truncam e sinalizam `truncated`). */
export const MAX_BLOCKS = 300;
export const MAX_CHARS = 120000;
export const MAX_IMAGES = 15;

/** Controle de rajada: requisições novas (cache miss) por janela de 60 s. */
const RATE_WINDOW_MS = 60000;
const RATE_MAX = 12;
/** Teto do cache de artigos em memória (evolução FIFO). */
const ARTICLE_CACHE_MAX = 50;

const USER_AGENT = "JARVIS-News/1.0 (+local; leitor de matérias do assistente J.A.R.V.I.S.)";
const ACCEPT_HTML = "text/html, application/xhtml+xml;q=0.9, */*;q=0.5";

const BLOCKED_MESSAGE = "Destino não permitido: somente páginas públicas da web podem ser lidas.";
const BAD_URL_MESSAGE = "URL da matéria inválida. Use um endereço http:// ou https://.";

// ---------------------------------------------------------------------------
// Validação de URL e proteção SSRF
// ---------------------------------------------------------------------------

const BLOCKED_HOSTS = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "0.0.0.0",
]);

const BLOCKED_HOST_SUFFIXES = Object.freeze([
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".intranet",
  ".lan",
  ".corp",
  ".home.arpa",
]);

function isIpv4Literal(text) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(text);
}

/** IPv4 não-público: loopback, privados, link-local, CGNAT, doc, multicast… */
function ipv4IsPrivate(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true; // malformado → fail-closed
  }
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local (inclui metadados de nuvem)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (doc)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 198 && b === 18) return true; // 198.18.0.0/15 (benchmark)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (doc)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (doc)
  if (a >= 224) return true; // multicast (224/4) + reservado (240/4)
  return false;
}

/** IPv6 não-público: loopback, ULA, link-local, multicast e derivados. */
function ipv6IsPrivate(ip) {
  const addr = ip.toLowerCase();
  if (addr === "::" || addr === "::1" || addr === "::0") return true;

  // IPv4 embutido (mapped/NAT64/6to4) → inspeciona o IPv4 de dentro.
  const dotted = /^(?::ffff:|64:ff9b::)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(addr);
  if (dotted) return ipv4IsPrivate(dotted[1]);
  const hexMapped = /^(?::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(addr);
  if (hexMapped) {
    const hi = Number.parseInt(hexMapped[1], 16);
    const lo = Number.parseInt(hexMapped[2], 16);
    return ipv4IsPrivate(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  const sixtofour = /^2002:([0-9a-f]{1,2})([0-9a-f]{1,2}):([0-9a-f]{1,2})([0-9a-f]{1,2}):/i.exec(addr);
  if (sixtofour) {
    return ipv4IsPrivate(
      `${Number.parseInt(sixtofour[1], 16)}.${Number.parseInt(sixtofour[2], 16)}.` +
        `${Number.parseInt(sixtofour[3], 16)}.${Number.parseInt(sixtofour[4], 16)}`
    );
  }

  const first = addr.split(":").find((seg) => seg !== "") ?? "";
  const val = Number.parseInt(first, 16);
  if (!Number.isFinite(val)) return true; // não interpretável → fail-closed
  if (val === 0) return true; // ::/64 e formas expandidas de "::"
  if ((val & 0xfe00) === 0xfc00) return true; // fc00::/7 (ULA)
  if ((val & 0xffc0) === 0xfe80) return true; // fe80::/10 (link-local)
  if ((val & 0xff00) === 0xff00) return true; // ff00::/8 (multicast)
  return false;
}

/**
 * true quando o endereço NÃO é público (fail-closed para o que não
 * reconhecer). Aceita IPv4/IPv6 literal (com colchetes ou zona opcional).
 */
export function isPrivateAddress(address) {
  const raw = String(address ?? "").trim().toLowerCase();
  if (!raw) return true;
  const bare = raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
  const withoutZone = bare.split("%")[0];
  if (!withoutZone) return true;
  if (withoutZone.includes(":")) return ipv6IsPrivate(withoutZone);
  if (isIpv4Literal(withoutZone)) return ipv4IsPrivate(withoutZone);
  // Formas numéricas (raro pós-normalização WHATWG): converte para IPv4.
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(withoutZone)) {
    const num = Number(withoutZone);
    if (Number.isFinite(num) && num >= 0 && num <= 0xffffffff) {
      return ipv4IsPrivate(
        `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`
      );
    }
    return true;
  }
  return true;
}

/** Forma da URL: protocolo http(s), porta padrão e sem credenciais. */
export function assertUrlShape(parsed) {
  if (parsed.username || parsed.password) {
    throw new ArticleError("ARTICLE_BLOCKED", BLOCKED_MESSAGE, 403);
  }
  const defaultPort = parsed.protocol === "https:" ? "443" : "80";
  if (parsed.port && parsed.port !== defaultPort) {
    throw new ArticleError("ARTICLE_BLOCKED", BLOCKED_MESSAGE, 403);
  }
  return parsed;
}

/**
 * Valida e normaliza a URL da matéria. Somente http(s) público é aceito.
 * - 400 ARTICLE_BAD_URL: sintaxe/protocolo inválidos.
 * - 403 ARTICLE_BLOCKED: credenciais, porta não padrão, host interno.
 */
export function parseArticleUrl(raw) {
  const text = String(raw ?? "").trim();
  if (!text || text.length > 4096) {
    throw new ArticleError("ARTICLE_BAD_URL", BAD_URL_MESSAGE, 400);
  }
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new ArticleError("ARTICLE_BAD_URL", BAD_URL_MESSAGE, 400);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ArticleError("ARTICLE_BAD_URL", BAD_URL_MESSAGE, 400);
  }
  return assertUrlShape(parsed);
}

/**
 * Verifica se o hostname é um destino público. Falha => ArticleError(403).
 * `lookupImpl` é injetável (testes offline); padrão = dns.lookup(all).
 */
export async function assertPublicHost(hostname, { lookupImpl = dnsPromises.lookup } = {}) {
  const host = String(hostname ?? "").trim().toLowerCase().replace(/\.$/, "");
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  const blocked = (message = BLOCKED_MESSAGE) =>
    new ArticleError("ARTICLE_BLOCKED", message, 403);

  if (!bare) throw blocked();
  if (BLOCKED_HOSTS.has(bare)) throw blocked();
  for (const suffix of BLOCKED_HOST_SUFFIXES) {
    if (bare.endsWith(suffix)) throw blocked();
  }

  // Literal (IPv4/IPv6) → avalia direto, sem tocar no DNS.
  if (bare.includes(":") || isIpv4Literal(bare) || /^(?:0x[0-9a-f]+|\d+)$/i.test(bare)) {
    if (isPrivateAddress(bare)) throw blocked();
    return;
  }

  let records;
  try {
    records = await lookupImpl(bare, { all: true, verbatim: true });
  } catch {
    // Fail-closed: sem verificação de destino não há requisição.
    throw blocked("Não foi possível verificar o destino da matéria.");
  }
  const list = Array.isArray(records) ? records : records ? [records] : [];
  if (list.length === 0) throw blocked("Não foi possível verificar o destino da matéria.");
  for (const record of list) {
    if (isPrivateAddress(record?.address)) throw blocked();
  }
}

// ---------------------------------------------------------------------------
// Limpeza de HTML (nunca reemitimos HTML externo cru)
// ---------------------------------------------------------------------------

/** Tags com conteúdo removidas por inteiro (perigosas ou de navegação). */
const DROP_BLOCK_TAGS = [
  "script",
  "style",
  "noscript",
  "template",
  "iframe",
  "object",
  "embed",
  "svg",
  "canvas",
  "math",
  "form",
  "dialog",
  "button",
  "nav",
  "aside",
  "footer",
  "header",
  "head",
];
/** Tags vazias removidas (nunca têm conteúdo fechado). */
const DROP_VOID_TAGS = ["link", "meta", "input", "source", "track", "param", "base", "hr"];

/**
 * Remove scripts, estilos, iframes, formulários, eventos e navegação.
 * A extração posterior só lê texto e atributos allowlist (src/alt/width/
 * height) — nenhuma tag/atributo da página chega ao payload.
 */
export function stripDangerous(html) {
  let out = String(html ?? "");
  for (const tag of DROP_BLOCK_TAGS) {
    out = out.replace(
      new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?(?:<\\/${tag}>|$)`, "gi"),
      " "
    );
  }
  for (const tag of DROP_VOID_TAGS) {
    out = out.replace(new RegExp(`<${tag}\\b[^>]*?/?>`, "gi"), " ");
  }
  return out.replace(/<!--[\s\S]*?-->/g, " ");
}

/** Atributo de tag com aspas simples/duplas (ou null). */
function attr(attrs, name) {
  const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(attrs ?? "");
  if (!match) return null;
  return match[2] ?? match[3] ?? null;
}

/**
 * Resolve URL relativa contra a base e aceita somente http(s).
 * Qualquer outro esquema (javascript:, data:, blob:…) → null.
 */
export function resolveUrl(raw, baseUrl) {
  const text = decodeEntities(String(raw ?? "")).trim();
  if (!text) return null;
  let resolved;
  try {
    resolved = baseUrl ? new URL(text, baseUrl) : new URL(text);
  } catch {
    return null;
  }
  if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
  resolved.hash = "";
  return resolved.toString();
}

// ---------------------------------------------------------------------------
// Metadados (Open Graph / Twitter / <title>)
// ---------------------------------------------------------------------------

const META_KEYS = {
  title: ["og:title", "twitter:title"],
  description: ["og:description", "twitter:description", "description"],
  image: ["og:image", "og:image:url", "twitter:image"],
  publishedAt: ["article:published_time", "date", "parsely-pub-date"],
  author: ["author", "article:author", "byl"],
  siteName: ["og:site_name", "application-name"],
};

function isParseableDate(text) {
  return typeof text === "string" && Number.isFinite(Date.parse(text));
}

/**
 * Metadados da página a partir das tags <meta> e <title>.
 * Datas só são devolvidas quando parseáveis (nunca data inventada);
 * autor que for URL é descartado (não é nome de pessoa).
 */
export function extractMeta(html) {
  const raw = String(html ?? "");
  const metas = {};
  for (const match of raw.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    const key = (attr(tag, "property") ?? attr(tag, "name") ?? attr(tag, "itemprop"))?.toLowerCase();
    const content = attr(tag, "content");
    if (key && content && !(key in metas)) metas[key] = content;
  }
  const pick = (keys) => {
    for (const key of keys) {
      const value = metas[key];
      if (typeof value === "string" && value.trim()) return value;
    }
    return null;
  };

  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw);

  const authorRaw = pick(META_KEYS.author);
  const author = authorRaw && !/^https?:\/\//i.test(authorRaw.trim()) ? cleanText(authorRaw) : null;

  const publishedRaw = pick(META_KEYS.publishedAt);

  return {
    title: cleanText(pick(META_KEYS.title) ?? (titleMatch ? titleMatch[1] : "")) || null,
    description: cleanText(pick(META_KEYS.description)) || null,
    imageUrl: pick(META_KEYS.image),
    publishedAt: isParseableDate(publishedRaw) ? new Date(Date.parse(publishedRaw)).toISOString() : null,
    author: author || null,
    siteName: cleanText(pick(META_KEYS.siteName)) || null,
  };
}

// ---------------------------------------------------------------------------
// JSON-LD (schema.org NewsArticle)
// ---------------------------------------------------------------------------

const LD_TYPES = /article|blogposting|reportage|newsmediaobject/i;

function ldTypeIsArticle(type) {
  const list = Array.isArray(type) ? type : [type];
  return list.some((value) => typeof value === "string" && LD_TYPES.test(value));
}

function flattenLd(data) {
  const nodes = [];
  const visit = (value) => {
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry);
    } else if (value && typeof value === "object") {
      nodes.push(value);
      if (value["@graph"]) visit(value["@graph"]);
    }
  };
  visit(data);
  return nodes;
}

function ldText(value) {
  if (typeof value === "string" && value.trim()) return value;
  if (value && typeof value === "object") {
    if (typeof value.name === "string" && value.name.trim()) return value.name;
    if (typeof value.url === "string" && value.url.trim()) return value.url;
    if (typeof value.headline === "string" && value.headline.trim()) return value.headline;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const text = ldText(entry);
      if (text) return text;
    }
  }
  return null;
}

/**
 * Metadados + corpo em texto simples do primeiro NewsArticle do JSON-LD.
 * JSON inválido é ignorado (nunca lança). `body` é texto puro já limpo.
 */
export function extractJsonLd(html) {
  const out = { title: null, description: null, author: null, publishedAt: null, imageUrl: null, body: null };
  const raw = String(html ?? "");
  for (const match of raw.matchAll(
    /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  )) {
    let data;
    try {
      data = JSON.parse(match[1].trim());
    } catch {
      continue;
    }
    const node = flattenLd(data).find((entry) => ldTypeIsArticle(entry["@type"]));
    if (!node) continue;

    const image = ldText(node.image);
    const author = ldText(node.author);
    const published = typeof node.datePublished === "string" ? node.datePublished : null;
    const body = typeof node.articleBody === "string" ? node.articleBody : null;

    out.title = cleanText(ldText(node.headline)) || out.title;
    out.description = cleanText(ldText(node.description)) || out.description;
    out.author = author && !/^https?:\/\//i.test(author.trim()) ? cleanText(author) : out.author;
    out.publishedAt = isParseableDate(published)
      ? new Date(Date.parse(published)).toISOString()
      : out.publishedAt;
    out.imageUrl = image ?? out.imageUrl;
    out.body = body && body.trim() ? collapseWs(body).slice(0, MAX_CHARS) : out.body;
    if (out.title || out.body) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Extração do corpo em blocos estruturados
// ---------------------------------------------------------------------------

/** Escolhe a região de conteúdo: maior <article>, senão <main>, senão <body>. */
export function selectContentRegion(html) {
  const raw = String(html ?? "");
  const articles = [...raw.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].map((m) => m[1]);
  if (articles.length > 0) {
    return articles.reduce((best, current) => (current.length > best.length ? current : best));
  }
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(raw);
  if (main?.[1]) return main[1];
  const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(raw);
  if (body?.[1]) return body[1];
  return raw;
}

const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const BLOCK_OPENS = new Set(["div", "section", "article", "main", "table", "tr", "td", "th", "ul", "ol", "dl", "details", "pre", "address"]);
const BLOCK_CLOSES = new Set(["div", "section", "article", "main", "table", "tr", "td", "th", "dl", "details", "pre", "address"]);

function clampHeadingLevel(level) {
  if (!Number.isFinite(level)) return 2;
  return Math.min(4, Math.max(2, level));
}

/**
 * Converte HTML (já limpo) em blocos estruturados seguros:
 * {type:"p"|"heading"|"quote"|"list"|"image", ...} — texto puro, URLs http(s).
 * Regras: parágrafos ≥25 chars com baixa densidade de links (descarta menus),
 * tabelas de "leia também" caem pelo filtro de links, imagens rastreadoras
 * (≤2 px) e esquemas não-http(s) são descartados, tetos truncam sem erro.
 */
export function htmlToBlocks(html, { baseUrl = null, maxBlocks = MAX_BLOCKS, maxChars = MAX_CHARS } = {}) {
  const cleaned = stripDangerous(html);
  const region = selectContentRegion(cleaned);

  const blocks = [];
  const listStack = [];
  let figureStack = [];
  let figure = null;

  let mode = null; // null | "p" | "heading" | "quote" | "li" | "caption"
  let headingLevel = 2;
  let textBuf = "";
  let linkChars = 0;
  let aDepth = 0;
  let textChars = 0;
  let images = 0;
  let truncated = false;
  let lastText = "";

  const push = (block) => {
    if (blocks.length >= maxBlocks || textChars >= maxChars) {
      truncated = true;
      return false;
    }
    blocks.push(block);
    const size =
      block.type === "list"
        ? block.items.join(" ").length
        : (block.text ?? "").length;
    textChars += size;
    if (block.text !== undefined) lastText = block.text; // imagens/listas não alteram o dedup
    return true;
  };

  const flush = () => {
    const text = collapseWs(textBuf);
    const ratio = text.length > 0 ? Math.min(1, linkChars / text.length) : 0;
    textBuf = "";
    linkChars = 0;
    if (mode === "li") {
      const list = listStack[listStack.length - 1];
      if (list && text.length >= 2 && ratio < 0.6 && text !== lastText) {
        if (!list.pushed && blocks.length < maxBlocks) {
          list.pushed = true;
          push({ type: "list", ordered: list.ordered, items: list.items });
        }
        if (list.pushed) list.items.push(text);
      }
    } else if (mode === "caption") {
      if (figure && text) figure.caption = text;
    } else if (mode === "heading") {
      if (text.length >= 3 && text !== lastText) {
        push({ type: "heading", level: headingLevel, text });
      }
    } else if (mode === "quote") {
      if (text.length >= 20 && ratio < 0.6 && text !== lastText) {
        push({ type: "quote", text });
      }
    } else if (text.length >= (mode === "p" ? 25 : 40) && ratio < 0.6 && text !== lastText) {
      // mode "p" ou texto solto em <div> (sites sem marcação de parágrafo)
      push({ type: "p", text });
    }
    mode = null;
    headingLevel = 2;
  };

  const handleImage = (attrs) => {
    if (images >= MAX_IMAGES) return;
    const candidates = [attr(attrs, "src"), attr(attrs, "data-src"), attr(attrs, "data-lazy-src")];
    let src = null;
    for (const candidate of candidates) {
      src = resolveUrl(candidate, baseUrl);
      if (src) break;
    }
    if (!src) return; // data:, blob:, esquema externo ou sem destino
    const width = Number(attr(attrs, "width"));
    const height = Number(attr(attrs, "height"));
    if ((Number.isFinite(width) && width > 0 && width <= 2) ||
        (Number.isFinite(height) && height > 0 && height <= 2)) {
      return; // pixel de rastreamento
    }
    images += 1;
    const alt = cleanText(attr(attrs, "alt") ?? "").slice(0, 300);
    if (figure) {
      figure.img = { src, alt };
    } else {
      push({ type: "image", src, alt, caption: null });
    }
  };

  const tokenRe = /<[^>]*>|[^<]+/g;
  let match;
  while ((match = tokenRe.exec(region)) !== null) {
    if (blocks.length >= maxBlocks || textChars >= maxChars) {
      truncated = true;
      break;
    }
    const chunk = match[0];
    if (chunk[0] !== "<") {
      textBuf += chunk;
      if (aDepth > 0) linkChars += chunk.length;
      continue;
    }

    const nameMatch = /^<\/?([a-zA-Z][a-zA-Z0-9]*)/.exec(chunk);
    if (!nameMatch) continue;
    const name = nameMatch[1].toLowerCase();
    const closing = chunk[1] === "/";
    const attrs = closing ? "" : chunk.slice(chunk.indexOf(name) + name.length, chunk.lastIndexOf(">"));

    if (!closing) {
      if (HEADING_TAGS.has(name)) {
        flush();
        mode = "heading";
        headingLevel = clampHeadingLevel(Number(name[1]));
        continue;
      }
      switch (name) {
        case "p":
          flush();
          mode = "p";
          continue;
        case "blockquote":
          flush();
          mode = "quote";
          continue;
        case "br":
          textBuf += " ";
          continue;
        case "a":
          aDepth += 1;
          continue;
        case "li":
          flush();
          mode = "li";
          continue;
        case "ul":
        case "ol":
          flush();
          listStack.push({ ordered: name === "ol", items: [], pushed: false });
          continue;
        case "img":
          flush();
          handleImage(attrs);
          continue;
        case "figure":
          flush();
          figureStack.push(figure);
          figure = { img: null, caption: null };
          continue;
        case "figcaption":
          flush();
          mode = "caption";
          continue;
        default:
          if (BLOCK_OPENS.has(name)) flush();
          continue;
      }
    }

    switch (name) {
      case "a":
        aDepth = Math.max(0, aDepth - 1);
        break;
      case "li":
        flush();
        break;
      case "ul":
      case "ol":
        flush();
        listStack.pop();
        break;
      case "figcaption":
        flush();
        break;
      case "figure": {
        flush();
        if (figure?.img) {
          push({ type: "image", src: figure.img.src, alt: figure.img.alt, caption: figure.caption });
        }
        figure = figureStack.pop() ?? null;
        break;
      }
      default:
        if (BLOCK_CLOSES.has(name)) flush();
        break;
    }
  }
  flush();

  return { blocks, truncated, textChars };
}

/** Corpo em texto simples (JSON-LD articleBody) → blocos de parágrafo. */
export function bodyTextToBlocks(body) {
  const paragraphs = String(body ?? "")
    .split(/\r?\n{2,}/)
    .map((part) => collapseWs(part))
    .filter((part) => part.length >= 25);
  const blocks = [];
  let textChars = 0;
  for (const text of paragraphs) {
    if (blocks.length >= MAX_BLOCKS || textChars >= MAX_CHARS) break;
    blocks.push({ type: "p", text });
    textChars += text.length;
  }
  return { blocks, truncated: false, textChars };
}

function countWords(blocks) {
  let words = 0;
  for (const block of blocks) {
    if (block.type === "p" || block.type === "heading" || block.type === "quote") {
      words += block.text.split(/\s+/).filter(Boolean).length;
    } else if (block.type === "list") {
      for (const item of block.items) words += item.split(/\s+/).filter(Boolean).length;
    }
  }
  return words;
}

function contentStatusOf(textChars) {
  if (textChars >= FULL_TEXT_MIN) return "full";
  if (textChars > 0) return "partial";
  return "none";
}

// ---------------------------------------------------------------------------
// Cache + controle de rajada
// ---------------------------------------------------------------------------

const articleCache = new Map(); // urlKey → { payload, fetchedAt }
const articleFlight = new Map(); // urlKey → Promise (single-flight)
let rateWindowStart = 0;
let rateCount = 0;

/** Uso exclusivo de testes: zera cache, voos e janela de rajada. */
export function resetArticleCache() {
  articleCache.clear();
  articleFlight.clear();
  rateWindowStart = 0;
  rateCount = 0;
}

function checkRate(now) {
  if (now - rateWindowStart >= RATE_WINDOW_MS) {
    rateWindowStart = now;
    rateCount = 0;
  }
  if (rateCount >= RATE_MAX) {
    throw new ArticleError(
      "ARTICLE_THROTTLE",
      "Limite de leitura de matérias atingido: aguarde alguns segundos.",
      429
    );
  }
  rateCount += 1;
}

// ---------------------------------------------------------------------------
// Fetch da página (redirects revalidados + timeout + teto de bytes)
// ---------------------------------------------------------------------------

function isRedirectStatus(status) {
  return status >= 300 && status < 400;
}

/**
 * GET da página com redirects manuais: cada hop passa por assertUrlShape
 * + assertPublicHost (anti-SSRF em cadeia). Resposta é lida com teto de bytes.
 */
async function fetchArticlePage(startParsed, { fetchImpl, lookupImpl, articleConfig, signal }) {
  const maxRedirects = articleConfig.articleMaxRedirects ?? 3;
  const maxBytes = articleConfig.articleMaxBytes ?? 1572864;

  let current = startParsed;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    await assertPublicHost(current.hostname, { lookupImpl });

    let response;
    try {
      response = await fetchImpl(current.toString(), {
        method: "GET",
        headers: { Accept: ACCEPT_HTML, "User-Agent": USER_AGENT },
        redirect: "manual",
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error; // deixa o chamador mapear timeout
      throw new ArticleError("ARTICLE_UPSTREAM", "Não foi possível acessar a publicação original.", 503);
    }

    const status = response?.status ?? 0;

    if (isRedirectStatus(status)) {
      const location =
        typeof response?.headers?.get === "function" ? response.headers.get("location") : null;
      if (!location) {
        throw new ArticleError("ARTICLE_UPSTREAM", "A publicação retornou um redirecionamento sem destino.", 503);
      }
      let next;
      try {
        next = new URL(decodeEntities(location), current.toString());
      } catch {
        throw new ArticleError("ARTICLE_UPSTREAM", "A publicação retornou um destino inválido.", 503);
      }
      if (next.protocol !== "http:" && next.protocol !== "https:") {
        throw new ArticleError("ARTICLE_BLOCKED", BLOCKED_MESSAGE, 403);
      }
      assertUrlShape(next);
      current = next;
      continue;
    }

    if (!response || !response.ok) {
      throw new ArticleError(
        "ARTICLE_UPSTREAM",
        `A publicação respondeu com erro ${status || "desconhecido"}.`,
        503
      );
    }

    const html = await readLimitedBody(response, maxBytes);
    return { html, finalUrl: current.toString() };
  }

  throw new ArticleError("ARTICLE_REDIRECT", "A publicação fez redirecionamentos demais.", 503);
}

// ---------------------------------------------------------------------------
// Consulta principal
// ---------------------------------------------------------------------------

function buildArticlePayload({
  href,
  item,
  meta,
  ld,
  built,
  origin,
  contentStatus,
  now,
}) {
  const parsed = new URL(href);
  const title = item?.title ?? ld?.title ?? meta?.title ?? null;
  const description = ld?.description ?? meta?.description ?? item?.summary ?? null;
  const author = item?.author ?? ld?.author ?? meta?.author ?? null;
  const publishedAt = item?.publishedAt ?? ld?.publishedAt ?? meta?.publishedAt ?? null;
  const firstImage = built.blocks.find((block) => block.type === "image")?.src ?? null;
  const imageUrl = resolveUrl(meta?.imageUrl ?? ld?.imageUrl ?? firstImage, href);
  const source = item?.source ?? meta?.siteName ?? null;

  return {
    article: {
      url: href,
      title,
      description,
      author,
      publishedAt,
      imageUrl,
      source,
      sourceId: item?.sourceId ?? null,
      category: Array.isArray(item?.category) ? item.category : null,
      summary: item?.summary ?? null,
      origin,
      contentStatus,
      truncated: Boolean(built.truncated),
      wordCount: countWords(built.blocks),
      blocks: built.blocks,
      disclaimer: ARTICLE_DISCLAIMER,
      fetchedAt: fortalezaIso(now),
      hostname: parsed.hostname,
    },
  };
}

/**
 * Monta a página de leitura de uma matéria.
 *
 * Ordem: cache → Tier 1 (corpo do feed) → Tier 2 (página pública) →
 * fallback de metadados do feed (contentStatus "none"). Erros tipados
 * (400/403/429/503) só quando não há NADA a mostrar.
 *
 * @param {{url: string, fetchImpl?: Function, lookupImpl?: Function,
 *   findFeedItem?: Function, now?: number, newsConfig?: object}} params
 */
export async function getArticle({
  url,
  fetchImpl = globalThis.fetch,
  lookupImpl = dnsPromises.lookup,
  findFeedItem = findFeedItemByUrl,
  now = Date.now(),
  newsConfig = config.news,
} = {}) {
  if (!newsConfig.enabled) {
    throw new ArticleError("ARTICLE_DISABLED", "Serviço de notícias desativado.", 503);
  }

  const parsed = parseArticleUrl(url); // 400/403 antes de qualquer trabalho
  const href = parsed.toString();
  const urlKey = normalizeUrl(href) ?? href;

  const ttlMs = newsConfig.articleCacheTtlMs ?? 900000;
  const cached = articleCache.get(urlKey);
  if (cached && now - cached.fetchedAt < ttlMs) return cached.payload;

  const pending = articleFlight.get(urlKey);
  if (pending) return pending;

  const flight = (async () => {
    checkRate(now);
    const item = findFeedItem(urlKey) ?? null;

    // Tier 1 — corpo completo que o editor já colocou no feed (sem rede).
    if (item?.contentHtml) {
      const built = htmlToBlocks(item.contentHtml, { baseUrl: href });
      if (built.textChars >= FULL_TEXT_MIN) {
        const payload = buildArticlePayload({
          href,
          item,
          meta: null,
          ld: null,
          built,
          origin: "feed",
          contentStatus: contentStatusOf(built.textChars),
          now,
        });
        storeCache(urlKey, payload, now);
        return payload;
      }
    }

    // Tier 2 — página pública original (HTML estático, sem JS externo).
    const controller = new AbortController();
    const timeoutMs = newsConfig.articleTimeoutMs ?? 8000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let page;
    try {
      page = await fetchArticlePage(parsed, { fetchImpl, lookupImpl, articleConfig: newsConfig, signal: controller.signal });
    } catch (error) {
      const timedOut = controller.signal.aborted || error?.name === "AbortError";
      if (item) {
        // Feed tem o item: qualquer falha de fetch vira fallback de
        // metadados abaixo (nenhuma requisição extra é feita aqui).
        page = null;
      } else if (timedOut) {
        throw new ArticleError("ARTICLE_TIMEOUT", "Tempo esgotado ao carregar a matéria.", 503);
      } else if (error instanceof ArticleError) {
        throw error; // inclui ARTICLE_BLOCKED (403) — segurança repassada
      } else {
        throw new ArticleError("ARTICLE_UPSTREAM", "Não foi possível acessar a publicação original.", 503);
      }
    } finally {
      clearTimeout(timer);
    }

    if (page) {
      const meta = extractMeta(page.html);
      const ld = extractJsonLd(page.html);
      let built = htmlToBlocks(page.html, { baseUrl: page.finalUrl });
      if (built.textChars < FULL_TEXT_MIN && ld.body) {
        const fromLd = bodyTextToBlocks(ld.body);
        if (fromLd.textChars > built.textChars) built = fromLd;
      }
      const contentStatus = contentStatusOf(built.textChars);
      if (contentStatus === "none" && !item && !meta.title) {
        throw new ArticleError(
          "ARTICLE_EXTRACT",
          "Não foi possível identificar o conteúdo desta publicação.",
          503
        );
      }
      const payload = buildArticlePayload({
        href,
        item,
        meta,
        ld,
        built,
        origin: "page",
        contentStatus,
        now,
      });
      storeCache(urlKey, payload, now);
      return payload;
    }

    // Fallback — página indisponível, mas o feed tem o item:
    // devolve título/descrição/trecho permitido + link (contentStatus "none").
    const payload = buildArticlePayload({
      href,
      item,
      meta: null,
      ld: null,
      built: { blocks: [], truncated: false, textChars: 0 },
      origin: "feed",
      contentStatus: "none",
      now,
    });
    if (!payload.article.title) {
      throw new ArticleError("ARTICLE_EXTRACT", "Não foi possível identificar o conteúdo desta publicação.", 503);
    }
    storeCache(urlKey, payload, now);
    return payload;
  })();

  articleFlight.set(urlKey, flight);
  try {
    return await flight;
  } finally {
    articleFlight.delete(urlKey);
  }
}

function storeCache(urlKey, payload, now) {
  articleCache.set(urlKey, { payload, fetchedAt: now });
  while (articleCache.size > ARTICLE_CACHE_MAX) {
    const oldest = articleCache.keys().next().value;
    articleCache.delete(oldest);
  }
}
