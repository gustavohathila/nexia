/**
 * Persistência da agenda interna — Fase 6.
 *
 * Banco: SQLite nativo do Node (`node:sqlite`), sem NENHUMA dependência nova.
 * - Arquivo local, funcionando 100% offline.
 * - Padrão: `%LOCALAPPDATA%\NexIA\agenda.db (legado: %LOCALAPPDATA%\NexIA\agenda.db)` (FORA do repositório/OneDrive,
 *   mesmo critério do antigo armazenamento de tokens da Fase 5).
 * - Override: `AGENDA_DB_FILE` (usado pelos testes com arquivo temporário).
 * - Backup = copiar um único arquivo (ver docs/FASE6-AGENDA-INTERNA.md).
 *
 * MODELO DE DATAS (regra anti "erro de um dia"):
 * - `day` é uma string civil `YYYY-MM-DD` em America/Fortaleza.
 * - `start_time`/`end_time` são strings `HH:MM` no mesmo fuso.
 * - NUNCA há conversão para UTC no armazenamento nem na leitura: tudo é
 *   comparado lexicograficamente, portanto um evento às 20:00 de amanhã
 *   continua em amanhã independente do fuso da máquina.
 *
 * O Gemini NUNCA executa SQL: este módulo é interno ao backend e todos os
 * valores entram por parâmetros preparados (statement.run(...)), nunca por
 * interpolação de string.
 */

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { config } from "../../config.js";

/** Colunas e limites do domínio (espelhados em store.js para validação). */
export const DB_LIMITS = {
  title: 120,
  description: 1000,
  location: 200,
  category: 40,
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  description TEXT,
  day         TEXT NOT NULL,
  start_time  TEXT,
  end_time    TEXT,
  all_day     INTEGER NOT NULL DEFAULT 0,
  location    TEXT,
  category    TEXT NOT NULL DEFAULT 'geral',
  priority    TEXT NOT NULL DEFAULT 'media',
  status      TEXT NOT NULL DEFAULT 'pendente',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_day ON events (day);
CREATE INDEX IF NOT EXISTS idx_events_status ON events (status);
`;

/** Caminho padrão do banco (fora do repositório; sem dependência de Windows). */
export function defaultDbPath() {
  const base =
    process.env.LOCALAPPDATA ||
    (process.platform === "win32"
      ? path.join(os.homedir(), "AppData", "Local")
      : path.join(os.homedir(), ".local", "share"));
  const nexia = path.join(base, "NexIA", "agenda.db");
  const legacy = path.join(base, "JARVIS", "agenda.db");
  // preserve existing data if legacy DB exists and new one doesn't
  try { if (!existsSync(nexia) && existsSync(legacy)) return legacy; } catch {}
  return nexia;
}

/** Caminho efetivo: override de configuração ou padrão. */
export function resolveDbPath() {
  const configured = (config.agenda?.dbFile ?? "").trim();
  return configured || defaultDbPath();
}

let handle = null;
let handlePath = null;

/**
 * Abre (uma única vez) e prepara o banco. Idempotente.
 * @param {string} [dbPath] caminho alternativo (testes)
 * @returns {DatabaseSync}
 */
export function openDb(dbPath = resolveDbPath()) {
  if (handle && handlePath === dbPath) return handle;
  if (handle) closeDb();

  mkdirSync(path.dirname(dbPath), { recursive: true });
  handle = new DatabaseSync(dbPath);
  // WAL torna leituras concorrentes seguras; busy_timeout evita falha quando
  // o arquivo está momentaneamente bloqueado (ex.: cópia de backup em curso).
  handle.exec("PRAGMA journal_mode = WAL;");
  handle.exec("PRAGMA busy_timeout = 3000;");
  handle.exec(SCHEMA);
  handlePath = dbPath;
  return handle;
}

/** Fecha o banco (usado pelos testes para comprovar persistência). */
export function closeDb() {
  if (!handle) return;
  try {
    handle.close();
  } catch {
    /* já fechado */
  }
  handle = null;
  handlePath = null;
}

/** Caminho do banco aberto (para o status/backup). */
export function currentDbPath() {
  return handlePath ?? resolveDbPath();
}

/**
 * Executa uma consulta parameterizada e devolve as linhas.
 * `params` entra SEMPRE pelo binding — nunca por interpolação.
 */
export function query(sql, params = []) {
  const db = openDb();
  return db.prepare(sql).all(...params);
}

/** Executa uma escrita parameterizada. */
export function run(sql, params = []) {
  const db = openDb();
  return db.prepare(sql).run(...params);
}
