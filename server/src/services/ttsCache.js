import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";

/**
 * Cache de falas FIXAS e essenciais (migração Edge-TTS).
 *
 * Só grava quando o cliente marca `cache:true` (saudação, falas fixas do
 * protocolo, encerramento, mensagens de disponibilidade/contingência).
 * Conteúdo dinâmico (agenda, clima, notícias, respostas) NUNCA é cacheado:
 * é pessoal/mutável e o risco de servir dado desatualizado supera o ganho.
 *
 * Regras:
 * - Diretório do projeto FORA das pastas de fonte: `nexia/data/tts-cache`
 *   (config.edgeTts.cacheDir, gitignorado).
 * - Chave = sha256("v1|identidade|texto"): muda voz/config → muda a chave.
 *   O texto NUNCA aparece no nome do arquivo (privacidade).
 * - Leitura valida: existe, tamanho > 0, cabeçalho MP3 e TTL (mtime).
 * - Escrita atômica (tmp + rename) e nunca lança: cache é otimização, não
 *   caminho crítico — erro vira miss silencioso.
 * - Teto de arquivos (LRU por mtime) para o disco não crescer sem limite.
 */

/** MP3: ID3 ou frame sync MPEG. */
function isMp3(buf) {
  if (!buf || buf.length < 4) return false;
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x37) return true;
  return buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
}

/** Identidade do provedor na chave: voz Edge ou assinatura ElevenLabs. */
function identityOf(provider, edgeVoice, elevenVoiceId) {
  return provider === "elevenlabs"
    ? `elevenlabs:${elevenVoiceId || "default"}`
    : `edge:${edgeVoice}`;
}

/**
 * Chave do arquivo: hash do texto + identidade de voz/config.
 * Exportada p/ testes e p/ inspeção sem expor o texto.
 */
export function cacheKey({ text, provider, voice }) {
  const identity = identityOf(provider, voice, voice);
  return createHash("sha256").update(`v1|${identity}|${text}`).digest("hex");
}

function fileFor(dir, key) {
  return path.join(dir, `${key}.mp3`);
}

/** Garante o diretório do cache (memoizado). */
async function ensureDir(dir) {
  await mkdir(dir, { recursive: true });
}

/**
 * Lê um áudio do cache. Devolve `null` em qualquer falha (miss silencioso).
 * Valida: existência, tamanho, cabeçalho MP3 e TTL por mtime.
 */
export async function cacheGet({ text, provider, voice, edgeConfig = config.edgeTts } = {}) {
  try {
    const key = cacheKey({ text, provider, voice });
    const file = fileFor(edgeConfig.cacheDir, key);
    const s = await stat(file);
    if (!s.isFile() || s.size <= 0) return null;
    if (Date.now() - s.mtimeMs > edgeConfig.cacheTtlMs) {
      await rm(file, { force: true }).catch(() => {});
      return null;
    }
    const data = await readFile(file);
    if (!isMp3(data)) {
      await rm(file, { force: true }).catch(() => {});
      return null;
    }
    return { data, file };
  } catch {
    return null;
  }
}

/**
 * Grava um áudio no cache (atômico). Exportada p/ testes.
 * Qualquer falha vira `false` — nunca propaga exceção.
 */
export async function cachePut({ text, provider, voice, data, edgeConfig = config.edgeTts } = {}) {
  try {
    if (!data?.length || !isMp3(data)) return false;
    await ensureDir(edgeConfig.cacheDir);
    const key = cacheKey({ text, provider, voice });
    const target = fileFor(edgeConfig.cacheDir, key);
    const tmp = `${target}.${process.pid}.tmp`;
    await writeFile(tmp, data);
    await rename(tmp, target);
    await enforceLimit(edgeConfig);
    return true;
  } catch {
    return false;
  }
}

/** Teto LRU: remove os arquivos mais antigos (mtime) excedentes. */
async function enforceLimit(edgeConfig) {
  try {
    const max = edgeConfig.cacheMaxFiles;
    const entries = await readdir(edgeConfig.cacheDir).catch(() => []);
    const mp3s = entries.filter((name) => name.endsWith(".mp3"));
    if (mp3s.length <= max) return;
    const withStat = await Promise.all(
      mp3s.map(async (name) => {
        const full = path.join(edgeConfig.cacheDir, name);
        try {
          const s = await stat(full);
          return { full, mtimeMs: s.mtimeMs };
        } catch {
          return null;
        }
      })
    );
    const valid = withStat.filter(Boolean).sort((a, b) => a.mtimeMs - b.mtimeMs);
    const excess = valid.length - max;
    for (let i = 0; i < excess; i += 1) {
      await rm(valid[i].full, { force: true }).catch(() => {});
    }
  } catch {
    /* limpeza é melhor esforço */
  }
}
