/**
 * Validação REAL no Windows da migração TTS → Edge-TTS (§10).
 * Uso: node scripts/verify-tts-edge.mjs [porta]     (padrão 3001)
 *
 * Pré-requisito: backend rodando na porta indicada (npm start na raiz).
 * O script NÃO sobe nem derruba o servidor principal; instâncias próprias
 * só são usadas no bloco de fallback/erro (porta 3099), encerradas ao final.
 *
 * O que confirma com áudio REAL (não é teste unitário):
 *  A. health: cadeia edge→elevenlabs e estado da sonda do Edge;
 *  B. geração real com pt-BR-AntonioNeural (MP3 válido, header do provedor);
 *  C. frases consecutivas (3 sínteses seguidas, sem travar);
 *  D. cache: miss → hit (X-TTS-Provider: cache, mais rápido, arquivo no disco);
 *  E. reprodução real em Chrome (blob → <audio> → 'ended');
 *  F. briefing completo em Chrome (etapas, legendas, badge de voz, PULAR,
 *     sem hang; música/ducking/fade quando BRIEFING_MUSIC_FILE está ativo);
 *  G. fallback/erro: Edge indisponível → retry → ElevenLabs tentado →
 *     erro tipado (502/503) SEM derrubar o backend (instância própria);
 *  H. RAM: nenhum processo Python persistente/orfanizado após as sínteses.
 *
 * Créditos ElevenLabs: apenas o bloco G toca a API, e a conta responde
 * 401 TTS_CREDITS (falha rápida, ZERO crédito consumido).
 */
import { spawn, execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const PORT = process.argv[2] ?? "3001";
const APP = `http://127.0.0.1:${PORT}/`;
const AUX_PORT = "3099";
const DEBUG_PORT = 9344;
const SERVER_DIR = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "../../server");
const CACHE_DIR = path.resolve(SERVER_DIR, "../data/tts-cache");

const CHROME = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
].find((p) => existsSync(p));

const out = [];
const fail = [];
const check = (label, ok, extra = "") => {
  out.push(`${ok ? "ok  " : "FAIL"} ${label}${extra ? ` — ${extra}` : ""}`);
  if (!ok) fail.push(label);
};
const info = (label, extra = "") => out.push(`info ${label}${extra ? ` — ${extra}` : ""}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const isMp3 = (buf) =>
  buf.length > 4 &&
  ((buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x37) || // ID3
    (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)); // frame sync MPEG

/** POST /api/tts com teto de tempo (nunca pendura o script). */
async function tts(baseUrl, body, timeoutMs = 60000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const started = Date.now();
  try {
    const url = `${baseUrl.replace(/\/+$/, "")}/api/tts`;
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const provider = r.headers.get("X-TTS-Provider");
    if (!r.ok) {
      let error = null;
      try {
        error = (await r.json())?.error ?? null;
      } catch {
        /* corpo sem JSON */
      }
      return { ok: false, status: r.status, provider, error, ms: Date.now() - started };
    }
    const buf = Buffer.from(await r.arrayBuffer());
    return { ok: true, status: r.status, provider, buf, ms: Date.now() - started };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      provider: null,
      error: { code: error.name === "AbortError" ? "TIMEOUT_SCRIPT" : "FETCH", message: error.message },
      ms: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function health(baseUrl) {
  try {
    // baseUrl pode terminar em "/" (APP) — normaliza para não gerar "//api".
    const url = `${baseUrl.replace(/\/+$/, "")}/api/health`;
    const r = await fetch(url);
    return await r.json();
  } catch {
    return null;
  }
}

/* --------------------------- CDP mínimo (igual ao E2E da Fase 8) ------- */
let msgId = 0;
const pending = new Map();

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.addEventListener("open", () => resolve(ws));
    ws.addEventListener("error", () => reject(new Error("ws error")));
    ws.addEventListener("message", (ev) => {
      let data;
      try {
        data = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (data.id && pending.has(data.id)) {
        const { resolve: res, reject: rej } = pending.get(data.id);
        pending.delete(data.id);
        if (data.error) rej(new Error(data.error.message));
        else res(data.result);
      }
    });
  });
}

function send(ws, method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evalJs(ws, expression) {
  const r = await send(ws, "Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description ?? "exceção na página");
  }
  return r.result?.value;
}

/* --------------------------- utilitários de sistema --------------------- */
/** Executa PowerShell e devolve a saída ("" em qualquer falha, sem lançar). */
function ps(command) {
  try {
    return execFileSync("powershell", ["-NoProfile", "-Command", command], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 30000,
      // Erros do PowerShell não devem derrubar o script (só saída interessa).
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

/**
 * RAM (MB) do processo node que escuta uma porta + nº de processos python.
 * Dupla via: PowerShell primeiro; se devolver 0/lixo, cai para netstat+tasklist.
 */
function ramSnapshot(listenPort) {
  let nodeMb = Number(
    ps(
      `try { $p = (Get-NetTCPConnection -LocalPort ${listenPort} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess; if ($p) { [math]::Round((Get-Process -Id $p).WorkingSet64/1MB,1) } else { 0 } } catch { 0 }`
    )
  ) || 0;

  if (nodeMb === 0) {
    // Fallback: netstat -ano → tasklist (não depende do módulo NetTCPIP).
    const line = ps(`netstat -ano -p tcp | findstr LISTENING | findstr :${listenPort}`);
    const pid = Number((line.trim().split(/\s+/).pop() ?? "").replace(/\D/g, "")) || 0;
    if (pid > 0) {
      const csv = ps(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`);
      const mb = Number((csv.split(",")[4] ?? "").replace(/"/g, "").replace(/[^\d.]/g, ""));
      if (Number.isFinite(mb) && mb > 0) nodeMb = mb;
    }
  }

  const pythonProcs =
    Number(ps(`try { @(Get-Process python,py -ErrorAction SilentlyContinue).Count } catch { 0 }`)) ||
    0;
  return { nodeMb, pythonProcs };
}

