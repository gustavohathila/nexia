import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { config } from "../src/config.js";
import {
  ArticleError,
  ARTICLE_DISCLAIMER,
  FULL_TEXT_MIN,
  parseArticleUrl,
  assertPublicHost,
  isPrivateAddress,
  stripDangerous,
  resolveUrl,
  extractMeta,
  extractJsonLd,
  htmlToBlocks,
  bodyTextToBlocks,
  getArticle,
  resetArticleCache,
} from "../src/services/article.js";
import { handleArticle } from "../src/routes/news.js";

/**
 * Testes do leitor de matérias (GET /api/news/article) — expansão da Fase 4.2.
 * 100% offline: fetchImpl/lookupImpl/findFeedItem falsos por teste.
 * Cobre SSRF, redirects, timeout, HTML hostil, extração, cache e a rota.
 */

const FIXED_MS = Date.UTC(2026, 10, 8, 21, 30, 0);

beforeEach(() => resetArticleCache());

// ---------------------------------------------------------------------------
// Fixtures e helpers
// ---------------------------------------------------------------------------

const PUBLIC_LOOKUP = async () => [{ address: "93.184.216.34", family: 4 }];
const PRIVATE_LOOKUP = async () => [{ address: "10.0.0.5", family: 4 }];
const FAILING_LOOKUP = async () => {
  const error = new Error("getaddrinfo ENOTFOUND");
  error.code = "ENOTFOUND";
  throw error;
};

const PAGE_URL = "https://news.example.test/2026/11/ma-materia";

/** Página realista: meta + JSON-LD + article + chrome + conteúdo hostil. */
const PAGE_HTML = `<!doctype html><html><head>
<title>Example News — Fallback</title>
<meta property="og:title" content="Titulo da materia &amp; subtitulo">
<meta property="og:description" content="Descricao editorial da materia.">
<meta property="og:image" content="https://cdn.example.test/hero.jpg">
<meta property="article:published_time" content="2026-11-06T18:00:00Z">
<meta name="author" content="Maria Silva">
<meta property="og:site_name" content="Example News">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsArticle","headline":"Manchete JSON-LD","author":{"@type":"Person","name":"Joao JSON"},"datePublished":"2026-11-06T19:00:00Z"}</script>
</head><body>
<header>Menu do site</header>
<nav><a href="/">Home</a><a href="/tech">Tecnologia</a><a href="/ciencia">Ciencia</a></nav>
<article>
<h1>Manchete JSON-LD</h1>
<p>Paragrafo A suficientemente longo para passar pelo filtro de tamanho do extrator de conteudo com folga.</p>
<script>alert('xss')</script>
<img src="/images/inline.png" alt="Imagem de destaque" width="800" height="600">
<iframe src="https://evil.test/frame"></iframe>
<p>Paragrafo B tambem suficientemente longo para ser preservado integralmente pelo extrator.</p>
<ul><li>Item um bem longo para ser listado</li><li>Item dois bem longo para ser listado</li></ul>
<blockquote>Citacao com caracteres suficientes para permanecer no texto.</blockquote>
<p>Terceiro paragrafo, igualmente longo, garante que o corpo extraido ultrapasse o minimo exigido para o status full da materia com margem de seguranca.</p>
</article>
<aside>Leia tambem</aside>
<footer>Copyright 2026</footer>
</body></html>`;

/** HTML com apenas um trecho curto (simula paywall/extração parcial). */
const SHORT_HTML = `<html><head><meta property="og:title" content="Materia com paywall"></head>
<body><article><p>Apenas uma frase curta aqui.</p></article></body></html>`;

function feedItem(overrides = {}) {
  return {
    title: "Titulo do feed",
    summary: "Trecho permitido vindo do feed.",
    source: "Ars Technica",
    sourceId: "ars-technica",
    category: ["tech"],
    url: PAGE_URL,
    publishedAt: "2026-11-06T18:00:00.000Z",
    author: "Autor do Feed",
    contentHtml: null,
    ...overrides,
  };
}

