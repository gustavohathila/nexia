import test from "node:test";
import assert from "node:assert/strict";

import {
  TIMEZONE,
  NEWS_CARD_ITEMS,
  NEWS_SUMMARY_LIMIT,
  fmtRelativeTime,
  fmtNewsDate,
  excerptLine,
  newsCategoryLabel,
  safeNewsUrl,
  buildNewsItems,
  sourcesWarning,
  newsStatusBadge,
} from "../src/components/LeftSidebar/newsModel.js";

/* ================= constantes ================= */

test("constantes do card: 5 itens, excerpt de 120 e fuso do projeto", () => {
  assert.equal(NEWS_CARD_ITEMS, 5);
  assert.equal(NEWS_SUMMARY_LIMIT, 120);
  assert.equal(TIMEZONE, "America/Fortaleza");
});

/* ================= newsCategoryLabel ================= */

test("newsCategoryLabel: prioriza security > ai > dev > tech no empate", () => {
  assert.equal(newsCategoryLabel(["tech", "dev", "ai", "security"]), "SEGURANÇA");
  assert.equal(newsCategoryLabel(["tech", "dev", "ai"]), "IA");
  assert.equal(newsCategoryLabel(["tech", "dev"]), "DEV");
  assert.equal(newsCategoryLabel(["tech"]), "TECNOLOGIA");
});

test("newsCategoryLabel: lista vazia ou não-array → null (sem chip)", () => {
  assert.equal(newsCategoryLabel([]), null);
  assert.equal(newsCategoryLabel(null), null);
  assert.equal(newsCategoryLabel("tech"), null);
});

/* ================= fmtRelativeTime ================= */

test("fmtRelativeTime: menos de 1 minuto → 'agora'", () => {
  const now = Date.now();
  assert.equal(fmtRelativeTime(new Date(now - 5_000).toISOString(), now), "agora");
});

test("fmtRelativeTime: minutos e horas", () => {
  const now = Date.now();
  assert.equal(fmtRelativeTime(new Date(now - 10 * 60_000).toISOString(), now), "há 10 min");
  assert.equal(fmtRelativeTime(new Date(now - 60 * 60_000).toISOString(), now), "há 1h");
  assert.equal(fmtRelativeTime(new Date(now - 3 * 3_600_000).toISOString(), now), "há 3h");
});

test("fmtRelativeTime: ontem e dias", () => {
  const now = Date.now();
  assert.equal(fmtRelativeTime(new Date(now - 30 * 3_600_000).toISOString(), now), "ontem");
  assert.equal(fmtRelativeTime(new Date(now - 5 * 86_400_000).toISOString(), now), "há 5 dias");
});

test("fmtRelativeTime: futuro, vazio ou inválido → '—' (nada é inventado)", () => {
  const now = Date.now();
  assert.equal(fmtRelativeTime(new Date(now + 3_600_000).toISOString(), now), "—");
  assert.equal(fmtRelativeTime("", now), "—");
  assert.equal(fmtRelativeTime(null, now), "—");
  assert.equal(fmtRelativeTime("abc", now), "—");
});

/* ================= fmtNewsDate ================= */

