import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Prioridade: server/.env, depois .env na raiz do projeto. */
const ENV_CANDIDATES = [
  path.resolve(__dirname, "../.env"),
  path.resolve(__dirname, "../../.env"),
];

/**
 * Micro-carregador de .env — zero dependências (Fase 3, Fase G).
 *
 * Regras:
 * - Não sobrescreve variáveis já presentes no ambiente (ambiente vence).
 * - Ignora linhas vazias, comentários e linhas sem "=".
 * - Remove aspas simples/duplas envolvendo o valor.
 * - Nunca loga o conteúdo (pode conter a chave do OpenRouter).
 *
 * @param {string[]} [candidates] caminhos a testar, em ordem de prioridade
 * @returns {string|null} caminho do arquivo carregado, ou null se nenhum existir
 */
export function loadEnvFile(candidates = ENV_CANDIDATES) {
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    const lines = readFileSync(filePath, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      if (process.env[key] !== undefined) continue;
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
        (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
    return filePath;
  }
  return null;
}