function nc(overrides = {}) {
  return {
    enabled: true,
    ttlMs: 900000,
    timeoutMs: 200,
    minIntervalMs: 60000,
    maxAgeHours: 168,
    maxItems: 60,
    maxItemsPerSource: 15,
    maxBytes: 1572864,
    feeds: [],
    articleTimeoutMs: 500,
    articleMaxBytes: 1572864,
    articleCacheTtlMs: 900000,
    articleMaxRedirects: 3,
    ...overrides,
  };
}

function htmlResponse(html, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    text: async () => html,
  };
}

function countingFetch(routes, counts = {}) {
  return async (url, opts) => {
    counts[url] = (counts[url] ?? 0) + 1;
    const handler = routes[url];
    if (handler === undefined) throw new Error(`fetch não previsto: ${url}`);
    if (typeof handler === "function") return handler(url, opts);
    if (typeof handler === "string") return htmlResponse(handler);
    if (handler.status) return htmlResponse("", handler.status, handler.headers);
    return handler;
  };
}

const neverResponds = (_url, opts) =>
  new Promise((_resolve, reject) => {
    opts.signal.addEventListener("abort", () => {
      const error = new Error("aborted");
      error.name = "AbortError";
      reject(error);
    });
  });

const noFeedItem = () => null;

async function rejectsArticle(run, code, status) {
  await assert.rejects(run, (error) => {
    assert.ok(error instanceof ArticleError, `esperava ArticleError, veio ${error}`);
    assert.equal(error.code, code);
    if (status !== undefined) assert.equal(error.status, status);
    return true;
  });
}

// ---------------------------------------------------------------------------
// Validação de URL (400) e forma (403)
// ---------------------------------------------------------------------------

test("parseArticleUrl: http(s) válida → URL normalizada", () => {
  const parsed = parseArticleUrl("https://news.example.test/2026/11/ma-materia");
  assert.equal(parsed.protocol, "https:");
  assert.equal(parsed.hostname, "news.example.test");
});

test("parseArticleUrl: sintaxe/protocolo inválidos → 400 ARTICLE_BAD_URL", async () => {
  for (const bad of [null, undefined, "", "   ", "not a url", "ftp://x.test/a", "file:///etc/passwd", "javascript:alert(1)", "https://exemplo.test/x".repeat(400)]) {
    await rejectsArticle(async () => parseArticleUrl(bad), "ARTICLE_BAD_URL", 400);
  }
});

test("parseArticleUrl: credenciais ou porta não padrão → 403 ARTICLE_BLOCKED", async () => {
  await rejectsArticle(async () => parseArticleUrl("https://user:pass@news.example.test/a"), "ARTICLE_BLOCKED", 403);
  await rejectsArticle(async () => parseArticleUrl("https://news.example.test:8443/a"), "ARTICLE_BLOCKED", 403);
  await rejectsArticle(async () => parseArticleUrl("http://news.example.test:22/a"), "ARTICLE_BLOCKED", 403);
  // Porta padrão explícita continua válida.
  assert.ok(parseArticleUrl("https://news.example.test:443/a"));
  assert.ok(parseArticleUrl("http://news.example.test:80/a"));
});

// ---------------------------------------------------------------------------
// Proteção SSRF (IPs e DNS)
// ---------------------------------------------------------------------------

test("isPrivateAddress: intervalos IPv4 não-públicos vs públicos", () => {
  const priv = [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1",
    "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "240.0.0.1",
    "198.18.0.1", "198.51.100.7", "203.0.113.9", "192.0.2.55", "255.255.255.255",
    "2130706433", // 127.0.0.1 em decimal
    "", null, undefined, "999.1.1.1",
  ];
  for (const address of priv) {
    assert.equal(isPrivateAddress(address), true, `esperava privado: ${address}`);
  }
  const pub = ["93.184.216.34", "8.8.8.8", "1.1.1.1", "172.32.0.1"];
  for (const address of pub) {
    assert.equal(isPrivateAddress(address), false, `esperava público: ${address}`);
  }
});

