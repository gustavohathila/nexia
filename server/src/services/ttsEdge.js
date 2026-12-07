import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config.js";
import { TtsError } from "./tts.js";

/**
 * Provedor PRINCIPAL de voz (otimização de latência) — Edge-TTS via o driver
 * progressivo `edgeStream.py` (`Communicate.stream()`), um processo NOVO por
 * frase, sem processo Python persistente.
 *
 * Decisão de arquitetura (justificada no relatório com medições):
 * - CLI antiga (`--write-media`) só liberava bytes com o MP3 COMPLETO
 *   (1º byte medido: 2,4–6,2 s); o driver entrega o 1º byte em ~0,9 s e o
 *   resto progressivamente (síntese por frases na fila do navegador).
 * - Execução por processo (sem persistente): zero RAM fixa no notebook de
 *   8 GB (8,9 MB medidos só durante a frase), isolamento total (Python
 *   morrido/travado nunca afeta o Node) e sem protocolo IPC próprio.
 *   A economia de ~0,4 s de um processo quente é escondida pela pipelining
 *   da fila (frase N+1 sintetiza enquanto a frase N toca).
 *
 * Regras:
 * - O texto vai por STDIN (nunca argv/env/arquivo): sem texto de conversa
 *   em listas de processos, logs do SO ou `--file` temporário.
 * - A voz vai por argv[1] (nome público, não é dado privado).
 * - Timeout/abort matam a ÁRVORE de processos (`taskkill /T /F` no Windows),
 *   sem processos Python órfãos.
 * - Nenhuma credencial envolvida (Edge-TTS usa o serviço público do Bing).
 */

/** Driver progressivo ao lado deste módulo (caminho absoluto, estável). */
const DRIVER_PATH = fileURLToPath(new URL("./edgeStream.py", import.meta.url));

/** MP3: cabeçalho ID3 ou frame sync MPEG (0xFF 0xEx). */
function isMp3(buf) {
  if (!buf || buf.length < 4) return false;
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x37) return true; // "ID3"
  return buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
}

function abortError() {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

// Spawn injetável: os testes simulam o processo Python (timeout, crash,
// saída inválida) sem depender de uma instalação real. `null` restaura o
// spawn nativo. Nenhum outro ponto do módulo cria processos.
let spawnImpl = spawn;

/** Testes only: substitui o spawn (null restaura o nativo). */
export function setEdgeSpawnImpl(fn) {
  spawnImpl = fn ?? spawn;
}

/** Mata a árvore de processos do filho (Windows: taskkill /T /F). */
function killTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    if (process.platform === "win32") {
      spawnImpl("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      }).on("error", () => {});
    } else {
      child.kill("SIGKILL");
    }
  } catch {
    /* processo já terminou */
  }
}

/** Detalhe do stderr sem poluir logs: sem ANSI, truncado, sem texto falado. */
function safeTail(stderr) {
  const esc = String.fromCharCode(27);
  return String(stderr ?? "")
    .split(esc)
    .map((part) => part.replace(/^\[[0-9;]*m/, ""))
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

/* --------------------------- sonda do interpretador -------------------- */

// null = ainda não sondado. A sonda roda UMA vez por processo e é a própria
// verificação de compatibilidade: só um interpretador que responde
// `edge_tts --version` com sucesso é aceito (nada de assumir versão).
let probeState = null;
let probePromise = null;

/** Estado da sonda (diagnóstico/health) — nunca faz spawn. */
export function getEdgeProbeState() {
  if (!probeState) return { probed: false, available: false };
  return { probed: true, available: Boolean(probeState.cmd) };
}

/** Reinicia a sonda (testes). */
export function resetEdgeProbe() {
  probeState = null;
  probePromise = null;
}

function runVersion(cmd, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(cmd, ["-m", "edge_tts", "--version"], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      resolve(false);
      return;
    }
    let out = "";
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => {
      killTree(child);
      finish(false);
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => {
      if (out.length < 512) out += String(chunk);
    });
    child.on("error", () => finish(false));
    child.on("close", (code) => finish(code === 0 && /edge[-_]tts/i.test(out)));
  });
}

