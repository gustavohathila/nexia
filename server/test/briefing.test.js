import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Writable } from "node:stream";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "../src/config.js";
import { handleBriefingMusic, parseRange } from "../src/routes/briefing.js";

/**
 * Testes da rota de música do briefing — Fase 8.
 * 100% offline: arquivo temporário, FakeReq/FakeRes, sem rede.
 *
 * Cobre: não configurado, arquivo ausente, caminho que não é arquivo,
 * stream completo (GET/HEAD), Range (206), Range inválido (416), método
 * não permitido (405) e o parser `parseRange` isolado.
 *
 * O caminho vem SEMPRE de config.briefing.musicFile (valor de .env): os
 * testes apenas trocam essa configuração e a restauram no `after`.
 */

let TMP_DIR = null;
let MUSIC_FILE = null;
let savedMusicFile = null;

const SONG_BYTES = Buffer.from(
  "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
);

before(() => {
  savedMusicFile = config.briefing.musicFile;
  TMP_DIR = mkdtempSync(path.join(os.tmpdir(), "jarvis-briefing-"));
  MUSIC_FILE = path.join(TMP_DIR, "back-in-black.mp3");
  writeFileSync(MUSIC_FILE, SONG_BYTES);
  // Subdiretório para o cenário MUSIC_NOT_A_FILE.
  mkdirSync(path.join(TMP_DIR, "pasta"));
});

after(() => {
  config.briefing.musicFile = savedMusicFile;
  if (TMP_DIR) rmSync(TMP_DIR, { recursive: true, force: true });
});

beforeEach(() => {
  config.briefing.musicFile = MUSIC_FILE;
});

// ---------------------------------------------------------------------------
// Harness HTTP (mesmo padrão de agendaRoutes.test.js, mais suporte a stream)
// ---------------------------------------------------------------------------

class FakeReq extends EventEmitter {
  constructor(method, headers = {}) {
    super();
    this.method = method;
    this.headers = headers;
    this.destroyed = false;
  }
  destroy() {
    this.destroyed = true;
  }
}

/** Writable real: aceita o pipe() do createReadStream. */
class FakeRes extends Writable {
  constructor() {
    super();
    this.statusCode = null;
    this.headers = null;
    this.chunks = [];
    this.destroyed = false;
  }
  writeHead(status, headers) {
    this.statusCode = status;
    this.headers = headers;
  }
  _write(chunk, _enc, cb) {
    this.chunks.push(Buffer.from(chunk));
    cb();
  }
  destroy(err) {
    this.destroyed = true;
    if (err) this.emit("error", err);
  }
  get body() {
    return Buffer.concat(this.chunks).toString("utf8");
  }
  json() {
    return JSON.parse(this.body);
  }
}

/** Executa o handler e espera o fim do escrita/stream. */
function call(method, headers) {
  const req = new FakeReq(method, headers);
  const res = new FakeRes();
  const finished = new Promise((resolve) => res.on("finish", resolve));
  handleBriefingMusic(req, res);
  return { req, res, finished };
}

const errorCode = (res) => res.json()?.error?.code;

// ---------------------------------------------------------------------------
// parseRange (unidade)
// ---------------------------------------------------------------------------

test("parseRange: sem cabeçalho ou vazio → null (responde 200)", () => {
  assert.equal(parseRange(undefined, 100), null);
  assert.equal(parseRange(null, 100), null);
  assert.equal(parseRange("", 100), null);
  assert.equal(parseRange("   ", 100), null);
});

test("parseRange: intervalo explícito respeita o tamanho do arquivo", () => {
  assert.deepEqual(parseRange("bytes=0-9", 100), { start: 0, end: 9 });
  assert.deepEqual(parseRange("bytes=10-", 100), { start: 10, end: 99 });
  // Fim além do arquivo é cortado no último byte.
  assert.deepEqual(parseRange("bytes=90-999", 100), { start: 90, end: 99 });
});

test("parseRange: sufixo ('bytes=-N') pega os últimos N bytes", () => {
  assert.deepEqual(parseRange("bytes=-10", 100), { start: 90, end: 99 });
  // Sufixo maior que o arquivo → arquivo inteiro.
  assert.deepEqual(parseRange("bytes=-500", 100), { start: 0, end: 99 });
});