test("isPrivateAddress: IPv6 não-público vs público", () => {
  const priv = ["::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "0:0:0:0:0:0:0:1"];
  for (const address of priv) {
    assert.equal(isPrivateAddress(address), true, `esperava privado: ${address}`);
  }
  const pub = ["2606:4700::1111", "2001:4860:4860::8888"];
  for (const address of pub) {
    assert.equal(isPrivateAddress(address), false, `esperava público: ${address}`);
  }
});

test("assertPublicHost: hosts internos bloqueados sem tocar no DNS", async () => {
  const lookup = async () => {
    throw new Error("não deveria resolver");
  };
  for (const host of ["localhost", "api.localhost", "printer.local", "servidor.internal", "intranet.lan", "router.home.arpa", "127.0.0.1", "169.254.169.254", "[::1]", "10.0.0.8"]) {
    await rejectsArticle(
      () => assertPublicHost(host, { lookupImpl: lookup }),
      "ARTICLE_BLOCKED",
      403
    );
  }
});

test("assertPublicHost: DNS público → aceito; DNS privado/falha → bloqueado", async () => {
  await assertPublicHost("news.example.test", { lookupImpl: PUBLIC_LOOKUP });
  await rejectsArticle(
    () => assertPublicHost("interno.example.test", { lookupImpl: PRIVATE_LOOKUP }),
    "ARTICLE_BLOCKED",
    403
  );
  await rejectsArticle(
    () => assertPublicHost("nao-resolve.example.test", { lookupImpl: FAILING_LOOKUP }),
    "ARTICLE_BLOCKED",
    403
  );
});

// ---------------------------------------------------------------------------
// Limpeza e resolução de URLs
// ---------------------------------------------------------------------------

test("stripDangerous: remove scripts, estilos, iframes, formulários e navegação", () => {
  const html =
    "<p>Texto.</p><script>alert(1)</script><style>.x{color:red}</style>" +
    "<iframe src='https://evil.test'></iframe><form action='/x'><input value='y'></form>" +
    "<nav>Menu</nav><footer>Rodapé</footer><noscript>JS</noscript><svg><circle/></svg>" +
    "<!-- comentário --><link rel='x' href='y'><meta name='z' content='w'>";
  const out = stripDangerous(html);
  assert.match(out, /Texto\./);
  for (const banned of ["alert(1)", ".x{color:red}", "evil.test", "value='y'", "Menu", "Rodapé", "JS", "<circle", "comentário"]) {
    assert.ok(!out.includes(banned), `não deveria conter: ${banned}`);
  }
});

test("resolveUrl: relativa na base; javascript/data/blob → null", () => {
  assert.equal(resolveUrl("/img/a.png", "https://x.test/news/1"), "https://x.test/img/a.png");
  assert.equal(resolveUrl("https://cdn.test/a.png", "https://x.test/"), "https://cdn.test/a.png");
  assert.equal(resolveUrl("//cdn.test/a.png", "https://x.test/"), "https://cdn.test/a.png");
  assert.equal(resolveUrl("javascript:alert(1)", "https://x.test/"), null);
  assert.equal(resolveUrl("data:image/png;base64,AAA", "https://x.test/"), null);
  assert.equal(resolveUrl("blob:https://x.test/123", "https://x.test/"), null);
  assert.equal(resolveUrl("", "https://x.test/"), null);
  assert.equal(resolveUrl(null), null);
});

// ---------------------------------------------------------------------------
// Metadados e JSON-LD
// ---------------------------------------------------------------------------

test("extractMeta: Open Graph + fallback <title>; datas e autor validados", () => {
  const meta = extractMeta(PAGE_HTML);
  assert.equal(meta.title, "Titulo da materia & subtitulo");
  assert.equal(meta.description, "Descricao editorial da materia.");
  assert.equal(meta.imageUrl, "https://cdn.example.test/hero.jpg");
  assert.equal(meta.publishedAt, "2026-11-06T18:00:00.000Z");
  assert.equal(meta.author, "Maria Silva");
  assert.equal(meta.siteName, "Example News");

  const fallback = extractMeta("<html><head><title>So o title</title></head><body></body></html>");
  assert.equal(fallback.title, "So o title");
  assert.equal(fallback.description, null);
  assert.equal(fallback.publishedAt, null);

  const invalid = extractMeta(
    '<meta property="article:published_time" content="ontem"><meta name="author" content="https://x.test/1">'
  );
  assert.equal(invalid.publishedAt, null); // data não parseável → null, nunca inventada
  assert.equal(invalid.author, null); // autor que é URL não é nome de pessoa
});

test("extractJsonLd: NewsArticle completo; JSON inválido é ignorado", () => {
  const ld = extractJsonLd(PAGE_HTML);
  assert.equal(ld.title, "Manchete JSON-LD");
  assert.equal(ld.author, "Joao JSON");
  assert.equal(ld.publishedAt, "2026-11-06T19:00:00.000Z");

  const broken = extractJsonLd('<script type="application/ld+json">{nao é json</script>');
  assert.equal(broken.title, null);

  const notArticle = extractJsonLd(
    '<script type="application/ld+json">{"@type":"WebSite","name":"Site"}</script>'
  );
  assert.equal(notArticle.title, null);
});

// ---------------------------------------------------------------------------
// Extração em blocos
// ---------------------------------------------------------------------------

test("htmlToBlocks: página completa → blocos com hierarquia e sem chrome", () => {
  const { blocks, truncated } = htmlToBlocks(PAGE_HTML, { baseUrl: PAGE_URL });
  const texts = blocks.filter((b) => b.text).map((b) => b.text);

  const heading = blocks.find((b) => b.type === "heading");
  assert.ok(heading);
  assert.equal(heading.text, "Manchete JSON-LD");
  assert.equal(heading.level, 2); // h1 clamped para nível 2

  assert.ok(texts.some((t) => t.startsWith("Paragrafo A")));
  assert.ok(texts.some((t) => t.startsWith("Paragrafo B")));

  const list = blocks.find((b) => b.type === "list");
  assert.ok(list);
  assert.equal(list.ordered, false);
  assert.deepEqual(list.items, ["Item um bem longo para ser listado", "Item dois bem longo para ser listado"]);

  const quote = blocks.find((b) => b.type === "quote");
  assert.ok(quote);
  assert.match(quote.text, /Citacao/);

  const image = blocks.find((b) => b.type === "image");
  assert.ok(image);
  assert.equal(image.src, "https://news.example.test/images/inline.png"); // relativa resolvida
  assert.equal(image.alt, "Imagem de destaque");

  const all = JSON.stringify(blocks);
  for (const banned of ["alert('xss')", "evil.test", "Menu do site", "Copyright 2026", "Leia tambem", "<script"]) {
    assert.ok(!all.includes(banned), `não deveria conter: ${banned}`);
  }
  assert.equal(truncated, false);
});

test("htmlToBlocks: HTML hostil nunca vaza script, evento ou esquema perigoso", () => {
  const evil =
    '<p>Texto seguro antes do ataque, longo o suficiente para ser mantido.</p>' +
    "<script>alert(1)</script><style>.x{color:red}</style>" +
    '<p onmouseover="alert(2)">Paragrafo com atributo hostil preservado so como texto.</p>' +
    '<p><a href="javascript:alert(3)">link interno</a> resto do paragrafo normal.</p>' +
    '<img src="javascript:alert(4)" alt="img ruim">' +
    '<img src="data:image/gif;base64,R0lGOD" data-src="https://cdn.test/boa.png" alt="lazy">' +
    '<img src="https://cdn.test/pixel.gif" width="1" height="1" alt="pixel">';
  const { blocks } = htmlToBlocks(evil, { baseUrl: "https://x.test/a" });
  const all = JSON.stringify(blocks);

  assert.ok(!all.includes("alert(1)"));
  assert.ok(!all.includes("alert(2)")); // atributo hostil não vira texto
  assert.ok(!all.includes("javascript:"));
  assert.ok(!all.includes("base64"));
  assert.ok(!all.includes("pixel.gif")); // pixel de rastreamento descartado

  const image = blocks.find((b) => b.type === "image");
  assert.ok(image);
  assert.equal(image.src, "https://cdn.test/boa.png"); // fallback data-src
});

test("htmlToBlocks: densidade de links descarta menus; duplicatas consecutivas unem", () => {
  const html =
    '<div><a href="/1">Um link curto</a> <a href="/2">Dois link curto</a> <a href="/3">Tres link curto</a></div>' +
    "<p>Paragrafo unico que aparece exatamente uma vez depois do menu linkado.</p>" +
    "<p>Paragrafo unico que aparece exatamente uma vez depois do menu linkado.</p>";
  const { blocks } = htmlToBlocks(html, { baseUrl: "https://x.test/" });
  const paragraphs = blocks.filter((b) => b.type === "p");
  assert.equal(paragraphs.length, 1); // menu caiu + duplicata unida
});

test("htmlToBlocks: texto solto em <div> sem <p> vira parágrafo", () => {
  const html =
    "<div>Texto solto suficientemente longo para virar paragrafo mesmo sem a tag p.</div>";
  const { blocks } = htmlToBlocks(html, { baseUrl: null });
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, "p");
});

