/**
 * Parser tolerante de feeds RSS 2.0 e Atom — Fase 4.2, Etapa A.
 *
 * Estratégia: extração dirigida por tags sobre o bloco de cada `item`/`entry`
 * (não exige XML bem-formado). O backend não tem dependências e esta escolha
 * mantém essa característica (docs/PLANEJAMENTO-FASE4.2-NOTICIAS.md §3.3).
 *
 * Cobertura deliberada (subconjunto dos feeds selecionados):
 * - RSS 2.0: title, link, guid, pubDate, description (+ content:encoded).
 * - Atom:   title, link[href], id, published/updated, summary/content.
 * - CDATA é desembrulhado; entidades são preservadas para a camada de
 *   limpeza (services/news.js), que decodifica e remove tags.
 *
 * Limitações conhecidas: não valida namespaces, não resolve XML externo e
 * para no limite de `maxItems` (teto de segurança contra feeds gigantes).
 * Um feed que não tem raiz RSS/Atom retorna { format: null } — o chamador
 * decide como tratar (nunca lança por conteúdo malformado).
 * Entidades HTML são PRESERVADAS para a camada de limpeza (services/news.js),
 * que decodifica, remove tags e colapsa espaços.
 */

const DEFAULT_MAX_ITEMS = 50;

/** Desembrulha CDATA preservando o conteúdo literal. */
function unwrapCdata(text) {
  return String(text ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

/**
 * Primeira ocorrência de `<tag>`…`</tag>` dentro de `block`.
 * Conteúdo inclui marcação aninhada literal (a limpeza é da camada superior).
 */
function firstTag(block, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
  const match = re.exec(block);
  return match ? unwrapCdata(match[1]).trim() : null;
}

/**
 * Link do item: RSS usa `<link>url</link>`; Atom usa `<link href="..."/>`.
 * Aceita as duas formas (e `rel="alternate"` quando presente).
 */
function firstLink(block) {
  const text = firstTag(block, "link");
  if (text && /^https?:\/\//i.test(text)) return text;

  const links = [...block.matchAll(/<link\b([^>]*?)\/?>/gi)];
  let fallback = null;
  for (const match of links) {
    const attrs = match[1] ?? "";
    const href = /\bhref\s*=\s*"([^"]*)"/i.exec(attrs)?.[1]
      ?? /\bhref\s*=\s*'([^']*)'/i.exec(attrs)?.[1];
    if (!href) continue;
    const rel = /\brel\s*=\s*"([^"]*)"/i.exec(attrs)?.[1]?.toLowerCase();
    if (!rel || rel === "alternate") return unwrapCdata(href).trim();
    fallback ??= unwrapCdata(href).trim();
  }
  return fallback;
}

/**
 * Extrai os itens de um feed RSS 2.0 ou Atom.
 *
 * @param {string} xml conteúdo do feed (já limitado em bytes pelo chamador)
 * @param {{maxItems?: number}} [options]
 * @returns {{format: "rss"|"atom"|null, items: Array<{title: string|null,
 *   link: string|null, guid: string|null, date: string|null,
 *   description: string|null, content: string|null, author: string|null}>}}
 *   Nunca lança erro por conteúdo malformado.
 */
export function parseFeed(xml, { maxItems = DEFAULT_MAX_ITEMS } = {}) {
  const raw = String(xml ?? "");
  if (!raw.trim()) return { format: null, items: [] };

  const isRss = /<rss[\s>]/i.test(raw);
  const isAtom = !isRss && /<feed[\s>]/i.test(raw);
  if (!isRss && !isAtom) return { format: null, items: [] }; // HTML de erro, feed quebrado…

  const cap = Number.isInteger(maxItems) && maxItems > 0 ? maxItems : DEFAULT_MAX_ITEMS;
  const itemRe = isRss
    ? /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi
    : /<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi;

  const items = [];
  let match;
  while ((match = itemRe.exec(raw)) !== null && items.length < cap) {
    const block = match[1];
    const title = firstTag(block, "title");
    const link = firstLink(block);
    const guid = isRss
      ? (firstTag(block, "guid") ?? firstTag(block, "id"))
      : (firstTag(block, "id") ?? firstTag(block, "guid"));
    const date = isRss
      ? (firstTag(block, "pubDate") ?? firstTag(block, "date") ?? firstTag(block, "published") ?? firstTag(block, "updated"))
      : (firstTag(block, "published") ?? firstTag(block, "updated") ?? firstTag(block, "pubDate") ?? firstTag(block, "date"));
    const description =
      (isRss
        ? (firstTag(block, "description")
            ?? firstTag(block, "content:encoded")
            ?? firstTag(block, "summary")
            ?? firstTag(block, "content"))
        : (firstTag(block, "summary")
            ?? firstTag(block, "content")
            ?? firstTag(block, "description")
            ?? firstTag(block, "content:encoded"))) ?? null;
    // Corpo completo sindicalizado pelo editor (content:encoded / content).
    // Campo ADDITIVO: `description` mantém a prioridade histórica intacta.
    // É a fonte do Tier 1 do leitor de matérias (services/article.js).
    const content =
      (isRss
        ? (firstTag(block, "content:encoded") ?? firstTag(block, "content"))
        : (firstTag(block, "content") ?? firstTag(block, "content:encoded"))) ?? null;
    // Autoria: dc:creator (RSS) ou <author><name> (Atom). Texto cru; a
    // limpeza de tags/entidades é da camada superior (services/news.js).
    const author =
      (isRss
        ? (firstTag(block, "dc:creator") ?? firstTag(block, "author"))
        : (() => {
            const authorBlock = firstTag(block, "author");
            if (!authorBlock) return null;
            return firstTag(authorBlock, "name") ?? authorBlock;
          })()) ?? null;
    items.push({ title, link, guid, date, description, content, author });
  }

  return { format: isRss ? "rss" : "atom", items };
}
