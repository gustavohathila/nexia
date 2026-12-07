import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "../src/config.js";
import { openDb, closeDb } from "../src/services/agenda/db.js";
import { resetPendingOps, createPending, getPending } from "../src/services/pending.js";
import { handleAgenda } from "../src/routes/agenda.js";
import * as store from "../src/services/agenda/store.js";

/**
 * Testes HTTP da agenda interna — Fase 6.
 * 100% offline: SQLite temporário, FakeReq/FakeRes, sem rede.
 *
 * Cobre: status, listagem, detalhe, preparo (sem escrita), confirmação
 * (uso único), expiração, cancelamento, 404/409 e params congelados.
 */

let TMP_DIR = null;
let savedDbFile = null;

const NOW = Date.UTC(2026, 10, 10, 15, 0, 0);
const TOMORROW = "2026-11-11";

before(() => {
  savedDbFile = config.agenda.dbFile;
  TMP_DIR = mkdtempSync(path.join(os.tmpdir(), "jarvis-agenda-routes-"));
  config.agenda.dbFile = path.join(TMP_DIR, "agenda.db");
  openDb(config.agenda.dbFile);
});

after(() => {
  closeDb();
  config.agenda.dbFile = savedDbFile;
  if (TMP_DIR) rmSync(TMP_DIR, { recursive: true, force: true });
});

beforeEach(() => {
  openDb().exec("DELETE FROM events;");
  resetPendingOps();
});

// ---------------------------------------------------------------------------
// Harness HTTP (mesmo padrão do chat.test.js)
// ---------------------------------------------------------------------------

class FakeReq extends EventEmitter {
  constructor(method) {
    super();
    this.method = method;
    this.destroyed = false;
  }
  destroy() {
    this.destroyed = true;
  }
}

class FakeRes {
  constructor() {
    this.statusCode = null;
    this.headers = null;
    this.body = "";
    this.writableEnded = false;
  }
  writeHead(status, headers) {
    this.statusCode = status;
    this.headers = headers;
  }
  write(chunk) {
    this.body += chunk;
    return true;
  }
  end(chunk) {
    if (chunk) this.body += chunk;
    this.writableEnded = true;
  }
  json() {
    return JSON.parse(this.body);
  }
}

async function call(method, urlPath, body) {
  const req = new FakeReq(method);
  const res = new FakeRes();
  const url = new URL(urlPath, "http://localhost");
  const promise = handleAgenda(req, res, url);
  if (body !== undefined) {
    queueMicrotask(() => {
      req.emit("data", Buffer.from(JSON.stringify(body)));
      req.emit("end");
    });
  }
  await promise;
  return res;
}

function createEvent(overrides = {}) {
  return store.createEvent(
    {
      title: "Reunião de planejamento",
      day: TOMORROW,
      startTime: "14:00",
      endTime: "15:00",
      ...overrides,
    },
    { now: NOW }
  ).event;
}

const CREATE_PARAMS = {
  title: "Dentista",
  day: TOMORROW,
  allDay: false,
  startTime: "10:00",
  endTime: "11:00",
  category: "saude",
  priority: "alta",
  status: "pendente",
};

// ---------------------------------------------------------------------------
// Estado e leituras
// ---------------------------------------------------------------------------

test("GET /status → habilitado, caminho do banco, ações e estatísticas", async () => {
  const res = await call("GET", "/api/agenda/status");
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.enabled, true);
  assert.equal(body.timezone, "America/Fortaleza");
  assert.ok(body.storage.file.includes("agenda.db"), "mostra onde está o backup");
  assert.deepEqual(
    body.actions,
    ["agenda.create_event", "agenda.update_event", "agenda.delete_event", "agenda.set_status"]
  );
  assert.ok(Array.isArray(body.categories));
  assert.ok(body.stats && typeof body.stats.pending === "number");
  // Nenhum segredo na resposta.
  assert.ok(!JSON.stringify(body).includes("apiKey"));
});

test("GET /stats → contagens", async () => {
  createEvent();
  const res = await call("GET", "/api/agenda/stats");
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.pending, 1);
  assert.equal(body.done, 0);
});

test("GET /events?period=... e busca q → lista filtrada", async () => {
  createEvent({ title: "Reunião com João" });
  createEvent({ title: "Consulta ao médico", startTime: "16:00", endTime: "17:00" });

  const all = await call("GET", `/api/agenda/events?from=${TOMORROW}&to=${TOMORROW}`);
  assert.equal(all.statusCode, 200);
  assert.equal(all.json().count, 2);

  const search = await call("GET", "/api/agenda/events?q=consulta");
  assert.equal(search.json().count, 1);
  assert.equal(search.json().events[0].title, "Consulta ao médico");

  const byStatus = await call("GET", "/api/agenda/events?status=pendente");
  assert.equal(byStatus.json().count, 2);
});