test("htmlToBlocks: tetos truncam sem lançar", () => {
  const html = Array.from(
    { length: 6 },
    (_, i) => `<p>Paragrafo numero ${i} com texto longo o suficiente para ser aceito.</p>`
  ).join("");
  const { blocks, truncated } = htmlToBlocks(html, { maxBlocks: 2 });
  assert.equal(blocks.length, 2);
  assert.equal(truncated, true);
  // Limites padrão: nunca lança com entrada arbitrária.
  for (const junk of ["", null, undefined, "<p>", "\u0000"]) {
    assert.doesNotThrow(() => htmlToBlocks(junk));
  }
});

test("bodyTextToBlocks: JSON-LD articleBody vira parágrafos (≥25 chars)", () => {
  const { blocks } = bodyTextToBlocks("Primeiro paragrafo do corpo em texto simples.\n\nSegundo paragrafo do corpo em texto simples.\n\ncurto");
  assert.equal(blocks.length, 2);
  assert.ok(blocks.every((b) => b.type === "p"));
});

// ---------------------------------------------------------------------------
// getArticle: Tiers, fallback, cache, segurança
// ---------------------------------------------------------------------------

test("getArticle: Tier 1 (corpo do feed) → origin feed, sem nenhuma requisição", async () => {
  const longBody = Array.from(
    { length: 4 },
    (_, i) =>
      `<p>Paragrafo ${i + 1} do conteudo sindicalizado no feed pelo editor, longo o bastante para ser considerado materia completa.</p>`
  ).join("");
  const item = feedItem({ contentHtml: longBody });
  const payload = await getArticle({
    url: PAGE_URL,
    findFeedItem: () => item,
    fetchImpl: async () => {
      throw new Error("não deveria buscar página: Tier 1 resolve sem rede");
    },
    lookupImpl: PUBLIC_LOOKUP,
    now: FIXED_MS,
    newsConfig: nc(),
  });

  assert.equal(payload.article.origin, "feed");
  assert.equal(payload.article.contentStatus, "full");
  assert.equal(payload.article.title, "Titulo do feed");
  assert.equal(payload.article.author, "Autor do Feed");
  assert.equal(payload.article.source, "Ars Technica");
  assert.equal(payload.article.url, PAGE_URL);
  assert.ok(payload.article.blocks.length >= 3);
  assert.ok(payload.article.wordCount > 20);
  assert.equal(payload.article.disclaimer, ARTICLE_DISCLAIMER);
  assert.equal(payload.article.fetchedAt, "2026-11-08T18:30:00-03:00");
});