test("fmtNewsDate: ISO válido → dd/mm/aaaa hh:mm", () => {
  assert.match(fmtNewsDate("2026-11-06T18:30:00.000Z"), /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
});

test("fmtNewsDate: ausente/inválido → '—'", () => {
  assert.equal(fmtNewsDate(null), "—");
  assert.equal(fmtNewsDate(undefined), "—");
  assert.equal(fmtNewsDate(""), "—");
  assert.equal(fmtNewsDate("lixo"), "—");
});

/* ================= excerptLine ================= */

test("excerptLine: texto curto passa intacto", () => {
  assert.equal(excerptLine("Notícia curta"), "Notícia curta");
});

test("excerptLine: texto longo é cortado no limite com '…'", () => {
  const long = "x".repeat(300);
  const out = excerptLine(long);
  assert.equal(out.length, 120);
  assert.ok(out.endsWith("…"));
});

test("excerptLine: vazio/não-string → null (linha não renderizada)", () => {
  assert.equal(excerptLine(""), null);
  assert.equal(excerptLine("   "), null);
  assert.equal(excerptLine(null), null);
  assert.equal(excerptLine(42), null);
});

/* ================= safeNewsUrl ================= */

test("safeNewsUrl: só http(s) chega ao href", () => {
  assert.equal(safeNewsUrl("https://exemplo.com/a"), "https://exemplo.com/a");
  assert.equal(safeNewsUrl("http://exemplo.com/a"), "http://exemplo.com/a");
});

test("safeNewsUrl: javascript:, relativos, vazios e não-strings → null", () => {
  assert.equal(safeNewsUrl("javascript:alert(1)"), null);
  assert.equal(safeNewsUrl("/relativo"), null);
  assert.equal(safeNewsUrl(""), null);
  assert.equal(safeNewsUrl(null), null);
  assert.equal(safeNewsUrl(123), null);
  assert.equal(safeNewsUrl("não é url"), null);
});

/* ================= buildNewsItems ================= */

const payload = {
  source: "rss",
  fetchedAt: "2026-11-06T18:00:00-03:00",
  timezone: "America/Fortaleza",
  stale: false,
  items: [
    {
      id: "a1",
      title: "Título da notícia",
      summary: "Resumo do feed.",
      source: "Fonte Exemplo",
      category: ["tech", "dev"],
      url: "https://exemplo.com/noticia",
      publishedAt: "2026-11-06T17:30:00.000Z",
    },
    {
      id: "a2",
      title: "Segunda",
      summary: null,
      source: "Outra Fonte",
      category: ["ai"],
      url: null,
      publishedAt: null,
    },
  ],
  sources: [
    { id: "s1", name: "Fonte Exemplo", ok: true, itemCount: 1 },
    { id: "s2", name: "Caída", ok: false, itemCount: 0 },
    { id: "s3", name: "Também caída", ok: false, itemCount: 0 },
  ],
  counts: { total: 2, filtered: 2 },
};

test("buildNewsItems: payload completo vira view-model com link, resumo e datas", () => {
  const now = Date.parse("2026-11-06T17:40:00.000Z");
  const items = buildNewsItems(payload, NEWS_CARD_ITEMS, now);
  assert.equal(items.length, 2);
  const [first, second] = items;
  assert.equal(first.id, "a1");
  assert.equal(first.title, "Título da notícia");
  assert.equal(first.summary, "Resumo do feed.");
  assert.equal(first.source, "Fonte Exemplo");
  assert.equal(first.categoryLabel, "DEV");
  assert.equal(first.url, "https://exemplo.com/noticia");
  assert.equal(first.relative, "há 10 min");
  assert.match(first.dateLabel, /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
  assert.equal(second.url, null); /* link nulo permanece nulo */
  assert.equal(second.publishedAt, null);
  assert.equal(second.relative, "—");
  assert.equal(second.dateLabel, "—");
  assert.equal(second.summary, null);
});

test("buildNewsItems: respeita o limite (5) e nunca inventa campos", () => {
  const many = { items: Array.from({ length: 8 }, (_, i) => ({ id: `i${i}` })) };
  const items = buildNewsItems(many);
  assert.equal(items.length, 5);
  for (const item of items) {
    assert.equal(item.title, "Sem título");
    assert.equal(item.source, "Fonte não identificada");
    assert.equal(item.summary, null);
    assert.equal(item.url, null);
    assert.equal(item.categoryLabel, null);
    assert.equal(item.relative, "—");
    assert.equal(item.dateLabel, "—");
  }
});

test("buildNewsItems: payload nulo/itens não-array → lista vazia", () => {
  assert.deepEqual(buildNewsItems(null), []);
  assert.deepEqual(buildNewsItems({ items: "x" }), []);
});

test("buildNewsItems: item sem id ganha id estável por posição", () => {
  const items = buildNewsItems({ items: [{ title: "Só título" }, { title: "Outro" }] });
  assert.equal(items[0].id, "sem-id-0");
  assert.equal(items[1].id, "sem-id-1");
});

test("buildNewsItems: URL não-http é descartada (última barreira no cliente)", () => {
  const items = buildNewsItems({
    items: [{ id: "x", title: "T", url: "javascript:alert(1)" }],
  });
  assert.equal(items[0].url, null);
});

/* ================= sourcesWarning ================= */

test("sourcesWarning: fontes caídas geram 'N de M fontes indisponíveis'", () => {
  assert.equal(sourcesWarning(payload), "2 de 3 fontes indisponíveis nesta atualização.");
});

test("sourcesWarning: sem fontes caídas, sem lista ou sem payload → null", () => {
  assert.equal(sourcesWarning({ sources: [{ id: "s", ok: true }] }), null);
  assert.equal(sourcesWarning({}), null);
  assert.equal(sourcesWarning(null), null);
});

/* ================= newsStatusBadge ================= */

test("newsStatusBadge: espelha o badge do clima (loading/erro/stale/ok)", () => {
  assert.equal(newsStatusBadge(undefined), undefined);
  assert.equal(newsStatusBadge(null), undefined);
  assert.equal(newsStatusBadge({ phase: "loading", refreshing: false, data: null }), "carregando");
  assert.equal(newsStatusBadge({ phase: "ready", refreshing: true, data: payload }), "atualizando…");
  assert.equal(newsStatusBadge({ phase: "error", refreshing: false, data: null, error: { code: "X" } }), "erro");
  assert.equal(newsStatusBadge({ phase: "ready", refreshing: false, data: { ...payload, stale: true } }), "desatualizado");
  assert.equal(newsStatusBadge({ phase: "ready", refreshing: false, data: payload }), "atualizado");
});
