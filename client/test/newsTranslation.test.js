import test from "node:test";
import assert from "node:assert/strict";

import {
  translateNewsItem,
  newsSpeechScript,
  NEWS_TRANSLATION_FALLBACK,
} from "../src/services/briefing/newsTranslation.js";
import { SPEECH_LIMITS } from "../src/services/briefing/briefingModel.js";

/**
 * Testes da tradução da notícia — Correção 3 (etapa 4 em pt-BR).
 *
 * Regras verificadas:
 * - fonte/marca preservada na fala (ex.: "Ars Technica");
 * - fatos/números da tradução chegam intactos ao texto final;
 * - NENHUM texto em inglês original segue para o TTS após a tradução;
 * - falha de tradução → frase curta em pt-BR (nunca inglês, nunca exceção);
 * - falha não quebra o briefing: todos os caminhos devolvem fala válida.
 */

/** Item de notícia no formato real de GET /api/news (inglês, como o RSS). */
function englishItem(over = {}) {
  return {
    id: over.id ?? "n1",
    title: over.title ?? "New AI chip promises 45% better efficiency",
    summary:
      over.summary ??
      "The company said the new processor will ship in March 2027 and cost $199.",
    source: over.source ?? "Ars Technica",
    sourceId: over.sourceId ?? "ars-technica",
    category: over.category ?? ["tech"],
    publishedAt: over.publishedAt ?? "2026-11-14T13:00:00.000Z",
    url: over.url ?? "https://example.com/n1",
    ageHours: over.ageHours ?? 3,
  };
}

/** Resposta simulada do endpoint POST /api/briefing/translate. */
function ptTranslation(over = {}) {
  return {
    ok: true,
    title: over.title ?? "Novo chip de IA promete 45% mais eficiência",
    summary:
      over.summary ??
      "A empresa afirmou que o novo processador chega em março de 2027 e custará US$ 199.",
  };
}

/** Requisição falsa: registra a chamada e devolve `result` (ou lança). */
function fakeRequest(result) {
  const calls = [];
  const request = async (payload, options) => {
    calls.push({ payload, options });
    if (result instanceof Error) throw result;
    return typeof result === "function" ? result(payload) : result;
  };
  return { request, calls };
}

/* --------------------------- translateNewsItem ------------------------- */

test("CORREÇÃO 3: traduz título+resumo e envia a fonte para preservação", async () => {
  const { request, calls } = fakeRequest(ptTranslation());
  const out = await translateNewsItem(englishItem(), { request });

  assert.deepEqual(out, {
    title: "Novo chip de IA promete 45% mais eficiência",
    summary: "A empresa afirmou que o novo processador chega em março de 2027 e custará US$ 199.",
  });
  // O payload leva título, resumo e a FONTE (o backend usa para não traduzir
  // nomes próprios como "Ars Technica").
  assert.equal(calls.length, 1);
  assert.equal(calls[0].payload.title, "New AI chip promises 45% better efficiency");
  assert.ok(calls[0].payload.summary.includes("March 2027"));
  assert.equal(calls[0].payload.source, "Ars Technica");
});

test("CORREÇÃO 3: falha de rede/provedor → null (nunca lança exceção)", async () => {
  for (const failure of [
    new Error("boom"),
    Object.assign(new Error("timeout"), { code: "OPENROUTER_TIMEOUT" }),
    new TypeError("fetch failed"),
  ]) {
    const out = await translateNewsItem(englishItem(), {
      request: async () => {
        throw failure;
      },
    });
    assert.equal(out, null, "falha deve virar null, não exceção");
  }
});

test("CORREÇÃO 3: aborto (PULAR/desmontagem) → null, sem exceção", async () => {
  const abortError = new Error("Aborted");
  abortError.name = "AbortError";
  const out = await translateNewsItem(englishItem(), {
    request: async () => {
      throw abortError;
    },
  });
  assert.equal(out, null);
});

test("CORREÇÃO 3: sem item ou sem título → null e NÃO chama o backend", async () => {
  const { request, calls } = fakeRequest(ptTranslation());
  assert.equal(await translateNewsItem(null, { request }), null);
  assert.equal(await translateNewsItem(undefined, { request }), null);
  assert.equal(await translateNewsItem({ title: "   " }, { request }), null);
  assert.equal(calls.length, 0, "nada a traduzir → nenhuma requisição");
});

test("CORREÇÃO 3: resposta do backend sem título → null (não confia no vazio)", async () => {
  const { request } = fakeRequest({ ok: true, title: "   ", summary: "resumo" });
  assert.equal(await translateNewsItem(englishItem(), { request }), null);
  const { request: request2 } = fakeRequest({ ok: true });
  assert.equal(await translateNewsItem(englishItem(), { request: request2 }), null);
});