test("getArticle: Tier 1 incompleto → cai para a página (Tier 2)", async () => {
  const item = feedItem({ contentHtml: "<p>Só um trecho curto.</p>" });
  const counts = {};
  const payload = await getArticle({
    url: PAGE_URL,
    findFeedItem: () => item,
    fetchImpl: countingFetch({ [PAGE_URL]: PAGE_HTML }, counts),
    lookupImpl: PUBLIC_LOOKUP,
    now: FIXED_MS,
    newsConfig: nc(),
  });
  assert.equal(counts[PAGE_URL], 1);
  assert.equal(payload.article.origin, "page");
  assert.equal(payload.article.contentStatus, "full");
  assert.equal(payload.article.title, "Titulo do feed"); // título curado do feed vence
  assert.equal(payload.article.author, "Autor do Feed"); // autoria do feed quando existe
  assert.ok(payload.article.blocks.length >= 5);
});

test("getArticle: Tier 2 → metadados completos, imagem e blocos", async () => {
  const payload = await getArticle({
    url: PAGE_URL,
    findFeedItem: noFeedItem,
    fetchImpl: countingFetch({ [PAGE_URL]: PAGE_HTML }),
    lookupImpl: PUBLIC_LOOKUP,
    now: FIXED_MS,
    newsConfig: nc(),
  });
  const article = payload.article;
  assert.equal(article.origin, "page");
  assert.equal(article.contentStatus, "full");
  assert.equal(article.title, "Manchete JSON-LD");
  assert.equal(article.description, "Descricao editorial da materia.");
  assert.equal(article.author, "Joao JSON");
  assert.equal(article.publishedAt, "2026-11-06T19:00:00.000Z");
  assert.equal(article.imageUrl, "https://cdn.example.test/hero.jpg");
  assert.equal(article.source, "Example News");
  assert.equal(article.hostname, "news.example.test");
  assert.ok(article.wordCount > 20);
  assert.ok(article.blocks.some((b) => b.type === "p"));
});

