import test from "node:test";
import assert from "node:assert/strict";

import {
  NOTICE_TEXT,
  cleanLine,
  fmtReadingTime,
  validateBlocks,
  buildArticleView,
} from "../src/components/ArticleReader/articleModel.js";

/* ================= cleanLine ================= */

test("cleanLine: colapsa espaços e preserva texto curto", () => {
  assert.equal(cleanLine("  Olá   mundo  "), "Olá mundo");
});

test("cleanLine: vazio, whitespace ou não-string → null", () => {
  assert.equal(cleanLine(""), null);
  assert.equal(cleanLine("   \n\t "), null);
  assert.equal(cleanLine(null), null);
  assert.equal(cleanLine(undefined), null);
  assert.equal(cleanLine(42), null);
  assert.equal(cleanLine({}), null);
});

test("cleanLine: aplica teto com '…'", () => {
  const out = cleanLine("x".repeat(500), 100);
  assert.equal(out.length, 100);
  assert.ok(out.endsWith("…"));
});

/* ================= fmtReadingTime ================= */

test("fmtReadingTime: menos de 60 palavras → null (não exibir)", () => {
  assert.equal(fmtReadingTime(0), null);
  assert.equal(fmtReadingTime(59), null);
  assert.equal(fmtReadingTime(null), null);
  assert.equal(fmtReadingTime(NaN), null);
  assert.equal(fmtReadingTime(Infinity), null);
});

test("fmtReadingTime: arredonda para minutos legíveis", () => {
  assert.equal(fmtReadingTime(60), "≈ 1 min de leitura");
  assert.equal(fmtReadingTime(400), "≈ 2 min de leitura");
  assert.equal(fmtReadingTime(1000), "≈ 5 min de leitura");
});

/* ================= validateBlocks ================= */

test("validateBlocks: não-array ou lista vazia → []", () => {
  assert.deepEqual(validateBlocks(null), []);
  assert.deepEqual(validateBlocks("lixo"), []);
  assert.deepEqual(validateBlocks([]), []);
});

test("validateBlocks: mantém tipos conhecidos e normaliza heading", () => {
  const blocks = validateBlocks([
    { type: "p", text: "Parágrafo." },
    { type: "heading", text: "Título", level: 3 },
    { type: "heading", text: "Fora de faixa", level: 9 },
    { type: "quote", text: "Citação." },
    { type: "list", ordered: true, items: ["um", "dois"] },
    { type: "list", items: [] },
    { type: "image", src: "https://img.example.com/a.jpg", alt: "alt", caption: "legenda" },
  ]);
  assert.deepEqual(
    blocks.map((b) => b.type),
    ["p", "heading", "heading", "quote", "list", "image"],
  );
  assert.equal(blocks[1].level, 3);
  assert.equal(blocks[2].level, 2); /* nível inválido cai para 2 */
  assert.equal(blocks[4].ordered, true);
  assert.equal(blocks[4].items.length, 2);
  assert.equal(blocks[5].src, "https://img.example.com/a.jpg");
});

test("validateBlocks: descarta tipos desconhecidos, não-objetos e textos vazios", () => {
  const blocks = validateBlocks([
    { type: "script", text: "alert(1)" },
    { type: "iframe", src: "https://evil.example.com" },
    null,
    "string solta",
    { type: "p", text: "   " },
    { type: "p" },
  ]);
  assert.deepEqual(blocks, []);
});

test("validateBlocks: imagem só aceita http(s) (javascript: e data: caem fora)", () => {
  const blocks = validateBlocks([
    { type: "image", src: "javascript:alert(1)" },
    { type: "image", src: "data:text/html,<script>1</script>" },
    { type: "image", src: "/relativa.jpg" },
    { type: "image", src: null },
    { type: "image", src: "https://ok.example.com/x.png" },
  ]);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].src, "https://ok.example.com/x.png");
});

test("validateBlocks: listas com itens não-string viram [] (nada é inventado)", () => {
  assert.deepEqual(validateBlocks([{ type: "list", items: [null, 42, ""] }]), []);
});

test("validateBlocks: respeita o teto de blocos (400)", () => {
  const many = Array.from({ length: 500 }, (_, i) => ({ type: "p", text: `p${i}` }));
  assert.equal(validateBlocks(many).length, 400);
});

/* ================= buildArticleView ================= */

const cardItem = {
  id: "n1",
  title: "Título do card",
  summary: "Resumo do card.",
  source: "Fonte Exemplo",
  category: ["tech"],
  url: "https://exemplo.com/noticia",
  publishedAt: "2026-11-06T17:30:00.000Z",
};