test("parseRange: malformado ou fora do arquivo → { invalid: true }", () => {
  const cases = [
    "bytes=abc-def",
    "bytes=",
    "bytes=-",
    "bytes=-0",
    "bytes=50-10", // início depois do fim
    "bytes=100-150", // início além do tamanho
    "items=0-10", // unidade errada
    "bytes=0-10,20-30", // múltiplos intervalos não são suportados
  ];
  for (const header of cases) {
    assert.deepEqual(parseRange(header, 100), { invalid: true }, header);
  }
});

// ---------------------------------------------------------------------------
// 404 — música ausente (o protocolo continua normalmente, sem música)
// ---------------------------------------------------------------------------

test("sem BRIEFING_MUSIC_FILE → 404 MUSIC_NOT_CONFIGURED", () => {
  config.briefing.musicFile = "";
  const { res } = call("GET");
  assert.equal(res.statusCode, 404);
  assert.equal(errorCode(res), "MUSIC_NOT_CONFIGURED");
});

test("arquivo inexistente → 404 MUSIC_NOT_FOUND (sem vazar caminho)", () => {
  config.briefing.musicFile = path.join(TMP_DIR, "nao-existe.mp3");
  const { res } = call("GET");
  assert.equal(res.statusCode, 404);
  assert.equal(errorCode(res), "MUSIC_NOT_FOUND");
  assert.ok(!res.body.includes(TMP_DIR), "resposta não expõe caminho interno");
});

test("caminho aponta para diretório → 404 MUSIC_NOT_A_FILE", () => {
  config.briefing.musicFile = path.join(TMP_DIR, "pasta");
  const { res } = call("GET");
  assert.equal(res.statusCode, 404);
  assert.equal(errorCode(res), "MUSIC_NOT_A_FILE");
});

// ---------------------------------------------------------------------------
// 200 / HEAD — stream completo
// ---------------------------------------------------------------------------

test("GET sem Range → 200 com o áudio inteiro e MIME correto", async () => {
  const { res, finished } = call("GET");
  await finished;
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Content-Type"], "audio/mpeg");
  assert.equal(res.headers["Accept-Ranges"], "bytes");
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.equal(res.headers["Content-Length"], String(SONG_BYTES.length));
  assert.equal(Buffer.concat(res.chunks).length, SONG_BYTES.length);
});

test("HEAD sem Range → 200 com cabeçalhos e sem corpo", async () => {
  const { res, finished } = call("HEAD");
  await finished;
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Content-Length"], String(SONG_BYTES.length));
  assert.equal(res.chunks.length, 0, "HEAD não envia corpo");
});

test("extensão desconhecida → application/octet-stream (o áudio toca)", async () => {
  const odd = path.join(TMP_DIR, "musica.custom");
  writeFileSync(odd, SONG_BYTES);
  config.briefing.musicFile = odd;
  const { res, finished } = call("GET");
  await finished;
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Content-Type"], "application/octet-stream");
});

// ---------------------------------------------------------------------------
// 206 / 416 — Range (necessário para o <audio> fazer streaming)
// ---------------------------------------------------------------------------

test("GET com Range válido → 206 com o trecho exato", async () => {
  const { res, finished } = call("GET", { range: "bytes=0-9" });
  await finished;
  assert.equal(res.statusCode, 206);
  assert.equal(res.headers["Content-Range"], `bytes 0-9/${SONG_BYTES.length}`);
  assert.equal(res.headers["Content-Length"], "10");
  assert.equal(Buffer.concat(res.chunks).toString("utf8"), "0123456789");
});

test("HEAD com Range → 206 com cabeçalhos e sem corpo", async () => {
  const { res, finished } = call("HEAD", { range: "bytes=10-19" });
  await finished;
  assert.equal(res.statusCode, 206);
  assert.equal(res.headers["Content-Range"], `bytes 10-19/${SONG_BYTES.length}`);
  assert.equal(res.chunks.length, 0);
});

test("Range inválido → 416 com Content-Range bytes */tamanho", async () => {
  const { res, finished } = call("GET", { range: "bytes=999-1000" });
  await finished;
  assert.equal(res.statusCode, 416);
  assert.equal(res.headers["Content-Range"], `bytes */${SONG_BYTES.length}`);
  assert.equal(res.chunks.length, 0);
});

// ---------------------------------------------------------------------------
// 405 — método não permitido
// ---------------------------------------------------------------------------

test("POST → 405 METHOD_NOT_ALLOWED", () => {
  const { res } = call("POST");
  assert.equal(res.statusCode, 405);
  assert.equal(errorCode(res), "METHOD_NOT_ALLOWED");
});