test("getArticle: extração curta (paywall/limitação) → contentStatus partial", async () => {
  const payload = await getArticle({
    url: "https://news.example.test/pagante",
    findFeedItem: noFeedItem,
    fetchImpl: countingFetch({ "https://news.example.test/pagante": SHORT_HTML }),
    lookupImpl: PUBLIC_LOOKUP,
    now: FIXED_MS,
    newsConfig: nc(),
  });
  assert.equal(payload.article.contentStatus, "partial");
  assert.equal(payload.article.blocks.length, 1);
  assert.equal(payload.article.title, "Materia com paywall");
});

test("getArticle: página falha + item no feed → fallback none com trecho do feed", async () => {
  const counts = {};
  const item = feedItem();
  const payload = await getArticle({
    url: PAGE_URL,
    findFeedItem: () => item,
    fetchImpl: countingFetch({ [PAGE_URL]: { status: 403 } }, counts),
    lookupImpl: PUBLIC_LOOKUP,
    now: FIXED_MS,
    newsConfig: nc(),
  });
  assert.equal(counts[PAGE_URL], 1);
  assert.equal(payload.article.contentStatus, "none");
  assert.deepEqual(payload.article.blocks, []);
  assert.equal(payload.article.title, "Titulo do feed");
  assert.equal(payload.article.description, "Trecho permitido vindo do feed.");
  assert.equal(payload.article.url, PAGE_URL);
});

test("getArticle: página falha SEM item → ARTICLE_UPSTREAM 503", async () => {
  await rejectsArticle(
    () =>
      getArticle({
        url: "https://off.example.test/a",
        findFeedItem: noFeedItem,
        fetchImpl: countingFetch({ "https://off.example.test/a": { status: 500 } }),
        lookupImpl: PUBLIC_LOOKUP,
        now: FIXED_MS,
        newsConfig: nc(),
      }),
    "ARTICLE_UPSTREAM",
    503
  );
});

test("getArticle: destino interno (literal e DNS) → ARTICLE_BLOCKED 403 sem fetch", async () => {
  for (const url of [
    "http://127.0.0.1:3001/api/health",
    "http://localhost/api/health",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/admin",
    "https://interno.example.test/secreto",
  ]) {
    let fetched = false;
    await rejectsArticle(
      () =>
        getArticle({
          url,
          findFeedItem: noFeedItem,
          fetchImpl: async () => {
            fetched = true;
            throw new Error("não deveria buscar");
          },
          lookupImpl: url.includes("interno") ? PRIVATE_LOOKUP : PUBLIC_LOOKUP,
          now: FIXED_MS,
          newsConfig: nc(),
        }),
      "ARTICLE_BLOCKED",
      403
    );
    assert.equal(fetched, false, `não deveria buscar: ${url}`);
  }
});

test("getArticle: timeout → ARTICLE_TIMEOUT 503", async () => {
  await rejectsArticle(
    () =>
      getArticle({
        url: "https://lento.example.test/a",
        findFeedItem: noFeedItem,
        fetchImpl: neverResponds,
        lookupImpl: PUBLIC_LOOKUP,
        now: FIXED_MS,
        newsConfig: nc({ articleTimeoutMs: 40 }),
      }),
    "ARTICLE_TIMEOUT",
    503
  );
});

