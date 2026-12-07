import { normalizeText } from "./weatherIntent.js";

/**
 * Detector determinístico de intenção de pesquisa web.
 *
 * Ativa quando o usuário pede explicitamente para pesquisar/buscar/procurar
 * na web/internet, quando pede fontes/links, ou quando inclui URL(s).
 * Sem LLM, sem rede, sem estado.
 */

const SEARCH_RE = /\b(?:pesquise|pesquisar|pesquisa|busque|buscar|procure|procurar|ache|achar|encontre|encontrar|google|googla|googlar|navegue|navegar|acesse|acessar|abra|abrir)\b/;
const WEB_RE = /\b(?:na web|na internet|no google|online|pela web|pela internet|\bweb\b|\bsite\b|\bpagina\b|p[aá]gina)\b/;
const SOURCES_RE = /\b(?:fontes?|links?|referencias?|refer[eê]ncias?|site|sites)\b/;
const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;

function cleanUrl(raw) {
  return String(raw || "").trim().replace(/[),.;!?]+$/g, "");
}

export function extractUrls(text) {
  const matches = String(text || "").match(URL_RE) || [];
  const out = [];
  const seen = new Set();
  for (const m of matches) {
    const u = cleanUrl(m);
    if (!u) continue;
    const key = u.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(u);
    if (out.length >= 3) break;
  }
  return out;
}

function stripUrls(text) {
  return String(text || "").replace(URL_RE, " ").replace(/\s+/g, " ").trim();
}

function extractQuery(text) {
  let q = stripUrls(String(text || "")).trim();
  q = q
    .replace(/^(?:por favor\s+)?(?:(?:voce|você|vc)\s+pode\s+)?(?:me\s+)?(?:pesquise|pesquisar|pesquisa|busque|buscar|procure|procurar|ache|achar|encontre|encontrar|google|googla|googlar|navegue|navegar|acesse|acessar|abra|abrir)\s*(?:pra mim|para mim)?\s*(?:na web|na internet|no google|online|pela web|pela internet)?\s*(?:sobre|por|a respeito de|acerca de|o que e|o que é|quem e|quem é)?\s*/i, "")
    .replace(/^(?:me\s+)?(?:traga|mostre|veja|liste)\s+(?:as\s+)?(?:fontes?|links?|referencias?|referências?|informacoes|informações|resultados?)\s*(?:sobre|de|da|do|para)?\s*/i, "")
    .trim();
  if (q.length < 2) q = stripUrls(String(text || "")).trim();
  q = q.replace(/[?!.]+$/g, "").trim();
  return q.length >= 2 ? q.slice(0, 300) : null;
}

export function detectWebIntent(text) {
  const raw = String(text || "").trim();
  const t = normalizeText(raw);
  if (!t) return null;

  const urls = extractUrls(raw);
  const hasUrl = urls.length > 0;
  const hasSearch = SEARCH_RE.test(t);
  const hasWeb = WEB_RE.test(t);
  const hasSources = SOURCES_RE.test(t);

  const explicit = hasSearch || (hasWeb && hasSources) || (hasSources && /\b(?:sobre|de|do|da|pra|para|disso|dessa|desse)\b/.test(t));
  if (!explicit && !hasUrl) return null;

  const query = extractQuery(raw);
  if (explicit && !query && !hasUrl) return null;

  return { query, urls, explicit: explicit || hasUrl };
}