test("buildArticleView: sem payload usa só o item do card (estado de carregamento)", () => {
  const view = buildArticleView(cardItem, null);
  assert.equal(view.title, "Título do card");
  assert.equal(view.source, "Fonte Exemplo");
  assert.equal(view.url, "https://exemplo.com/noticia");
  assert.equal(view.categoryLabel, "TECNOLOGIA");
  assert.equal(view.contentStatus, null);
  assert.equal(view.notice, null);
  assert.equal(view.hasBlocks, false);
  assert.deepEqual(view.blocks, []);
  assert.equal(view.dateLabel.length > 0, true);
});

test("buildArticleView: payload completo → status full, sem aviso e com blocos", () => {
  const payload = {
    article: {
      url: "https://exemplo.com/noticia",
      title: "Título completo",
      description: "Descrição da matéria.",
      summary: "Resumo do feed.",
      source: "Fonte Exemplo",
      author: "Maria Silva",
      publishedAt: "2026-11-06T17:30:00.000Z",
      category: ["tech"],
      imageUrl: "https://img.example.com/capa.jpg",
      origin: "page",
      contentStatus: "full",
      truncated: false,
      wordCount: 480,
      disclaimer: "Conteúdo obtido da página pública.",
      blocks: [{ type: "p", text: "Primeiro parágrafo." }],
    },
  };
  const view = buildArticleView(cardItem, payload);
  assert.equal(view.contentStatus, "full");
  assert.equal(view.notice, null);
  assert.equal(view.author, "Maria Silva");
  assert.equal(view.origin, "page");
  assert.equal(view.imageUrl, "https://img.example.com/capa.jpg");
  assert.equal(view.wordCount, 480);
  assert.equal(view.readingTime, "≈ 2 min de leitura");
  assert.equal(view.disclaimer, "Conteúdo obtido da página pública.");
  assert.equal(view.hasBlocks, true);
  assert.equal(view.blocks[0].text, "Primeiro parágrafo.");
});

test("buildArticleView: partial e none geram aviso (nunca parecem completas)", () => {
  const partial = buildArticleView(cardItem, {
    article: { contentStatus: "partial", blocks: [{ type: "p", text: "Trecho." }] },
  });
  assert.equal(partial.notice, NOTICE_TEXT.partial);
  assert.equal(partial.hasBlocks, true);

  const none = buildArticleView(cardItem, { article: { contentStatus: "none" } });
  assert.equal(none.notice, NOTICE_TEXT.none);
  assert.equal(none.hasBlocks, false);
  /* metadados do card continuam disponíveis no fallback */
  assert.equal(none.title, "Título do card");
  assert.equal(none.summary, "Resumo do card.");
});

test("buildArticleView: status desconhecido vira null (sem aviso inventado)", () => {
  const view = buildArticleView(cardItem, {
    article: { contentStatus: "paywalled", blocks: [{ type: "p", text: "x" }] },
  });
  assert.equal(view.contentStatus, null);
  assert.equal(view.notice, null);
});

test("buildArticleView: payload malformado não derruba o render", () => {
  for (const bad of ["texto", 42, [], { article: "x" }, { article: { blocks: "x" } }]) {
    const view = buildArticleView(cardItem, bad);
    assert.equal(typeof view.title, "string");
    assert.equal(view.title.length > 0, true);
    assert.deepEqual(view.blocks, []);
  }
});

test("buildArticleView: item nulo e payload vazio → fallbacks sem crash", () => {
  const view = buildArticleView(null, null);
  assert.equal(view.title, "Sem título");
  assert.equal(view.source, "Fonte não identificada");
  assert.equal(view.url, null);
  assert.equal(view.categoryLabel, null);
});

test("buildArticleView: URLs não-http do payload são descartadas (última barreira)", () => {
  const view = buildArticleView(cardItem, {
    article: {
      url: "javascript:alert(1)",
      imageUrl: "data:image/svg+xml,<svg onload=alert(1)>",
      blocks: [{ type: "image", src: "javascript:alert(1)" }],
    },
  });
  assert.equal(view.url, "https://exemplo.com/noticia"); /* cai para a URL do card */
  assert.equal(view.imageUrl, null);
  assert.deepEqual(view.blocks, []);
});

test("buildArticleView: description ausente → null (linha não renderizada)", () => {
  const view = buildArticleView(cardItem, { article: { contentStatus: "none" } });
  assert.equal(view.description, null);
});