test("getArticle: redirect seguido dentro do limite; hop interno bloqueado", async () => {
  const start = "https://news.example.test/antiga";
  const moved = "https://news.example.test/nova";
  const counts = {};
  const payload = await getArticle({
    url: start,
    findFeedItem: noFeedItem,
    fetchImpl: countingFetch(
      {
        [start]: { status: 301, headers: { location: moved } },
        [moved]: PAGE_HTML,
      },
      counts
    ),
    lookupImpl: PUBLIC_LOOKUP,
    now: FIXED_MS,
    newsConfig: nc(),
  });
  assert.equal(counts[start], 1);
  assert.equal(counts[moved], 1);
  assert.equal(payload.article.contentStatus, "full");

  // Redirect para destino interno → bloqueado (sem buscar o alvo).
  resetArticleCache(); // mesma URL do cenário anterior: limpa o cache
  let fetchedInternal = false;
  await rejectsArticle(
    () =>
      getArticle({
        url: start,
        findFeedItem: noFeedItem,
        fetchImpl: async () => ({
          ok: false,
          status: 302,
          headers: { get: (n) => (n.toLowerCase() === "location" ? "http://192.168.0.10/admin" : null) },
          text: async () => "",
        }),
        lookupImpl: PUBLIC_LOOKUP,
        now: FIXED_MS,
        newsConfig: nc(),
      }),
    "ARTICLE_BLOCKED",
    403
  );
  assert.equal(fetchedInternal, false);
});

test("getArticle: excesso de redirects → ARTICLE_REDIRECT 503", async () => {
  const hop = (i) => `https://news.example.test/hop${i}`;
  const routes = {};
  for (let i = 0; i < 6; i += 1) {
    const next = hop(i + 1);
    routes[hop(i)] = { status: 302, headers: { location: next } };
  }
  await rejectsArticle(
    () =>
      getArticle({
        url: hop(0),
        findFeedItem: noFeedItem,
        fetchImpl: countingFetch(routes),
        lookupImpl: PUBLIC_LOOKUP,
        now: FIXED_MS,
        newsConfig: nc({ articleMaxRedirects: 3 }),
      }),
    "ARTICLE_REDIRECT",
    503
  );
});

test("getArticle: cache HIT + single-flight por URL", async () => {
  const counts = {};
  const slow = async (url, opts) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        counts[url] = (counts[url] ?? 0) + 1;
        resolve(htmlResponse(PAGE_HTML));
      }, 20);
      opts?.signal?.addEventListener("abort", () => clearTimeout(timer));
    });
  const deps = {
    url: PAGE_URL,
    findFeedItem: noFeedItem,
    fetchImpl: slow,
    lookupImpl: PUBLIC_LOOKUP,
    newsConfig: nc(),
  };

  const [first, second] = await Promise.all([
    getArticle({ ...deps, now: FIXED_MS }),
    getArticle({ ...deps, now: FIXED_MS }),
  ]);
  assert.deepEqual(first, second);
  assert.equal(counts[PAGE_URL], 1); // voos compartilhados: 1 fetch

  const third = await getArticle({ ...deps, now: FIXED_MS + 60000 });
  assert.equal(third.article.contentStatus, "full");
  assert.equal(counts[PAGE_URL], 1); // HIT no cache: sem novo fetch
});

test("getArticle: rajada de leituras novas → ARTICLE_THROTTLE 429", async () => {
  resetArticleCache();
  const deps = (url) => ({
    url,
    findFeedItem: noFeedItem,
    fetchImpl: countingFetch({ [url]: PAGE_HTML }),
    lookupImpl: PUBLIC_LOOKUP,
    now: FIXED_MS,
    newsConfig: nc(),
  });
  for (let i = 0; i < 12; i += 1) {
    await getArticle(deps(`https://rate${i}.example.test/a`));
  }
  await rejectsArticle(
    () => getArticle(deps("https://rate13.example.test/a")),
    "ARTICLE_THROTTLE",
    429
  );
});

test("getArticle: serviço desativado → ARTICLE_DISABLED sem tocar na rede", async () => {
  await rejectsArticle(
    () =>
      getArticle({
        url: PAGE_URL,
        findFeedItem: noFeedItem,
        fetchImpl: async () => {
          throw new Error("não deveria buscar");
        },
        lookupImpl: PUBLIC_LOOKUP,
        now: FIXED_MS,
        newsConfig: nc({ enabled: false }),
      }),
    "ARTICLE_DISABLED",
    503
  );
});

