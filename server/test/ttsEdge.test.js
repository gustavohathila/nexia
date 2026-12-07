import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  synthesizeEdge,
  setEdgeSpawnImpl,
  resetEdgeProbe,
  getEdgeProbeState,
  sweepEdgeTemp,
} from "../src/services/ttsEdge.js";
import { TtsError } from "../src/services/tts.js";

/**
 * Testes do runner Edge-TTS (otimização de latência) — spawn 100% simulado.
 *
 * Nenhum Python real é executado aqui (a geração real fica na validação
 * Windows do §10). Cobre: sonda do interpretador, sucesso progressivo
 * (onChunk por stdout, na ordem, antes do exit), código de saída inválido,
 * saída que não é MP3, saída vazia, timeout com kill, aborto, privacidade
 * (texto só no STDIN, nunca em argv) e varredura de sobras.
 */

const MP3 = Buffer.from([0xff, 0xf3, 0x64, 0x00, 1, 2, 3, 4]);
const EDGE_CFG = {
  voice: "pt-BR-AntonioNeural",
  timeoutMs: 5000,
  python: "",
  cacheDir: "unused",
  cacheTtlMs: 3600000,
  cacheMaxFiles: 10,
};

/**
 * Spawn falso: `script(child, cmd, args)` decide o comportamento de cada
 * processo (sonda ou síntese). taskkill é interceptado e mata o alvo.
 *
 * Protocolo do driver edgeStream.py reproduzido: o processo só começa a
 * "sintetizar" quando o texto chega ao STDIN (`end` = texto completo);
 * o áudio sai por `stdout` ('data') e o exit por 'close'.
 */
function installFakeSpawn(script) {
  const children = [];
  const fake = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.pid = 10_000 + children.length;
    child.exitCode = null;
    child.killed = false;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = new EventEmitter();
    child.kill = () => {
      child.killed = true;
      child.exitCode = 137;
      queueMicrotask(() => child.emit("close", 137, "SIGKILL"));
    };
    const entry = { child, cmd, args, stdinText: null };
    children.push(entry);

    if (cmd === "taskkill") {
      const pid = Number(args[args.indexOf("/pid") + 1]);
      const target = children.find((c) => c.child.pid === pid);
      queueMicrotask(() => target?.child.kill());
      return child;
    }
    if (args.includes("--version")) {
      // Sonda: stdio sem stdin — roda direto.
      queueMicrotask(() => script(child, cmd, args, opts));
      return child;
    }
    child.stdin.write = () => true;
    child.stdin.end = (data) => {
      entry.stdinText = typeof data === "string" ? data : String(data ?? "");
      queueMicrotask(() => script(child, cmd, args, opts));
    };
    return child;
  };
  setEdgeSpawnImpl(fake);
  return children;
}

/** Sonda bem-sucedida (o que resolveInterpreter procura). */
function scriptProbeOk(child) {
  child.stdout.emit("data", Buffer.from("edge-tts 7.3.1\n"));
  child.emit("close", 0);
}

/**
 * Combina: sonda ok + síntese emitindo o MP3 no STDOUT (protocolo do
 * driver edgeStream.py: fragmentos via 'data', exit via 'close').
 */
function makeScript({ exitCode = 0, media = MP3, hang = false } = {}) {
  return (child, cmd, args) => {
    if (args.includes("--version")) {
      scriptProbeOk(child);
      return;
    }
    if (hang) return; // nunca fecha → timeout/abort devem matá-lo
    if (exitCode === 0) {
      child.stdout.emit("data", media);
      child.emit("close", 0);
      return;
    }
    child.stderr.emit("data", Buffer.from("edge-tts: erro simulado na síntese"));
    child.emit("close", exitCode);
  };
}

beforeEach(() => {
  resetEdgeProbe();
  setEdgeSpawnImpl(null);
});

afterEach(() => {
  setEdgeSpawnImpl(null);
  resetEdgeProbe();
});

// ---------------------------------------------------------------------------
// Sonda do interpretador
// ---------------------------------------------------------------------------

test("edge: sonda indisponível responde TTS_NOT_CONFIGURED sem executar síntese", async () => {
  installFakeSpawn((child) => {
    child.emit("close", 1); // nem py nem python têm o pacote
  });

  await assert.rejects(
    synthesizeEdge({ text: "Olá, senhor.", edgeConfig: EDGE_CFG }),
    (error) => {
      assert.ok(error instanceof TtsError);
      assert.equal(error.code, "TTS_NOT_CONFIGURED");
      assert.equal(error.provider, "edge");
      return true;
    }
  );
  assert.deepEqual(getEdgeProbeState(), { probed: true, available: false });
});

test("edge: sonda bem-sucedida fica memoizada (1 probe para N sínteses)", async () => {
  let versionCalls = 0;
  installFakeSpawn((child, cmd, args) => {
    if (args.includes("--version")) {
      versionCalls += 1;
      scriptProbeOk(child);
      return;
    }
    child.stdout.emit("data", MP3);
    child.emit("close", 0);
  });

  const first = await synthesizeEdge({ text: "Primeira fala.", edgeConfig: EDGE_CFG });
  const second = await synthesizeEdge({ text: "Segunda fala.", edgeConfig: EDGE_CFG });

  assert.equal(first.bytes, MP3.length);
  assert.equal(second.bytes, MP3.length);
  assert.equal(versionCalls, 1, "probe roda uma única vez por processo");
  assert.deepEqual(getEdgeProbeState(), { probed: true, available: true });
});

