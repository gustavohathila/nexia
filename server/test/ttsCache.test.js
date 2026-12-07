import test, { beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cacheGet, cachePut, cacheKey } from "../src/services/ttsCache.js";

/**
 * Testes do cache de falas essenciais (migração) — arquivos reais em um
 * diretório temporário (nunca em src/ nem no cache de produção).
 *
 * Cobre: hit/miss, chave por texto+voz+provedor, integridade (magic MP3),
 * expiração por TTL, gravação atômica, teto LRU e imunidade a falhas
 * (cache nunca lança — itens 4 e 6 da spec).
 */

const MP3 = Buffer.from([0xff, 0xf3, 0x64, 0x00, 9, 8, 7]);
const OTHER_MP3 = Buffer.from([0xff, 0xf3, 0x64, 0x00, 1, 1, 1]);

let dir = null;

function edgeConfig(overrides = {}) {
  return {
    cacheDir: dir,
    cacheTtlMs: 3600000, // 1 h
    cacheMaxFiles: 200,
    voice: "pt-BR-AntonioNeural",
    ...overrides,
  };
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "jarvis-cache-test-"));
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
});

// ---------------------------------------------------------------------------
// Chave
// ---------------------------------------------------------------------------

test("cache: chave é estável, sem texto visível e sensível a voz/provedor", () => {
  const base = { text: "Olá, senhor." };
  const k1 = cacheKey({ ...base, provider: "edge", voice: "pt-BR-AntonioNeural" });
  const k2 = cacheKey({ ...base, provider: "edge", voice: "pt-BR-AntonioNeural" });
  const kOtherVoice = cacheKey({ ...base, provider: "edge", voice: "pt-BR-FranciscaNeural" });
  const kOtherProvider = cacheKey({ ...base, provider: "elevenlabs", voice: "vid-1" });
  const kOtherText = cacheKey({ ...base, text: "Bom dia, senhor.", provider: "edge", voice: "pt-BR-AntonioNeural" });

  assert.equal(k1, k2, "mesma entrada → mesma chave (evita regeneração)");
  assert.notEqual(k1, kOtherVoice, "voz diferente → chave diferente");
  assert.notEqual(k1, kOtherProvider, "provedor diferente → chave diferente");
  assert.notEqual(k1, kOtherText, "texto diferente → chave diferente");
  assert.ok(!k1.includes("Olá"), "texto não aparece no nome do arquivo (privacidade)");
  assert.match(k1, /^[0-9a-f]{64}$/, "sha256 hex");
});

// ---------------------------------------------------------------------------
// Hit/miss/gravidade
// ---------------------------------------------------------------------------

test("cache: put + get devolve os mesmos bytes (roundtrip)", async () => {
  const ok = await cachePut({
    text: "Sistema pronto.",
    provider: "edge",
    voice: "pt-BR-AntonioNeural",
    data: MP3,
    edgeConfig: edgeConfig(),
  });
  assert.equal(ok, true);

  const hit = await cacheGet({
    text: "Sistema pronto.",
    provider: "edge",
    voice: "pt-BR-AntonioNeural",
    edgeConfig: edgeConfig(),
  });
  assert.ok(hit, "cache hit");
  assert.deepEqual([...hit.data], [...MP3]);
});

test("cache: miss quando o texto nunca foi gravado", async () => {
  const hit = await cacheGet({
    text: "Nunca falada antes.",
    provider: "edge",
    voice: "pt-BR-AntonioNeural",
    edgeConfig: edgeConfig(),
  });
  assert.equal(hit, null);
});

test("cache: voz diferente não reaproveita o áudio de outra voz", async () => {
  await cachePut({
    text: "Aviso fixo.",
    provider: "edge",
    voice: "pt-BR-AntonioNeural",
    data: MP3,
    edgeConfig: edgeConfig(),
  });
  const hit = await cacheGet({
    text: "Aviso fixo.",
    provider: "edge",
    voice: "pt-BR-FranciscaNeural",
    edgeConfig: edgeConfig(),
  });
  assert.equal(hit, null, "chave inclui a voz");
});

// ---------------------------------------------------------------------------
// Integridade e validade (item 5 da spec)
// ---------------------------------------------------------------------------

test("cache: arquivo corrompido (não-MP3) é descartado e vira miss", async () => {
  await cachePut({
    text: "Vai corromper.",
    provider: "edge",
    voice: "pt-BR-AntonioNeural",
    data: MP3,
    edgeConfig: edgeConfig(),
  });
  // Corrompe o arquivo gravado direto no disco.
  const key = cacheKey({ text: "Vai corromper.", provider: "edge", voice: "pt-BR-AntonioNeural" });
  await writeFile(path.join(dir, `${key}.mp3`), "lixo-total");

  const hit = await cacheGet({
    text: "Vai corromper.",
    provider: "edge",
    voice: "pt-BR-AntonioNeural",
    edgeConfig: edgeConfig(),
  });
  assert.equal(hit, null, "magic inválido → miss");
  await assert.rejects(stat(path.join(dir, `${key}.mp3`)), "arquivo inválido removido");
});