/** Sobe uma instância AUXILIAR do backend com env sabotado (bloco G). */
function startAuxServer(envOverrides) {
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: AUX_PORT, HOST: "127.0.0.1", ...envOverrides },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const logs = [];
  const capture = (chunk) => {
    const text = String(chunk);
    if (logs.length < 400) logs.push(text);
    process.stdout.write(`      [aux ${AUX_PORT}] ${text}`);
  };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  return { child, logs: () => logs.join("") };
}

async function waitAuxReady(timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const h = await health(`http://127.0.0.1:${AUX_PORT}`);
    if (h) return h;
    await sleep(400);
  }
  return null;
}

function killAux(child) {
  try {
    if (process.platform === "win32" && child.pid) {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } else {
      child.kill("SIGKILL");
    }
  } catch {
    /* já encerrado */
  }
}

/* ------------------------------ runner --------------------------------- */
let chrome = null;
let ws = null;

if (!CHROME) {
  console.log("Chrome não encontrado — validação abortada.");
  process.exit(1);
}

try {
  // ---- A. health / configuração --------------------------------------
  const h = await health(APP);
  check("backend responde /api/health", Boolean(h));
  if (!h) throw new Error(`backend em ${APP} indisponível — inicie com npm start`);
  check(
    "cadeia de voz edge → elevenlabs configurada",
    JSON.stringify(h.tts?.chain) === JSON.stringify(["edge", "elevenlabs"]),
    `chain=${JSON.stringify(h.tts?.chain)} primary=${h.tts?.primary}`
  );
  check(
    "voz padrão é pt-BR-AntonioNeural",
    h.tts?.edge?.voice === "pt-BR-AntonioNeural",
    `voice=${h.tts?.edge?.voice}`
  );

  const ramBefore = ramSnapshot(PORT);
  info(
    "RAM baseline (servidor/pré-síntese)",
    `node=${ramBefore.nodeMb}MB pythonProcs=${ramBefore.pythonProcs}`
  );

  // ---- B. geração real com a voz Antonio ------------------------------
  const first = await tts(APP, { text: "Boa tarde, senhor. Todos os sistemas estão operacionais." });
  check("geração real via Edge-TTS respondeu 200", first.ok, `status=${first.status} ${first.ms}ms`);
  check(
    "header X-TTS-Provider: edge",
    first.provider === "edge",
    `provider=${first.provider ?? "n/d"}`
  );
  check(
    "bytes de áudio MP3 válidos",
    Boolean(first.buf && isMp3(first.buf)),
    `bytes=${first.buf?.length ?? 0} magic=${first.buf ? first.buf.subarray(0, 2).toString("hex") : "n/d"}`
  );
  check("latência real dentro do teto (45 s)", first.ok && first.ms < 45000, `${first.ms}ms`);

  const h2 = await health(APP);
  check(
    "sonda do interpretador disponível (lazy, após 1ª síntese)",
    h2?.tts?.edge?.probed === true && h2?.tts?.edge?.available === true,
    `probed=${h2?.tts?.edge?.probed} available=${h2?.tts?.edge?.available}`
  );

  // ---- C. frases consecutivas ----------------------------------------
  const consecutivas = [];
  for (const text of [
    "Primeira frase consecutiva para validar a fila do provedor.",
    "Segunda frase consecutiva sem sobreposição nem travamento.",
    "Terceira frase consecutiva encerrando a sequência.",
  ]) {
    consecutivas.push(await tts(APP, { text }));
  }
  check(
    "3 frases consecutivas todas 200/edge",
    consecutivas.every((r) => r.ok && r.provider === "edge"),
    consecutivas.map((r) => `${r.status}/${r.provider}/${r.ms}ms`).join(" | ")
  );

  // ---- D. cache de falas fixas ---------------------------------------
  // Texto único por execução: garante MISS real mesmo rodando o script 2×
  // (a 2ª rodada não pode herdar o hit da 1ª).
  const fixedText = `Olá, senhor. Nada exige interromper seu dia antes do deploy. Validacao ${Date.now()}.`;
  const miss = await tts(APP, { text: fixedText, cache: true });
  const hit = await tts(APP, { text: fixedText, cache: true });
  check("cache miss gera via edge", miss.ok && miss.provider === "edge", `${miss.provider} ${miss.ms}ms`);
  check(
    "cache hit serve do disco (X-TTS-Provider: cache)",
    hit.ok && hit.provider === "cache",
    `${hit.provider} ${hit.ms}ms`
  );
  check(
    "hit mais rápido que a geração",
    hit.ok && miss.ok && hit.ms < miss.ms,
    `hit=${hit.ms}ms miss=${miss.ms}ms`
  );
  const cacheFiles = existsSync(CACHE_DIR)
    ? readdirSync(CACHE_DIR).filter((f) => f.endsWith(".mp3"))
    : [];
  check(
    "arquivos .mp3 no cache do projeto (jarvis/data/tts-cache)",
    cacheFiles.length >= 1,
    `${cacheFiles.length} arquivo(s)`
  );

  // ---- E+F. Chrome real: reprodução + briefing completo ---------------
  const profile = path.join(os.tmpdir(), `jarvis-tts-verify-${Date.now()}`);
  chrome = spawn(
    CHROME,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--autoplay-policy=no-user-gesture-required",
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      APP,
    ],
    { stdio: "ignore" }
  );

  let target = null;
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(500);
    try {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json();
      target = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    } catch {
      /* CDP subindo */
    }
  }
  if (!target) throw new Error("CDP do Chrome não respondeu em 30s");
  ws = await connect(target.webSocketDebuggerUrl);
  await send(ws, "Page.enable");
  await send(ws, "Runtime.enable");

  // Intercepts `new Audio()` (fora do DOM) para observar falas e música.
  await send(ws, "Page.addScriptToEvaluateOnNewDocument", {
    source: `
      window.__jarvisAudios = [];
      const OrigAudio = window.Audio;
      window.Audio = function (...args) {
        const el = new OrigAudio(...args);
        window.__jarvisAudios.push(el);
        return el;
      };
      window.Audio.prototype = OrigAudio.prototype;
    `,
  });

  await send(ws, "Page.navigate", { url: APP });
  let boot = null;
  for (let i = 0; i < 40 && !boot; i++) {
    await sleep(500);
    boot = await evalJs(
      ws,
      `(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('INICIAR JARVIS'));
        return btn ? { botao: true } : null;
      })()`
    );
  }
  check("1ª tela do briefing renderizou", boot?.botao === true);

  // E. reprodução REAL de um blob do Edge no Chrome.
  const played = await evalJs(
    ws,
    `(async () => {
      const r = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Validação de reprodução real no navegador Chrome.' }),
      });
      const provider = r.headers.get('X-TTS-Provider');
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = new Audio(url);
      const done = await new Promise((resolve) => {
        const t = setTimeout(() => resolve('timeout'), 40000);
        a.addEventListener('ended', () => { clearTimeout(t); resolve('ended'); });
        a.addEventListener('error', () => { clearTimeout(t); resolve('error:' + (a.error ? a.error.code : '?')); });
        a.play().catch((e) => { clearTimeout(t); resolve('play:' + e.name); });
      });
      return { provider, size: blob.size, dur: a.duration, t: a.currentTime, done };
    })()`
  );
  check(
    "reprodução real em Chrome: 'ended' com duração > 0",
    played?.done === "ended" && (played?.dur ?? 0) > 0.3,
    `done=${played?.done} dur=${played?.dur?.toFixed?.(2)}s t=${played?.t?.toFixed?.(2)}s provider=${played?.provider} bytes=${played?.size}`
  );

  // F. briefing completo: clique em INICIAR e observa as etapas.
  await evalJs(
    ws,
    `(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('INICIAR JARVIS'));
      btn.click();
      return true;
    })()`
  );

  const captions = [];
  const stages = new Set();
  let badge = null;
  let musicIndicator = false;
  let duckingSeen = false;
  let musicEverPlayed = false;
  let musicErr = null;
  let skipSeen = false;
  let uiOpen = false;
  let t0 = Date.now();
  const DEADLINE = 300000;

  while (Date.now() - t0 < DEADLINE) {
    const snap = await evalJs(
      ws,
      `(() => {
        const overlay = document.querySelector('.bo');
        const caption = overlay ? (overlay.querySelector('.bo-caption')?.textContent ?? '').trim() : null;
        const step = overlay ? (overlay.querySelector('.bo-step')?.textContent ?? '').trim() : null;
        const voice = overlay ? (overlay.querySelector('.bo-voice')?.textContent ?? '').trim() : null;
        const music = overlay ? Boolean(overlay.querySelector('.bo-music')) : false;
        const skip = overlay ? Boolean([...overlay.querySelectorAll('button')].some(b => /PULAR/.test(b.textContent))) : false;
        const ui = Boolean(document.querySelector('.cc-grid'));
        const audios = (window.__jarvisAudios || []).map(a => ({
          music: (a.currentSrc || a.src).includes('/api/briefing/music'),
          t: Number(a.currentTime.toFixed(2)),
          vol: Number(a.volume.toFixed(2)),
          paused: a.paused,
          err: a.error ? a.error.code : null,
        }));
        return { caption, step, voice, music, skip, ui, audios, overlay: Boolean(overlay) };
      })()`
    );
    if (snap.voice) badge = snap.voice;
    if (snap.music) musicIndicator = true;
    if (snap.skip) skipSeen = true;
    const m = snap.audios.find((a) => a.music);
    if (m && m.t > 0) musicEverPlayed = true;
    if (m && m.t > 0 && m.vol < 0.4) duckingSeen = true;
    if (m && m.err !== null && m.err !== undefined) musicErr = m.err;
    if (snap.step) stages.add(snap.step);
    if (snap.caption && snap.caption !== "\u00A0" && !captions.includes(snap.caption)) {
      captions.push(snap.caption);
      out.push(
        `      [${((Date.now() - t0) / 1000).toFixed(0)}s] ${snap.step ?? "?"} :: ${snap.caption.slice(0, 100)}`
      );
    }
    if (snap.ui) {
      uiOpen = true;
      break;
    }
    await sleep(700);
  }

  check("briefing NÃO travou (chegou à interface principal)", uiOpen, `${((Date.now() - t0) / 1000).toFixed(0)}s`);
  check("5 etapas percorridas", stages.size >= 5, [...stages].join(" / "));
  check(
    "badge de voz exibido (indicador discreto do mecanismo)",
    Boolean(badge) && /^voz/.test(badge),
    badge ?? "sem .bo-voice"
  );
  check(
    "badge mostra mecanismo saudável (edge-tts/cache)",
    /edge-tts|cache/.test(badge ?? ""),
    badge ?? ""
  );
  check("botão PULAR disponível durante o briefing", skipSeen);
  check("legendas de fala reais apareceram", captions.length >= 3, `${captions.length} legendas`);
  check(
    "saudação/encerramento da spec presentes",
    captions.some((c) => c.startsWith("Olá, senhor. Nada exige interromper seu dia antes do deploy.")) &&
      captions.some((c) => c.startsWith("O que temos para hoje senhor?")),
    `${captions.length} legendas`
  );
  if (musicIndicator) {
    check("música indicada no overlay", true);
    check("música tocou (currentTime avançou)", musicEverPlayed);
    check("ducking observado (volume abaixou na fala)", duckingSeen);
    check(
      "música sem erro de mídia",
      musicErr === null,
      `err=${musicErr ?? "nenhum"}`
    );
  } else {
    info(
      "música BRIEFING_MUSIC_FILE não configurada — fade/ducking NÃO exercitados aqui",
      "configure em server/.env e rode scripts/verify-briefing-e2e.mjs p/ checar música"
    );
  }

  // ---- G. fallback/erro em instâncias auxiliares (porta 3099) ---------
  info("bloco G: ElevenLabs só é alcançada em falha do Edge (401 → 0 créditos)");

  // G1: Edge FALHA na síntese (voz inexistente → exit≠0, mesmo caminho
  // de código do "sem internet") → 1 retry → fallback → erro tipado.
  const g1 = startAuxServer({ EDGE_TTS_VOICE: "pt-BR-InvalidaNeural" });
  try {
    const ready = await waitAuxReady();
    check("instância auxiliar G1 subiu", Boolean(ready));
    const r1 = await tts(`http://127.0.0.1:${AUX_PORT}`, {
      text: "Frase para forçar a falha do provedor principal.",
    });
    check(
      "G1 Edge falhou → fallback tentado → erro controlado (502)",
      r1.ok === false && r1.status === 502,
      `status=${r1.status} code=${r1.error?.code} provider=${r1.error ? "json" : "?"}`
    );
    check(
      "G1 erro tipado TTS_UNREACHABLE (não 500/crash)",
      r1.error?.code === "TTS_UNREACHABLE",
      `code=${r1.error?.code}`
    );
    const logs1 = g1.logs();
    check(
      "G1 log: retry controlado do Edge (1 nova tentativa)",
      /nova tentativa controlada/.test(logs1),
      logs1.match(/nova tentativa[^\n]*/)?.[0] ?? "sem log"
    );
    check(
      "G1 log: cadeia avançou para o próximo provedor (fallback)",
      /tentando o próximo/.test(logs1),
      logs1.match(/tentando o próximo[^\n]*/)?.[0] ?? "sem log"
    );
    const alive1 = await health(`http://127.0.0.1:${AUX_PORT}`);
    check("G1 backend CONTINUOU de pé após a falha total", Boolean(alive1));
    const after = await tts(`http://127.0.0.1:${AUX_PORT}`, { text: "Segunda requisição após a falha." });
    check(
      "G1 próxima requisição também falha de forma controlada (sem estado envenenado)",
      after.ok === false && [502, 503].includes(after.status),
      `status=${after.status}`
    );
  } finally {
    killAux(g1.child);
    await sleep(1200);
  }

  // G2: interpretador Python inexistente → sonda falha → TTS_NOT_CONFIGURED.
  const g2 = startAuxServer({ EDGE_TTS_PYTHON: "python-inexistente-jarvis-xyz" });
  try {
    const ready = await waitAuxReady();
    check("instância auxiliar G2 subiu", Boolean(ready));
    const r2 = await tts(`http://127.0.0.1:${AUX_PORT}`, { text: "Sem interpretador Python disponível." });
    check(
      "G2 sem Edge → 503 TTS_NOT_CONFIGURED (falha explícita, sem fallback silencioso)",
      r2.ok === false && r2.status === 503 && r2.error?.code === "TTS_NOT_CONFIGURED",
      `status=${r2.status} code=${r2.error?.code}`
    );
    const alive2 = await health(`http://127.0.0.1:${AUX_PORT}`);
    check("G2 backend CONTINUOU de pé", Boolean(alive2));
  } finally {
    killAux(g2.child);
    await sleep(800);
  }

  // ---- H. RAM / processos --------------------------------------------
  await sleep(1500);
  const ramAfter = ramSnapshot(PORT);
  info(
    "RAM pós-validação",
    `node=${ramAfter.nodeMb}MB (antes ${ramBefore.nodeMb}MB) pythonProcs=${ramAfter.pythonProcs} (antes ${ramBefore.pythonProcs})`
  );
  check(
    "nenhum processo Python persistente/orfanizado após as sínteses",
    ramAfter.pythonProcs === 0,
    `${ramAfter.pythonProcs} processo(s) python/py ativo(s)`
  );
  check(
    "RAM do backend sem crescimento descontrolado (< 250 MB)",
    ramAfter.nodeMb > 0 && ramAfter.nodeMb < 250,
    `${ramAfter.nodeMb}MB`
  );
} catch (error) {
  check("execução da validação", false, String(error.message ?? error));
} finally {
  try {
    ws?.close();
  } catch {
    /* já fechado */
  }
  try {
    chrome?.kill();
  } catch {
    /* já encerrado */
  }
}

console.log(out.join("\n"));
console.log(
  `\n${fail.length === 0 ? "VALIDAÇÃO TTS EDGE: TODOS OS CHECKS PASSARAM" : `VALIDAÇÃO TTS EDGE: ${fail.length} FALHA(S): ${fail.join(" | ")}`}`
);
process.exit(fail.length === 0 ? 0 : 1);