async function resolveInterpreter(edgeConfig) {
  if (probeState) return probeState;
  if (!probePromise) {
    const configured = edgeConfig?.python?.trim();
    // Configuração explícita é exclusiva (sem fallback silencioso);
    // sem ela, tenta o launcher `py` (validado neste ambiente) e depois `python`.
    const candidates = configured ? [configured] : ["py", "python"];
    probePromise = (async () => {
      for (const cmd of candidates) {
        if (await runVersion(cmd, 15000)) {
          probeState = { cmd };
          console.log(
            `[tts][edge] interpretador disponível: ${path.basename(cmd)} (pacote edge-tts)`
          );
          return probeState;
        }
      }
      probeState = { cmd: null };
      console.warn(
        "[tts][edge] edge-tts indisponível: nenhum interpretador com o pacote encontrado (EDGE_TTS_PYTHON, py, python)."
      );
      return probeState;
    })();
  }
  return probePromise;
}

/* --------------------------- varredura de sobras ----------------------- */

/**
 * Remove diretórios `nexia-tts-*` com mais de 1 h no diretório temporário
 * (sobras de um processo que morreu no meio da geração). Exportada p/ testes.
 */
export async function sweepEdgeTemp({ maxAgeMs = 3600000, now = Date.now() } = {}) {
  try {
    const entries = await readdir(os.tmpdir(), { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.name.startsWith("nexia-tts-")) continue;
      const full = path.join(os.tmpdir(), entry.name);
      try {
        const s = await stat(full);
        if (now - s.mtimeMs > maxAgeMs) {
          await rm(full, { recursive: true, force: true });
        }
      } catch {
        /* removido por outra corrente */
      }
    }
  } catch {
    /* tmp inacessível: nada a fazer */
  }
}

let sweptOnce = false;

/* ------------------------------ síntese -------------------------------- */

/**
 * Gera UM trecho de texto em MP3 com o Edge-TTS e entrega os bytes via
 * `onChunk` PROGRESSIVAMENTE (cada fragmento que sai do Python já vai ao
 * cliente — a rota faz o pipe ao navegador desde o primeiro byte).
 *
 * @param {object} p
 * @param {string} p.text        trecho já validado pela rota
 * @param {AbortSignal} [p.signal] cancelamento (cliente desconectou)
 * @param {number} [p.timeoutMs]  teto por geração (default EDGE_TTS_TIMEOUT_MS)
 * @param {(chunk: Uint8Array) => void} [p.onChunk] chamado por fragmento, na ordem
 * @param {object} [p.edgeConfig] injeção para testes (config.edgeTts)
 * @returns {Promise<{bytes: number, data: Buffer}>} bytes completos (cache/retorno)
 * @throws {TtsError} TTS_NOT_CONFIGURED | TTS_TIMEOUT | TTS_UNREACHABLE | TTS_INVALID
 * @throws {AbortError} quando `signal` aborta (o chamador distingue)
 */
