import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Writable } from "node:stream";

import {
  handleBriefingTranslate,
  buildTranslateMessages,
  parseTranslation,
} from "../src/routes/briefing.js";
import { OpenRouterError } from "../src/services/providers/openrouter.js";

/**
 * Testes do POST /api/briefing/translate — Correção 3 (etapa 4 em pt-BR).
 * 100% offline: routeChat injetado (FakeReq/FakeRes), sem OpenRouter real.
 *
 * Cobre: prompt de preservação (nomes próprios/fatos), parsing robusto da
 * resposta, erros do provedor → 503 com código estável, resposta inválida →
 * 502, validação de payload, método, corpo grande e aborto do cliente.
 */

/* ------------------------------ harness -------------------------------- */

class FakeReq extends EventEmitter {
  constructor(method, body) {
    super();
    this.method = method;
    this.payload =
      typeof body === "string" ? body : body === undefined ? "" : JSON.stringify(body);
    this.destroyed = false;
  }
  send() {
    if (this.payload) this.emit("data", Buffer.from(this.payload));
    this.emit("end");
  }
  destroy() {
    this.destroyed = true;
  }
}

class FakeRes extends Writable {
  constructor() {
    super();
    this.statusCode = null;
    this.headers = null;
    this.chunks = [];
  }
  writeHead(status, headers) {
    this.statusCode = status;
    this.headers = headers;
    return this;
  }
  _write(chunk, _enc, cb) {
    this.chunks.push(Buffer.from(chunk));
    cb();
  }
  get body() {
    return Buffer.concat(this.chunks).toString("utf8");
  }
  json() {
    return this.body ? JSON.parse(this.body) : null;
  }
}

/** Executa o handler e devolve {res, body, errorCode}. */
async function call(method, body, deps) {
  const req = new FakeReq(method, body);
  const res = new FakeRes();
  const done = handleBriefingTranslate(req, res, deps);
  queueMicrotask(() => req.send());
  await done;
  return {
    res,
    status: res.statusCode,
    body: res.body,
    json: res.json(),
    errorCode: res.json()?.error?.code ?? null,
  };
}

/** routeChat falso: registra os argumentos e emite `deltas` (ou falha). */
function fakeRouteChat({ deltas = [], error = null } = {}) {
  const capture = { args: null };
  capture.run = async (args) => {
    capture.args = args;
    if (error) throw error;
    for (const content of deltas) args.onData({ type: "delta", content });
    args.onData({ type: "done", metrics: { provider: "openrouter" } });
    return { provider: "openrouter", model: "fake-model", usage: null };
  };
  return capture;
}

const VALID_BODY = {
  title: "New AI chip promises 45% better efficiency",
  summary: "The processor ships in March 2027 and costs $199.",
  source: "Ars Technica",
};

/* --------------------------- buildTranslateMessages -------------------- */

test("prompt: exige preservação de nomes próprios, fonte e fatos", () => {
  const messages = buildTranslateMessages(VALID_BODY);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, "system");
  assert.equal(messages[1].role, "user");

  const system = messages[0].content;
  assert.match(system, /NÃO traduza nomes próprios/);
  assert.match(system, /Ars Technica/, "o exemplo da fonte precisa estar no prompt");
  assert.match(system, /Preserve exatamente números, datas, percentuais/);
  assert.match(system, /não invente, não omita/);
  assert.match(system, /APENAS com um objeto JSON/, "resposta precisa ser JSON parseável");

  // O payload do usuário carrega título, resumo e a FONTE para o modelo.
  const payload = JSON.parse(messages[1].content);
  assert.equal(payload.title, VALID_BODY.title);
  assert.equal(payload.summary, VALID_BODY.summary);
  assert.equal(payload.source, "Ars Technica");
});

/* ------------------------------ parseTranslation ------------------------ */

test("parseTranslation: aceita JSON puro, cercado por ``` e com prosa", () => {
  const expected = { title: "Título em pt-BR", summary: "Resumo em pt-BR." };
  const plain = JSON.stringify(expected);
  for (const raw of [
    plain,
    `\`\`\`json\n${plain}\n\`\`\``,
    `Claro! Aqui está: ${plain}`,
    `  ${plain}  `,
  ]) {
    assert.deepEqual(parseTranslation(raw), expected, `raw=${raw}`);
  }
});

test("parseTranslation: resumo ausente/null vira string vazia", () => {
  assert.deepEqual(parseTranslation('{"title":"Só título","summary":null}'), {
    title: "Só título",
    summary: "",
  });
  assert.deepEqual(parseTranslation('{"title":"Só título"}'), {
    title: "Só título",
    summary: "",
  });
});

test("parseTranslation: respostas inutilizáveis → null (nunca lança)", () => {
  for (const raw of [
    null,
    undefined,
    42,
    "",
    "sem json nenhum",
    '{"summary":"sem título"}',
    "{}",
    '{"title":"   "}',
    "{json quebrado",
    "[1,2,3]",
  ]) {
    assert.equal(parseTranslation(raw), null, `raw=${String(raw)}`);
  }
});

/* ------------------------------ handler HTTP ---------------------------- */

