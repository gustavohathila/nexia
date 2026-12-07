import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { loadEnvFile } from "../src/loadEnv.js";

/**
 * Testes do micro-carregador de .env (Fase G) — zero dependências.
 * Usa um diretório temporário; nunca toca no .env real do projeto.
 */

const dir = path.join(tmpdir(), `jarvis-env-test-${process.pid}`);

test("loadEnvFile: lê pares chave=valor e não sobrescreve o ambiente", () => {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, ".env");
  writeFileSync(
    file,
    [
      "# comentário deve ser ignorado",
      "JARVIS_TEST_NEW=abc123",
      "JARVIS_TEST_QUOTED=\"valor com aspas\"",
      "sem_igual_deve_ser_ignorado",
      "1INVALID=nao",
      "",
    ].join("\n"),
    "utf8"
  );
  // Variável já existente não pode ser sobrescrita.
  process.env.JARVIS_TEST_EXISTING = "original";

  const loaded = loadEnvFile([file]);
  assert.equal(loaded, file);
  assert.equal(process.env.JARVIS_TEST_NEW, "abc123");
  assert.equal(process.env.JARVIS_TEST_QUOTED, "valor com aspas");
  assert.equal(process.env.JARVIS_TEST_EXISTING, "original", "ambiente vence sobre o arquivo");
  assert.equal(process.env["1INVALID"], undefined, "chave inválida não é aplicada");

  delete process.env.JARVIS_TEST_NEW;
  delete process.env.JARVIS_TEST_QUOTED;
  rmSync(dir, { recursive: true, force: true });
});

test("loadEnvFile: arquivo inexistente retorna null sem lançar", () => {
  assert.equal(loadEnvFile([path.join(dir, "nao-existe.env")]), null);
});