export async function synthesizeEdge({
  text,
  signal,
  timeoutMs,
  onChunk,
  edgeConfig = config.edgeTts,
} = {}) {
  const clean = String(text ?? "");
  if (!clean.trim()) {
    throw new TtsError("TTS_TEXT_EMPTY", "Texto vazio para síntese.", 0, "edge");
  }
  if (signal?.aborted) throw abortError();

  const probe = await resolveInterpreter(edgeConfig);
  if (!probe.cmd) {
    throw new TtsError(
      "TTS_NOT_CONFIGURED",
      "Edge-TTS indisponível: nenhum interpretador Python com o pacote edge-tts foi encontrado.",
      0,
      "edge"
    );
  }
  if (!existsSync(DRIVER_PATH)) {
    // Defensivo: deploy incompleto — sem driver não há protocolo progressivo.
    throw new TtsError(
      "TTS_NOT_CONFIGURED",
      "Edge-TTS indisponível: driver edgeStream.py ausente no servidor.",
      0,
      "edge"
    );
  }

  if (!sweptOnce) {
    sweptOnce = true;
    await sweepEdgeTemp();
  }

  const limit = timeoutMs ?? edgeConfig.timeoutMs;
  let child = null;
  let timedOut = false;
  let outerAborted = false;
  let invalidOutput = false;
  let stderrTail = "";
  let firstChecked = false;
  const parts = [];

  try {
    child = spawnImpl(probe.cmd, [DRIVER_PATH, edgeConfig.voice], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    child.stderr?.on("data", (chunk) => {
      if (stderrTail.length < 4096) stderrTail += String(chunk);
    });

    // Áudio progressivo: valida o PRIMEIRO fragmento (header MP3) antes de
    // qualquer byte ao cliente; depois repassa tudo na ordem, acumulando
    // para `data` (cache de falas fixas + retorno da cadeia).
    let head = Buffer.alloc(0); // até4 bytes p/ validar (fragmento pode ser miúdo)
    child.stdout?.on("data", (raw) => {
      if (invalidOutput || outerAborted || timedOut) return; // já decidido
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      if (chunk.length === 0) return;
      if (!firstChecked) {
        head = head.length ? Buffer.concat([head, chunk]) : chunk;
        if (head.length < 4) return; // espera bytes suficientes p/ validar
        firstChecked = true;
        if (!isMp3(head)) {
          // Saída que não é MP3: corta ANTES de enviar qualquer byte.
          invalidOutput = true;
          killTree(child);
          return;
        }
        parts.push(head);
        try {
          onChunk?.(head);
        } catch {
          /* rota/cliente não querem mais os bytes */
        }
        return;
      }
      parts.push(chunk);
      try {
        onChunk?.(chunk);
      } catch {
        /* rota/cliente não querem mais os bytes */
      }
    });

    const onAbort = () => {
      outerAborted = true;
      killTree(child);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, limit);

    try {
      // Texto por STDIN: `end()` fecha a entrada (EOF = texto completo).
      child.stdin?.on("error", () => {
        /* filho morreu antes de ler tudo (EPIPE): o close trata */
      });
      child.stdin?.end(clean, "utf8");
    } catch {
      /* spawn já morreu */
    }

    let exit;
    try {
      exit = await new Promise((resolve, reject) => {
        child.on("error", reject);
        child.on("close", (code, sig) => resolve({ code, sig }));
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }

    if (outerAborted || signal?.aborted) throw abortError();
    if (timedOut) {
      throw new TtsError(
        "TTS_TIMEOUT",
        `Tempo esgotado ao gerar áudio com o Edge-TTS (${limit} ms).`,
        0,
        "edge"
      );
    }
    if (invalidOutput) {
      throw new TtsError(
        "TTS_INVALID",
        "Edge-TTS gerou uma saída que não é áudio MP3 válido.",
        0,
        "edge"
      );
    }
    if (exit.code !== 0) {
      // Causas comuns: sem internet, voz inexistente, quebra do serviço.
      // O stderr nunca contém credenciais nem o texto falado.
      throw new TtsError(
        "TTS_UNREACHABLE",
        `Edge-TTS falhou ao gerar áudio (exit ${exit.code ?? `sinal ${exit.sig}`})${stderrTail ? `: ${safeTail(stderrTail)}` : "."}`,
        0,
        "edge"
      );
    }

    const data = Buffer.concat(parts);
    if (!isMp3(data)) {
      throw new TtsError(
        "TTS_INVALID",
        "Edge-TTS não retornou áudio MP3 válido.",
        0,
        "edge"
      );
    }
    return { bytes: data.length, data };
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    if (error instanceof TtsError) throw error;
    if (outerAborted || signal?.aborted) throw abortError();
    if (timedOut) {
      throw new TtsError(
        "TTS_TIMEOUT",
        `Tempo esgotado ao gerar áudio com o Edge-TTS (${limit} ms).`,
        0,
        "edge"
      );
    }
    // Falha ao executar o interpretador (ENOENT, permissão, etc.).
    throw new TtsError(
      "TTS_UNREACHABLE",
      `Não foi possível executar o Edge-TTS (${error?.code ?? error?.message ?? "erro desconhecido"}).`,
      0,
      "edge"
    );
  }
}