test("config: chaves de artigo com padrões seguros (nenhum .env novo)", () => {
  assert.equal(config.news.articleTimeoutMs, 8000);
  assert.equal(config.news.articleMaxBytes, 1572864);
  assert.equal(config.news.articleCacheTtlMs, 900000);
  assert.equal(config.news.articleMaxRedirects, 3);
});

// ---------------------------------------------------------------------------
// Rota GET /api/news/article
// ---------------------------------------------------------------------------

function fakeRes() {
  return {
    statusCode: null,
    headers: null,
    body: null,
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
      return this;
    },
    end(body) {
      this.body = body;
    },
  };
}

async function callRoute(search, deps = {}) {
  const res = fakeRes();
  const url = new URL(`http://127.0.0.1:3001/api/news/article${search}`);
  await handleArticle({}, res, url, deps);
  return { status: res.statusCode, payload: res.body ? JSON.parse(res.body) : null };
}

test("rota: GET /api/news/article válido → 200 com contrato do artigo", async () => {
  const { status, payload } = await callRoute(`?url=${encodeURIComponent(PAGE_URL)}`, {
    fetchImpl: countingFetch({ [PAGE_URL]: PAGE_HTML }),
    lookupImpl: PUBLIC_LOOKUP,
    findFeedItem: noFeedItem,
    newsConfig: nc(),
    now: FIXED_MS,
  });
  assert.equal(status, 200);
  const article = payload.article;
  assert.equal(article.url, PAGE_URL);
  assert.ok(article.title);
  assert.ok(Array.isArray(article.blocks));
  assert.equal(article.contentStatus, "full");
  assert.equal(article.origin, "page");
  assert.equal(article.disclaimer, ARTICLE_DISCLAIMER);
});

test("rota: URL ausente/inválida → 400 ARTICLE_BAD_URL", async () => {
  for (const search of ["", "?url=", `?url=${encodeURIComponent("javascript:alert(1)")}`]) {
    const { status, payload } = await callRoute(search, { newsConfig: nc(), fetchImpl: countingFetch({}) });
    assert.equal(status, 400, search);
    assert.equal(payload.error.code, "ARTICLE_BAD_URL", search);
  }
});

test("rota: destino interno → 403 ARTICLE_BLOCKED sem fetch", async () => {
  const { status, payload } = await callRoute(`?url=${encodeURIComponent("http://127.0.0.1:9999/x")}`, {
    newsConfig: nc(),
    findFeedItem: noFeedItem,
    fetchImpl: async () => {
      throw new Error("não deveria buscar");
    },
  });
  assert.equal(status, 403);
  assert.equal(payload.error.code, "ARTICLE_BLOCKED");
});

test("rota: serviço desativado → 503 ARTICLE_DISABLED", async () => {
  const { status, payload } = await callRoute(`?url=${encodeURIComponent(PAGE_URL)}`, {
    newsConfig: nc({ enabled: false }),
  });
  assert.equal(status, 503);
  assert.equal(payload.error.code, "ARTICLE_DISABLED");
});

test("rota: upstream falhou sem feed → 503 ARTICLE_UPSTREAM", async () => {
  const { status, payload } = await callRoute(`?url=${encodeURIComponent("https://off2.example.test/a")}`, {
    newsConfig: nc(),
    findFeedItem: noFeedItem,
    lookupImpl: PUBLIC_LOOKUP,
    fetchImpl: countingFetch({ "https://off2.example.test/a": { status: 404 } }),
  });
  assert.equal(status, 503);
  assert.equal(payload.error.code, "ARTICLE_UPSTREAM");
});

test("rota: erro inesperado → 500 ARTICLE_ERROR sem vazar detalhe interno", async () => {
  const { status, payload } = await callRoute(`?url=${encodeURIComponent(PAGE_URL)}`, {
    newsConfig: nc(),
    lookupImpl: PUBLIC_LOOKUP,
    fetchImpl: countingFetch({}),
    findFeedItem: () => {
      throw new Error("segredo interno");
    },
  });
  assert.equal(status, 500);
  assert.equal(payload.error.code, "ARTICLE_ERROR");
  assert.equal(JSON.stringify(payload).includes("segredo"), false);
});