test("cache: arquivo expirado (TTL) é ignorado e removido", async () => {
  await cachePut({
    text: "Fala antiga.",
    provider: "edge",
    voice: "pt-BR-AntonioNeural",
    data: MP3,
    edgeConfig: edgeConfig(),
  });
  const key = cacheKey({ text: "Fala antiga.", provider: "edge", voice: "pt-BR-AntonioNeural" });
  const file = path.join(dir, `${key}.mp3`);
  const past = new Date(Date.now() - 7200_000); // 2 h > TTL de 1 h
  await utimes(file, past, past);

  const hit = await cacheGet({
    text: "Fala antiga.",
    provider: "edge",
    voice: "pt-BR-AntonioNeural",
    edgeConfig: edgeConfig({ cacheTtlMs: 3600000 }),
  });
  assert.equal(hit, null, "TTL vencido → miss");
  await assert.rejects(stat(file), "arquivo expirado removido");
});

test("cache: arquivo vazio é miss", async () => {
  const key = cacheKey({ text: "Vazia.", provider: "edge", voice: "pt-BR-AntonioNeural" });
  await writeFile(path.join(dir, `${key}.mp3`), Buffer.alloc(0));
  const hit = await cacheGet({
    text: "Vazia.",
    provider: "edge",
    voice: "pt-BR-AntonioNeural",
    edgeConfig: edgeConfig(),
  });
  assert.equal(hit, null);
});

test("cache: put recusa conteúdo que não é MP3 válido", async () => {
  const ok = await cachePut({
    text: "Não grava lixo.",
    provider: "edge",
    voice: "pt-BR-AntonioNeural",
    data: Buffer.from("html-lixo"),
    edgeConfig: edgeConfig(),
  });
  assert.equal(ok, false);
  const files = await readdir(dir);
  assert.equal(files.length, 0, "nada gravado");
});

// ---------------------------------------------------------------------------
// Nunca lança (cache é otimização, não caminho crítico)
// ---------------------------------------------------------------------------

test("cache: get não lança mesmo com diretório inacessível", async () => {
  const hit = await cacheGet({
    text: "Qualquer coisa.",
    provider: "edge",
    voice: "pt-BR-AntonioNeural",
    edgeConfig: edgeConfig({ cacheDir: path.join(dir, "nao", "existe", "aqui") }),
  });
  assert.equal(hit, null, "miss silencioso");
});

test("cache: put não lança com diretório inválido", async () => {
  // Caminho aponta para um ARQUIVO → mkdir falha → retorna false.
  const fileAsDir = path.join(dir, "sou-arquivo");
  await writeFile(fileAsDir, "x");
  const ok = await cachePut({
    text: "X.",
    provider: "edge",
    voice: "pt-BR-AntonioNeural",
    data: MP3,
    edgeConfig: edgeConfig({ cacheDir: fileAsDir }),
  });
  assert.equal(ok, false, "falha vira false, nunca exceção");
});

// ---------------------------------------------------------------------------
// Teto LRU (item 5 — disco não cresce sem limite)
// ---------------------------------------------------------------------------

test("cache: teto de arquivos remove os mais antigos (LRU por mtime)", async () => {
  const cfg = edgeConfig({ cacheMaxFiles: 3 });
  const texts = ["Um.", "Dois.", "Três.", "Quatro.", "Cinco."];
  for (let i = 0; i < texts.length; i += 1) {
    await cachePut({
      text: texts[i],
      provider: "edge",
      voice: "pt-BR-AntonioNeural",
      data: i % 2 === 0 ? MP3 : OTHER_MP3,
      edgeConfig: cfg,
    });
    // Ordena mtimes explicitamente (1 s de diferença).
    const key = cacheKey({ text: texts[i], provider: "edge", voice: "pt-BR-AntonioNeural" });
    const when = new Date(Date.now() - (texts.length - i) * 1000);
    await utimes(path.join(dir, `${key}.mp3`), when, when);
  }

  const files = (await readdir(dir)).filter((f) => f.endsWith(".mp3"));
  assert.equal(files.length, 3, "teto respeitado");

  // Os mais recentes (Quatro/Cinco) permanecem; o mais antigo saiu.
  const hitOld = await cacheGet({
    text: "Um.",
    provider: "edge",
    voice: "pt-BR-AntonioNeural",
    edgeConfig: cfg,
  });
  const hitRecent = await cacheGet({
    text: "Cinco.",
    provider: "edge",
    voice: "pt-BR-AntonioNeural",
    edgeConfig: cfg,
  });
  assert.equal(hitOld, null, "mais antigo removido");
  assert.ok(hitRecent, "mais recente preservado");
});

// ---------------------------------------------------------------------------
// Gravação atômica: nunca sobra .tmp
// ---------------------------------------------------------------------------

test("cache: gravação é atômica — nenhum arquivo .tmp sobra no diretório", async () => {
  await cachePut({
    text: "Atômica.",
    provider: "edge",
    voice: "pt-BR-AntonioNeural",
    data: MP3,
    edgeConfig: edgeConfig(),
  });
  const files = await readdir(dir);
  assert.equal(files.length, 1);
  assert.ok(files[0].endsWith(".mp3"), "só o mp3 final");
  const written = await readFile(path.join(dir, files[0]));
  assert.deepEqual([...written], [...MP3]);
});
