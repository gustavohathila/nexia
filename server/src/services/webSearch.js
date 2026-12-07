import { config } from "../config.js";
import { readLimitedBody } from "./news.js";

/**
 * Pesquisa web (servidor) para o JARVIS.
 * - Busca: DuckDuckGo HTML (sem chave). 
 * - Leitura de página: fetch direto + extração simples de texto.
 * Sem dependências externas. Nunca lança dado inventado: falhas viram
 * resultado vazio/erro tipado no bloco.
 */

const SEARCH_URL = "https://html.duckduckgo.com/html/";
const UA = "JARVIS-Web/1.0 (+local; assistente pessoal)";

function decodeEntities(text) {
  return String(text ?? "")
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, k) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }[k]))
    .replace(/&#(\d+);/g, (_, n) => { const c = Number(n); return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : _; })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => { const c = parseInt(h, 16); return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : _; });
}

function clean(text) {
  return decodeEntities(String(text ?? "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

function unwrapDdgo(href) {
  try {
    const u = new URL(href, "https://duckduckgo.com");
    const uddg = u.searchParams.get("uddg");
    if (uddg) return decodeURIComponent(uddg);
    if (u.protocol === "http:" || u.protocol === "https:") return u.toString();
  } catch { /* ignore */ }
  return null;
}

function parseResults(html, limit = 5) {
  const out = [];
  const seen = new Set();
  // DuckDuckGo HTML: <a class="result__a" href="...">title</a> ... <a class="result__snippet">..</a> or <div class="result__snippet">
  const re = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<)/gi;
  let m;
  while ((m = re.exec(String(html))) && out.length < limit) {
    const url = unwrapDdgo(m[1]);
    if (!url) continue;
    const key = url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const title = clean(m[2]).slice(0, 200);
    const snippet = clean(m[3] || "").slice(0, 280);
    if (!title) continue;
    let host = "";
    try { host = new URL(url).hostname.replace(/^www\./, ""); } catch {}
    out.push({ title, url, snippet, host });
  }
  return out;
}

async function fetchText(url, { timeoutMs = 8000, maxBytes = 200000, headers = {} } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: { "User-Agent": UA, "Accept": "text/html,application/xhtml+xml,*/*;q=0.8", ...headers },
    });
    if (!res.ok) return { ok: false, status: res.status, text: "" };
    const text = await readLimitedBody(res, maxBytes);
    return { ok: true, status: res.status, text: String(text || "") };
  } catch (err) {
    return { ok: false, status: 0, text: "", error: err?.name === "AbortError" ? "TIMEOUT" : "FETCH" };
  } finally {
    clearTimeout(timer);
  }
}

export async function searchWeb(query, { limit = 5, timeoutMs = 8000 } = {}) {
  const q = String(query || "").trim();
  if (!q) return { ok: false, query: q, results: [], error: "EMPTY_QUERY" };
  const body = new URLSearchParams({ q, kl: "br-pt" }).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(SEARCH_URL, {
      method: "POST",
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
    });
    if (!res.ok) return { ok: false, query: q, results: [], error: `HTTP_${res.status}` };
    const html = await readLimitedBody(res, 1500000);
    const results = parseResults(String(html || ""), limit);
    return { ok: true, query: q, results, error: null };
  } catch (err) {
    return { ok: false, query: q, results: [], error: err?.name === "AbortError" ? "TIMEOUT" : "FETCH" };
  } finally {
    clearTimeout(timer);
  }
}

function extractPageText(html) {
  let s = String(html || "");
  // remove scripts/styles/nav-ish noise
  s = s.replace(/<script[\s\S]*?<\/script>/gi, " ");
  s = s.replace(/<style[\s\S]*?<\/style>/gi, " ");
  s = s.replace(/<noscript[\s\S]*?<\/noscript>/gi, " ");
  // prefer main/article
  const main = s.match(/<(article|main)[^>]*>([\s\S]*?)<\/\1>/i);
  const body = main ? main[2] : (s.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] || s);
  // keep some structure: turn headings/paragraphs/lis into newlines
  let t = body
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h1|h2|h3|h4|h5|h6|tr|section)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, " ");
  t = decodeEntities(t);
  t = t.replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t]{2,}/g, " ").trim();
  // cap
  if (t.length > 6000) t = t.slice(0, 6000) + "\n[...]";
  return t;
}

function extractTitle(html) {
  const m = String(html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? clean(m[1]).slice(0, 200) : null;
}

export async function fetchPage(url, { timeoutMs = 8000, maxBytes = 800000 } = {}) {
  const safe = String(url || "").trim();
  let parsed;
  try { parsed = new URL(safe); } catch { return { ok: false, url: safe, error: "BAD_URL" }; }
  if (!/^https?:$/.test(parsed.protocol)) return { ok: false, url: safe, error: "BAD_URL" };
  const res = await fetchText(parsed.toString(), { timeoutMs, maxBytes });
  if (!res.ok) return { ok: false, url: parsed.toString(), error: res.error || `HTTP_${res.status}` };
  const title = extractTitle(res.text);
  const text = extractPageText(res.text);
  return { ok: true, url: parsed.toString(), title, text: text.slice(0, 6000) };
}