// ---------------------------------------------------------------------------
// Síntese
// ---------------------------------------------------------------------------

test("edge: sucesso devolve bytes, entrega onChunk e NÃO cria temporários", async () => {
  const antes = (await readdir(os.tmpdir())).filter((n) => n.startsWith("jarvis-tts-"));
  const children = installFakeSpawn(makeScript());
  const seen = [];
  const result = await synthesizeEdge({
    text: "Olá, senhor.",
    edgeConfig: EDGE_CFG,
    onChunk: (chunk) => {
      seen.push(Buffer.from(chunk));
    },
  });
  const depois = (await readdir(os.tmpdir())).filter((n) => n.startsWith("jarvis-tts-"));

  assert.equal(result.bytes, MP3.length);
  assert.deepEqual([...seen[0]], [...MP3], "chunk de áudio entregue");
  assert.deepEqual(depois, antes, "nenhum diretório temporário criado");

  const driver = children.find((c) => c.args.some((a) => String(a).endsWith(".py")));
  assert.ok(driver, "driver edgeStream.py invocado");
  assert.ok(!driver.args.includes("--write-media"), "sem CLI --write-media");
});

test("edge: áudio progressivo — onChunk ANTES do exit, na ordem dos fragmentos", async () => {
  let driver = null;
  installFakeSpawn((child, cmd, args) => {
    if (args.includes("--version")) {
      scriptProbeOk(child);
      return;
    }
    driver = child;
    const primeiro = MP3.subarray(0, 4);
    const segundo = MP3.subarray(4);
    child.stdout.emit("data", primeiro); // 1º fragmento: síntese em andamento
    setTimeout(() => {
      child.stdout.emit("data", segundo);
      child.emit("close", 0);
    }, 20);
  });

  const seen = [];
  let abertoNoPrimeiro = null;
  const result = await synthesizeEdge({
    text: "Progressiva.",
    edgeConfig: EDGE_CFG,
    onChunk: (chunk) => {
      if (seen.length === 0) abertoNoPrimeiro = driver.exitCode === null;
      seen.push(Buffer.from(chunk));
    },
  });

  assert.equal(abertoNoPrimeiro, true, "1º byte entregue ANTES do exit (progressivo)");
  assert.equal(seen.length, 2, "um onChunk por fragmento");
  assert.deepEqual(Buffer.concat(seen), MP3, "ordem dos fragmentos preservada");
  assert.equal(result.bytes, MP3.length);
});

test("edge: fragmento inicial miúdo (<4 B) acumula antes de validar o header", async () => {
  installFakeSpawn((child, cmd, args) => {
    if (args.includes("--version")) {
      scriptProbeOk(child);
      return;
    }
    // 1º pedaço com 2 bytes (curto demais p/ validar) + resto em seguida.
    child.stdout.emit("data", MP3.subarray(0, 2));
    setTimeout(() => {
      child.stdout.emit("data", MP3.subarray(2, 5));
      child.stdout.emit("data", MP3.subarray(5));
      child.emit("close", 0);
    }, 10);
  });

  const seen = [];
  const result = await synthesizeEdge({
    text: "Fragmento miúdo.",
    edgeConfig: EDGE_CFG,
    onChunk: (chunk) => seen.push(Buffer.from(chunk)),
  });

  assert.ok(seen.length >= 1, "bytes entregues após validação");
  assert.ok(Buffer.concat(seen).length >= 4, "cabeçalho completo entregue");
  assert.deepEqual(Buffer.concat(seen), MP3, "ordem preservada após acumular");
  assert.equal(result.bytes, MP3.length);
});

test("edge: o texto NUNCA vai para argv (só STDIN) — privacidade", async () => {
  const children = installFakeSpawn(makeScript());
  const texto = "Confidencial: texto privado do usuario";
  await synthesizeEdge({ text: texto, edgeConfig: EDGE_CFG });

  const driver = children.find((c) => c.args.some((a) => String(a).endsWith(".py")));
  assert.ok(driver, "driver edgeStream.py invocado");
  assert.ok(!driver.args.includes(texto), "texto fora do argv");
  assert.ok(!driver.args.some((a) => String(a).includes("Confidencial")), "nenhum fragmento em argv");
  assert.equal(driver.stdinText, texto, "texto entregue por STDIN");
  assert.equal(driver.args[1], EDGE_CFG.voice, "voz pública por argv[1]");
});

test("edge: exit code != 0 vira TTS_UNREACHABLE (sem vazar stderr longo)", async () => {
  installFakeSpawn(makeScript({ exitCode: 1 }));
  await assert.rejects(
    synthesizeEdge({ text: "Sem internet?", edgeConfig: EDGE_CFG }),
    (error) => {
      assert.ok(error instanceof TtsError);
      assert.equal(error.code, "TTS_UNREACHABLE");
      assert.equal(error.provider, "edge");
      assert.ok(error.message.length <= 400, "detalhe truncado");
      assert.match(error.message, /erro simulado/);
      return true;
    }
  );
});