test("GET /events/:id → detalhe; id desconhecido → 404; id inválido → 400", async () => {
  const event = createEvent();

  const ok = await call("GET", `/api/agenda/events/${event.id}`);
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().event.id, event.id);

  const missing = await call("GET", "/api/agenda/events/nao-existe");
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error.code, "AGENDA_NOT_FOUND");

  const invalid = await call("GET", "/api/agenda/events/abc%20def");
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().error.code, "AGENDA_BAD_REQUEST");
});

// ---------------------------------------------------------------------------
// Preparação: valida e monta o card, SEM escrever nada
// ---------------------------------------------------------------------------

test("POST /operations (create) → 201 pendente; banco permanece vazio", async () => {
  const res = await call("POST", "/api/agenda/operations", {
    action: "agenda.create_event",
    params: CREATE_PARAMS,
  });
  assert.equal(res.statusCode, 201);
  const { operation } = res.json();
  assert.equal(operation.status, "pending");
  assert.equal(operation.service, "agenda");
  assert.equal(operation.action, "agenda.create_event");
  assert.ok(operation.details.some((d) => d.label === "Título" && d.value === "Dentista"));
  // GARANTIA: o preparo não escreve.
  assert.equal(store.listEvents({}, { now: NOW }).length, 0);
});

test("POST /operations → ação desconhecida 400; params ausentes 400; dados ruins 400", async () => {
  const unknown = await call("POST", "/api/agenda/operations", {
    action: "agenda.hack_database",
    params: {},
  });
  assert.equal(unknown.statusCode, 400);
  assert.equal(unknown.json().error.code, "AGENDA_BAD_REQUEST");

  const noParams = await call("POST", "/api/agenda/operations", {
    action: "agenda.create_event",
  });
  assert.equal(noParams.statusCode, 400);

  const badDay = await call("POST", "/api/agenda/operations", {
    action: "agenda.create_event",
    params: { ...CREATE_PARAMS, day: "2026-02-31" },
  });
  assert.equal(badDay.statusCode, 400);
  assert.equal(store.listEvents({}, { now: NOW }).length, 0, "nada escrito em erro");
});

test("POST /operations (delete) com id inexistente → ainda prepara (id validado só na forma)", async () => {
  const res = await call("POST", "/api/agenda/operations", {
    action: "agenda.delete_event",
    params: { eventId: "id-que-nao-existe" },
  });
  // A forma é válida; a existência é checada na execução (evita oracle de ids).
  assert.equal(res.statusCode, 201);
  assert.equal(store.listEvents({}, { now: NOW }).length, 0);
});

// ---------------------------------------------------------------------------
// Confirmação: PONTO ÚNICO de escrita, uso único
// ---------------------------------------------------------------------------

test("POST /pending/:id/confirm → escreve; 2ª confirmação → 409 CONSUMED", async () => {
  const prepared = await call("POST", "/api/agenda/operations", {
    action: "agenda.create_event",
    params: CREATE_PARAMS,
  });
  const id = prepared.json().operation.id;

  const first = await call("POST", `/api/agenda/pending/${id}/confirm`);
  assert.equal(first.statusCode, 200);
  const op1 = first.json().operation;
  assert.equal(op1.status, "done");
  assert.ok(op1.result.eventId, "resultado devolve o id criado");
  assert.equal(op1.result.title, "Dentista");

  // Escrita aconteceu SÓ agora.
  const events = store.listEvents({}, { now: NOW });
  assert.equal(events.length, 1);
  assert.equal(events[0].title, "Dentista");

  const second = await call("POST", `/api/agenda/pending/${id}/confirm`);
  assert.equal(second.statusCode, 409);
  assert.equal(second.json().error.code, "OPERATION_CONSUMED");
  assert.equal(store.listEvents({}, { now: NOW }).length, 1, "nunca duplica");
});

test("POST /pending/:id/confirm → id inexistente 404; expirada 409 EXPIRED", async () => {
  const missing = await call("POST", "/api/agenda/pending/sem-tal/confirm");
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error.code, "OPERATION_NOT_FOUND");

  // Pendente já vencida (TTL vencido).
  const op = createPending({
    service: "agenda",
    action: "agenda.create_event",
    params: CREATE_PARAMS,
    title: "Criar compromisso",
    details: [],
  });
  const record = getPending(op.id);
  assert.equal(record.status, "pending");
  // Força expiração manipulando o TTL da config ANTES de outra criação.
  const savedTtl = config.agenda.pendingTtlMs;
  config.agenda.pendingTtlMs = -1;
  resetPendingOps();
  const expired = createPending({
    service: "agenda",
    action: "agenda.create_event",
    params: CREATE_PARAMS,
    title: "Criar compromisso",
    details: [],
  });
  config.agenda.pendingTtlMs = savedTtl;

  const res = await call("POST", `/api/agenda/pending/${expired.id}/confirm`);
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().error.code, "OPERATION_EXPIRED");
  assert.equal(store.listEvents({}, { now: NOW }).length, 0, "expirada não escreve");
});

