import test from "node:test";
import assert from "node:assert/strict";
import { parseFeed } from "../src/services/rssParser.js";

/**
 * Testes do parser RSS/Atom — Fase 4.2, Etapa A (§12.1).
 * 100% offline com fixtures no formato real dos feeds selecionados
 * (TechCrunch/BleepingComputer em RSS 2.0; The Verge em Atom).
 */

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** RSS 2.0 no formato real do TechCrunch: CDATA, guid, content:encoded. */
const TC_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
<title>TechCrunch</title>
<link>https://techcrunch.com/</link>
<description>Startup and Technology News</description>
<item>
<title><![CDATA[OpenAI valued at $1.25 trillion &amp; more]]></title>
<link>https://techcrunch.com/2026/11/06/openai-valued-at-1-25-trillion/</link>
<guid isPermaLink="false">https://techcrunch.com/?p=123456</guid>
<pubDate>Thu, 06 Nov 2026 18:46:00 +0000</pubDate>
<description><![CDATA[<p>The startup's valuation <b>soared</b> in the latest round.</p>]]></description>
<content:encoded><![CDATA[<p>Full story with an <a href="https://example.com">inline link</a>.</p>]]></content:encoded>
<dc:creator><![CDATA[Author Name]]></dc:creator>
</item>
<item>
<title>Plain title with &amp;amp; double entity &#8211; and ção</title>
<link>https://techcrunch.com/2026/11/05/plain-title/</link>
<guid isPermaLink="false">https://techcrunch.com/?p=123455</guid>
<pubDate>Wed, 05 Nov 2026 10:00:00 +0000</pubDate>
<description>A plain description with &lt;em&gt;encoded&lt;/em&gt; markup.</description>
</item>
<item>
<title>Third item with content only</title>
<link>https://techcrunch.com/2026/11/04/third/</link>
<guid isPermaLink="false">https://techcrunch.com/?p=123454</guid>
<pubDate>Tue, 04 Nov 2026 08:30:00 +0000</pubDate>
<content:encoded><![CDATA[<p>Only content:encoded body.</p>]]></content:encoded>
</item>
</channel>
</rss>`;

/** Atom no formato real do The Verge: link href + rel, published vs updated. */
const VERGE_ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<title type="text">The Verge</title>
<link href="https://www.theverge.com/"/>
<updated>2026-11-06T23:10:00Z</updated>
<entry>
<title>Verge headline about gadgets</title>
<link rel="replies" href="https://www.theverge.com/2026/11/6/1#comments"/>
<link rel="alternate" type="text/html" href="https://www.theverge.com/2026/11/6/1"/>
<id>https://www.theverge.com/2026/11/6/1</id>
<published>2026-11-06T23:09:45Z</published>
<updated>2026-11-06T23:10:00Z</updated>
<summary type="html">&lt;p&gt;A short &lt;em&gt;summary&lt;/em&gt; of the story.&lt;/p&gt;</summary>
</entry>
<entry>
<title>Second entry without published</title>
<link href="https://www.theverge.com/2026/11/5/2"/>
<id>https://www.theverge.com/2026/11/5/2</id>
<updated>2026-11-05T10:00:00Z</updated>
<summary>Plain summary.</summary>
</entry>
</feed>`;

/** RSS com o 2º item sem fechar (tag malformada) — tolerância obrigatória. */
const BROKEN_RSS = `<rss version="2.0"><channel><title>Broken</title>
<item><title>First item</title><link>https://broken.test/1</link><pubDate>Thu, 06 Nov 2026 12:00:00 +0000</pubDate></item>
<item><title>Unclosed second</title><link>https://broken.test/2</link>
</channel></rss>`;

// ---------------------------------------------------------------------------
// RSS 2.0
// ---------------------------------------------------------------------------

test("parseFeed: RSS 2.0 (TechCrunch) → itens com título/link/guid/data", () => {
  const { format, items } = parseFeed(TC_RSS);
  assert.equal(format, "rss");
  assert.equal(items.length, 3);

  assert.equal(items[0].title, "OpenAI valued at $1.25 trillion &amp; more");
  assert.equal(items[0].link, "https://techcrunch.com/2026/11/06/openai-valued-at-1-25-trillion/");
  assert.equal(items[0].guid, "https://techcrunch.com/?p=123456");
  assert.equal(items[0].date, "Thu, 06 Nov 2026 18:46:00 +0000");
  // Markup preservado no nível do parser (a limpeza é da camada news.js).
  assert.match(items[0].description, /<b>soared<\/b>/);
});

test("parseFeed: CDATA desembrulhado; entidades preservadas p/ camada de limpeza", () => {
  const { items } = parseFeed(TC_RSS);
  // &amp; dentro de CDATA é literal — preservado (decodificação é em news.js).
  assert.equal(items[0].title, "OpenAI valued at $1.25 trillion &amp; more");
  // Fora de CDATA as entidades também chegam intactas.
  assert.equal(items[1].title, "Plain title with &amp;amp; double entity &#8211; and ção");
  assert.equal(items[1].description, "A plain description with &lt;em&gt;encoded&lt;/em&gt; markup.");
});

test("parseFeed: description ausente → usa content:encoded", () => {
  const { items } = parseFeed(TC_RSS);
  assert.equal(items[2].title, "Third item with content only");
  assert.equal(items[2].description, "<p>Only content:encoded body.</p>");
});

test("parseFeed: maxItems limita a extração (teto por fonte)", () => {
  assert.equal(parseFeed(TC_RSS, { maxItems: 1 }).items.length, 1);
  assert.equal(parseFeed(TC_RSS, { maxItems: 2 }).items.length, 2);
  // Valor ausente/inválido usa o teto padrão (50) — nunca lança.
  assert.equal(parseFeed(TC_RSS, { maxItems: undefined }).items.length, 3);
});

// ---------------------------------------------------------------------------
// Atom
// ---------------------------------------------------------------------------

test("parseFeed: Atom (The Verge) → link rel=alternate, published e summary", () => {
  const { format, items } = parseFeed(VERGE_ATOM);
  assert.equal(format, "atom");
  assert.equal(items.length, 2);

  assert.equal(items[0].title, "Verge headline about gadgets");
  // Escolhe rel=alternate e ignora rel=replies.
  assert.equal(items[0].link, "https://www.theverge.com/2026/11/6/1");
  assert.equal(items[0].guid, "https://www.theverge.com/2026/11/6/1");
  // published tem prioridade sobre updated.
  assert.equal(items[0].date, "2026-11-06T23:09:45Z");
  // Atom `summary` é exposto no campo único `description` ( RSS e Atom ).
  assert.equal(items[0].description, "&lt;p&gt;A short &lt;em&gt;summary&lt;/em&gt; of the story.&lt;/p&gt;");
});

test("parseFeed: Atom sem published → cai para updated", () => {
  const { items } = parseFeed(VERGE_ATOM);
  assert.equal(items[1].date, "2026-11-05T10:00:00Z");
  assert.equal(items[1].description, "Plain summary.");
});

// ---------------------------------------------------------------------------
// Tolerância (nunca crash)
// ---------------------------------------------------------------------------

test("parseFeed: item sem fechar → extrai os válidos, não lança", () => {
  const { format, items } = parseFeed(BROKEN_RSS);
  assert.equal(format, "rss");
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "First item");
});

test("parseFeed: conteúdo vazio/nulo → {format:null, items:[]} sem exceção", () => {
  for (const input of ["", "   ", null, undefined]) {
    const result = parseFeed(input);
    assert.equal(result.format, null);
    assert.deepEqual(result.items, []);
  }
});

test("parseFeed: página HTML de erro → format:null (não vira item)", () => {
  const html = "<!doctype html><html><body><h1>404 Not Found</h1></body></html>";
  const { format, items } = parseFeed(html);
  assert.equal(format, null);
  assert.deepEqual(items, []);
});

test("parseFeed: nunca lança com lixo arbitrário", () => {
  for (const junk of ["<rss", "<<<>>>", "<feed>", "<item><title>x</title>", "\u0000\u0001"]) {
    assert.doesNotThrow(() => parseFeed(junk));
  }
});