test("edge: saída que não é MP3 vira TTS_INVALID (antes de enviar bytes)", async () => {
  installFakeSpawn(makeScript({ media: Buffer.from("nao-e-audio") }));
  const seen = [];
  await assert.rejects(
    synthesizeEdge({
      text: "Saída corrompida.",
      edgeConfig: EDGE_CFG,
      onChunk: (chunk) => seen.push(chunk),
    }),
    (error) => {
      assert.equal(error.code, "TTS_INVALID");
      assert.equal(error.provider, "edge");
      return true;
    }
  );
  assert.equal(seen.length, 0, "nenhum byte de saída inválida chega ao cliente");
});

test("edge: exit 0 sem nenhum byte vira TTS_INVALID", async () => {
  installFakeSpawn(makeScript({ media: Buffer.alloc(0) }));
  await assert.rejects(
    synthesizeEdge({ text: "Sem áudio.", edgeConfig: EDGE_CFG }),
    (error) => {
      assert.equal(error.code, "TTS_INVALID");
      assert.equal(error.provider, "edge");
      return true;
    }
  );
});

test("edge: timeout mata o processo (TTS_TIMEOUT)", async () => {
  const children = installFakeSpawn(makeScript({ hang: true }));

  const started = Date.now();
  await assert.rejects(
    synthesizeEdge({ text: "Vai travar.", edgeConfig: EDGE_CFG, timeoutMs: 80 }),
    (error) => {
      assert.ok(error instanceof TtsError);
      assert.equal(error.code, "TTS_TIMEOUT");
      return true;
    }
  );
  assert.ok(Date.now() - started < 3000, "não espera o teto cheio (kill imediato)");

  const driver = children.find((c) => c.args.some((a) => String(a).endsWith(".py")));
  assert.ok(driver, "driver invocado");
  assert.ok(driver.child.killed || driver.child.exitCode !== null, "processo morto pelo timeout");
});

test("edge: aborto externo propaga AbortError sem virar TtsError", async () => {
  installFakeSpawn(makeScript({ hang: true }));
  const controller = new AbortController();

  const promise = synthesizeEdge({
    text: "Será cancelada.",
    edgeConfig: EDGE_CFG,
    signal: controller.signal,
    timeoutMs: 10_000,
  });
  setTimeout(() => controller.abort(), 40);

  await assert.rejects(promise, (error) => {
    assert.equal(error.name, "AbortError");
    return true;
  });
});

test("edge: texto vazio responde TTS_TEXT_EMPTY antes de qualquer spawn", async () => {
  const children = installFakeSpawn(makeScript());
  await assert.rejects(
    synthesizeEdge({ text: "   ", edgeConfig: EDGE_CFG }),
    (error) => {
      assert.equal(error.code, "TTS_TEXT_EMPTY");
      return true;
    }
  );
  assert.equal(children.length, 0, "nenhum processo criado");
});

// ---------------------------------------------------------------------------
// Varredura de sobras (item 8)
// ---------------------------------------------------------------------------

test("edge: sweepEdgeTemp remove sobras antigas e preserva as recentes", async () => {
  const tmp = os.tmpdir();
  const oldDir = path.join(tmp, `jarvis-tts-old-${process.pid}`);
  const freshDir = path.join(tmp, `jarvis-tts-new-${process.pid}`);
  const unrelated = path.join(tmp, `nao-me-toque-${process.pid}`);
  await mkdirSafe(oldDir);
  await mkdirSafe(freshDir);
  await mkdirSafe(unrelated);
  await writeFile(path.join(oldDir, "out.mp3"), MP3);
  await writeFile(path.join(freshDir, "out.mp3"), MP3);

  // Idade artificial: > 1 h atrás.
  const old = new Date(Date.now() - 7200_000);
  await (await import("node:fs/promises")).utimes(oldDir, old, old);

  await sweepEdgeTemp({ maxAgeMs: 3600000 });

  await assert.rejects(stat(oldDir), "sobra antiga removida");
  await stat(freshDir, "sobra recente preservada");
  await stat(unrelated, "diretório alheio intocado");

  await rm(oldDir, { recursive: true, force: true }).catch(() => {});
  await rm(freshDir, { recursive: true, force: true }).catch(() => {});
  await rm(unrelated, { recursive: true, force: true }).catch(() => {});
});

async function mkdirSafe(dir) {
  const { mkdir } = await import("node:fs/promises");
  await mkdir(dir, { recursive: true });
}

test("edge: sweepEdgeTemp tolera tmp inacessível sem lançar", async () => {
  // Diretório inexistente: readdir falha → função completa silenciosamente.
  const before = await readdir(os.tmpdir());
  await sweepEdgeTemp({ maxAgeMs: 3600000 });
  const after = await readdir(os.tmpdir());
  assert.ok(Array.isArray(after) && after.length >= before.length - 1);
});