test("confirmação de delete → remove; confirmar de novo → 404/409 sem efeito", async () => {
  const event = createEvent({ title: "Reunião temporária" });
  const prepared = await call("POST", "/api/agenda/operations", {
    action: "agenda.delete_event",
    params: { eventId: event.id },
  });
  const id = prepared.json().operation.id;

  const first = await call("POST", `/api/agenda/pending/${id}/confirm`);
  assert.equal(first.statusCode, 200);
  assert.equal(first.json().operation.status, "done");
  assert.equal(store.getEvent(event.id, { now: NOW }), null, "excluído de verdade");

  const again = await call("POST", `/api/agenda/pending/${id}/confirm`);
  assert.equal(again.statusCode, 409);
  assert.equal(again.json().error.code, "OPERATION_CONSUMED");
});

test("confirmação com params congelados → frontend só envia o id", async () => {
  const prepared = await call("POST", "/api/agenda/operations", {
    action: "agenda.create_event",
    params: CREATE_PARAMS,
  });
  const id = prepared.json().operation.id;

  // Tentativa de adulterar: body extra na confirmação é IGNORADO.
  const res = await call("POST", `/api/agenda/pending/${id}/confirm`, {
    params: { title: "Adulterado", day: "2099-01-01" },
  });
  assert.equal(res.statusCode, 200);
  const events = store.listEvents({}, { now: NOW });
  assert.equal(events.length, 1);
  assert.equal(events[0].title, "Dentista", "prevalece o params congelado no backend");
  assert.equal(events[0].day, TOMORROW);
});

test("falha na execução → operação failed com código estável (sem segredo)", async () => {
  // Prepara delete de um evento e o remove por fora antes de confirmar.
  const event = createEvent();
  const prepared = await call("POST", "/api/agenda/operations", {
    action: "agenda.delete_event",
    params: { eventId: event.id },
  });
  const id = prepared.json().operation.id;
  store.deleteEvent(event.id, { now: NOW });

  const res = await call("POST", `/api/agenda/pending/${id}/confirm`);
  assert.equal(res.statusCode, 404);
  assert.equal(res.json().error.code, "AGENDA_NOT_FOUND");
  assert.equal(res.json().operation.status, "failed");
});

// ---------------------------------------------------------------------------
// Cancelamento
// ---------------------------------------------------------------------------

test("POST /pending/:id/cancel → cancelada; depois confirmar → 409", async () => {
  const prepared = await call("POST", "/api/agenda/operations", {
    action: "agenda.create_event",
    params: CREATE_PARAMS,
  });
  const id = prepared.json().operation.id;

  const cancelled = await call("POST", `/api/agenda/pending/${id}/cancel`);
  assert.equal(cancelled.statusCode, 200);
  assert.equal(cancelled.json().operation.status, "cancelled");

  const confirm = await call("POST", `/api/agenda/pending/${id}/confirm`);
  assert.equal(confirm.statusCode, 409);
  assert.equal(store.listEvents({}, { now: NOW }).length, 0, "cancelada não escreve");

  const again = await call("POST", `/api/agenda/pending/${id}/cancel`);
  assert.equal(again.statusCode, 409);
});

test("GET /pending e /pending/:id → fila pública sem params crus", async () => {
  const prepared = await call("POST", "/api/agenda/operations", {
    action: "agenda.create_event",
    params: CREATE_PARAMS,
  });
  const id = prepared.json().operation.id;

  const list = await call("GET", "/api/agenda/pending");
  assert.equal(list.statusCode, 200);
  assert.equal(list.json().operations.length, 1);
  // A fila pública NUNCA inclui params (o frontend confirma só por id).
  assert.ok(!("params" in list.json().operations[0]));

  const one = await call("GET", `/api/agenda/pending/${id}`);
  assert.equal(one.statusCode, 200);
  assert.equal(one.json().operation.id, id);

  const missing = await call("GET", "/api/agenda/pending/desconhecida");
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error.code, "OPERATION_NOT_FOUND");
});

// ---------------------------------------------------------------------------
// Rota inexistente
// ---------------------------------------------------------------------------

test("rota desconhecida → 404 NOT_FOUND", async () => {
  const res = await call("GET", "/api/agenda/coisa-estranha");
  assert.equal(res.statusCode, 404);
  assert.equal(res.json().error.code, "NOT_FOUND");
});