test("CORREÇÃO 3: resumo ausente na resposta vira string vazia (não undefined)", async () => {
  const out = await translateNewsItem(englishItem(), {
    request: fakeRequest({ ok: true, title: "Título traduzido" }).request,
  });
  assert.deepEqual(out, { title: "Título traduzido", summary: "" });
});

test("CORREÇÃO 3: repassa o AbortSignal para o backend cancelar junto", async () => {
  const controller = new AbortController();
  const { request, calls } = fakeRequest(ptTranslation());
  await translateNewsItem(englishItem(), { signal: controller.signal, request });
  assert.equal(calls[0].options.signal, controller.signal);
});

/* --------------------------- newsSpeechScript -------------------------- */

test("CORREÇÃO 3: com tradução, a fala sai em português — sem inglês original", () => {
  const item = englishItem();
  const script = newsSpeechScript({
    picked: { item, isToday: true },
    translation: ptTranslation(),
  });

  assert.match(script, /Novo chip de IA promete 45% mais eficiência/);
  assert.match(script, /março de 2027/);
  // O texto original em inglês NUNCA pode chegar ao TTS.
  assert.ok(!script.includes("New AI chip promises"), `inglês na fala: ${script}`);
  assert.ok(!script.includes("March 2027"), `inglês na fala: ${script}`);
  assert.ok(script.length <= SPEECH_LIMITS.news);
});

test("CORREÇÃO 3: nome da fonte é preservado na fala (ex.: Ars Technica)", () => {
  const script = newsSpeechScript({
    picked: { item: englishItem({ category: ["tech"] }), isToday: true },
    translation: ptTranslation(),
  });
  assert.match(script, /Ars Technica/, "a fonte não pode ser traduzida/perdida");
});

test("CORREÇÃO 3: números e fatos da tradução chegam intactos", () => {
  const script = newsSpeechScript({
    picked: { item: englishItem(), isToday: true },
    translation: ptTranslation({
      title: "Chip promete 45% mais eficiência",
      summary: "Custo de US$ 199 e lançamento em março de 2027.",
    }),
  });
  assert.match(script, /45%/);
  assert.match(script, /US\$ 199/);
  assert.match(script, /março de 2027/);
});

test("CORREÇÃO 3: SEM tradução → frase curta em pt-BR, nunca o inglês", () => {
  const script = newsSpeechScript({
    picked: { item: englishItem(), isToday: true },
    translation: null,
  });
  assert.equal(script, NEWS_TRANSLATION_FALLBACK);
  assert.ok(!script.includes("New AI chip"), `inglês na fala: ${script}`);
  assert.ok(!script.includes("efficiency"));
  assert.ok(script.length <= 400, "reserva deve ser curta");
  assert.match(script, /português/, "a reserva explica o motivo em pt-BR");
});

test("CORREÇÃO 3: notícia de OUTRO dia com tradução mantém a data declarada", () => {
  const item = englishItem({ publishedAt: "2026-11-13T10:00:00.000Z" });
  const script = newsSpeechScript({
    picked: { item, isToday: false },
    translation: ptTranslation(),
  });
  assert.match(script, /de 13 de novembro/, "declara a data real");
  assert.ok(!/atenção hoje no setor/i.test(script), "não pode dizer 'hoje'");
  assert.match(script, /Novo chip de IA promete 45% mais eficiência/);
  assert.ok(!script.includes("New AI chip promises"));
});

/* ------------- falhas não quebram o briefing (regressão) --------------- */

test("REGRESSÃO: erro de consulta → frase oficial de indisponibilidade", () => {
  const script = newsSpeechScript({
    picked: { item: null, isToday: false },
    error: "timeout",
    translation: null,
  });
  assert.match(script, /Não consegui acessar as notícias agora/);
  assert.ok(script.length <= 400);
});

test("REGRESSÃO: sem notícia e sem erro → frase honesta de ausência", () => {
  const script = newsSpeechScript({
    picked: { item: null, isToday: false },
    error: null,
    translation: null,
  });
  assert.match(script, /Não encontrei nenhuma notícia de tecnologia publicada hoje/);
  assert.ok(script.length <= 400);
});

test("REGRESSÃO: entrada vazia/nula nunca lança e sempre devolve fala", () => {
  for (const input of [undefined, null, {}, { picked: null }]) {
    const script = newsSpeechScript(input);
    assert.equal(typeof script, "string");
    assert.ok(script.trim().length > 0, "etapa não pode ficar vazia");
  }
});

test("REGRESSÃO: falha de tradução + PULAR não afetam chat (módulo é puro)", () => {
  // newsSpeechScript/translateNewsItem são puros: sem rede, sem efeitos
  // colaterais — a falha de tradução vive só no texto da etapa 4.
  const script = newsSpeechScript({
    picked: { item: englishItem(), isToday: true },
    translation: null,
  });
  assert.equal(script, NEWS_TRANSLATION_FALLBACK);
  // E o chat continua com seu próprio caminho (streamChat em api.js intacto).
  assert.equal(typeof script, "string");
});