test("POST válido → 200 com título/resumo traduzidos e modelo", async () => {
  const fake = fakeRouteChat({
    deltas: ['{"title": "Novo chip', ' de IA promete 45% mais eficiência", "summary": "Chega em março de 2027."}'],
  });
  const out = await call("POST", VALID_BODY, { routeChat: fake.run });

  assert.equal(out.status, 200);
  assert.equal(out.json.ok, true);
  assert.equal(out.json.title, "Novo chip de IA promete 45% mais eficiência");
  assert.equal(out.json.summary, "Chega em março de 2027.");
  assert.equal(out.json.model, "fake-model");

  // A geração é curta e FIEL (temperature baixa) — perfil próprio.
  assert.equal(fake.args.generation.profile, "translate");
  assert.equal(fake.args.generation.temperature, 0.2);
  assert.ok(fake.args.generation.numPredict >= 400, "precisa caber título+resumo");
  assert.ok(fake.args.signal instanceof AbortSignal, "cancelamento deve ser repassado");
});

test("POST válido com resposta cercada por ```json → 200", async () => {
  const fake = fakeRouteChat({
    deltas: ['```json\n{"title": "Título traduzido", "summary": "Resumo."}\n```'],
  });
  const out = await call("POST", VALID_BODY, { routeChat: fake.run });
  assert.equal(out.status, 200);
  assert.equal(out.json.title, "Título traduzido");
});

test("resposta do modelo sem JSON utilizável → 502 TRANSLATE_INVALID", async () => {
  const fake = fakeRouteChat({ deltas: ["Desculpe, não posso traduzir isso hoje."] });
  const out = await call("POST", VALID_BODY, { routeChat: fake.run });
  assert.equal(out.status, 502);
  assert.equal(out.errorCode, "TRANSLATE_INVALID");
});

test("falha do provedor → 503 com código estável e mensagem em pt-BR", async () => {
  const fake = fakeRouteChat({
    error: new OpenRouterError("OPENROUTER_TIMEOUT", "Tempo esgotado ao conectar ao OpenRouter."),
  });
  const out = await call("POST", VALID_BODY, { routeChat: fake.run });
  assert.equal(out.status, 503);
  assert.equal(out.errorCode, "OPENROUTER_TIMEOUT");
  assert.match(out.json.error.message, /demorou demais/);
  assert.ok(!out.body.includes("sk-"), "nunca vazar credencial");
});

test("código de erro desconhecido → 503 com mensagem genérica em pt-BR", async () => {
  const fake = fakeRouteChat({ error: new Error("algo inesperado") });
  const out = await call("POST", VALID_BODY, { routeChat: fake.run });
  assert.equal(out.status, 503);
  assert.equal(out.errorCode, "TRANSLATE_FAILED");
  assert.match(out.json.error.message, /Não foi possível traduzir/);
});

test("AbortError (cliente desistiu) → nenhuma resposta escrita, sem exceção", async () => {
  const abortError = new Error("Aborted");
  abortError.name = "AbortError";
  const fake = fakeRouteChat({ error: abortError });
  const out = await call("POST", VALID_BODY, { routeChat: fake.run });
  assert.equal(out.status, null, "conexão já encerrada não recebe resposta");
  assert.equal(out.body, "");
});

test("desconexão do cliente ABORTA a chamada ao provedor", async () => {
  let sawAbort = false;
  const routeChat = ({ signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => {
        sawAbort = true;
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
      });
    });

  const req = new FakeReq("POST", VALID_BODY);
  const res = new FakeRes();
  const done = handleBriefingTranslate(req, res, { routeChat });
  queueMicrotask(() => {
    req.send();
    // microtasks (leitura+validação) rodam antes do macrotask abaixo
    setImmediate(() => res.emit("close"));
  });
  await done;

  assert.equal(sawAbort, true, "o upstream precisa ser cancelado");
  assert.equal(res.statusCode, null);
});

test("sem title → 400 INVALID_PAYLOAD (nunca chama o provedor)", async () => {
  let called = false;
  const fake = fakeRouteChat();
  const wrapped = async (args) => {
    called = true;
    return fake.run(args);
  };
  for (const body of [
    { summary: "só resumo" },
    { title: "   " },
    { title: 123 },
    {},
    undefined,
  ]) {
    const out = await call("POST", body, { routeChat: wrapped });
    assert.equal(out.status, 400, `body=${JSON.stringify(body)}`);
    assert.equal(out.errorCode, "INVALID_PAYLOAD");
  }
  assert.equal(called, false, "provedor não pode ser chamado sem título");
});

test("método diferente de POST → 405", async () => {
  for (const method of ["GET", "PUT", "DELETE"]) {
    const out = await call(method, undefined, { routeChat: fakeRouteChat().run });
    assert.equal(out.status, 405, method);
    assert.equal(out.errorCode, "METHOD_NOT_ALLOWED");
  }
});

test("corpo não-JSON → 400 INVALID_JSON", async () => {
  const out = await call("POST", "isso não é json {{", { routeChat: fakeRouteChat().run });
  assert.equal(out.status, 400);
  assert.equal(out.errorCode, "INVALID_JSON");
});

test("corpo grande demais → 413 PAYLOAD_TOO_LARGE", async () => {
  const huge = JSON.stringify({ title: "x".repeat(40 * 1024) });
  const out = await call("POST", huge, { routeChat: fakeRouteChat().run });
  assert.equal(out.status, 413);
  assert.equal(out.errorCode, "PAYLOAD_TOO_LARGE");
});
