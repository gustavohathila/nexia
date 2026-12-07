/**
 * Medição REAL da latência da resposta por voz (baseline "antes" + revalidação
 * "depois" da síntese progressiva). Windows + Chrome headless via CDP.
 *
 * Uso: node scripts/measure-voice-latency.mjs [porta]     (padrão 3001)
 *
 * Pré-requisito: backend rodando (npm start) e build atual (npm run build).
 * O script NÃO sobe nem derruba o servidor.
 *
 * O que mede (ms desde o envio da mensagem), por cenário:
 *   1. t_text   — primeiro texto do assistente visível na UI;
 *   2. t_req    — primeiro POST /api/tts (início da síntese);
 *   3. t_synth  — síntese: início do pedido → corpo MP3 totalmente recebido;
 *   4. t_audio  — primeiro áudio totalmente recebido;
 *   5. t_play   — início da 1ª reprodução (evento 'playing');
 *   +  t_done   — fim do stream NDJSON (verifica se o 1º TTS foi ANTES do fim
 *                 da resposta = fala progressiva);
 *   +  ordem das reproduções e sobreposição (playing×ended por elemento).
 *
 * Privacidade: só durações/selos de tempo são impressos — nenhum texto de
 * conversa é registrado pelo script.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";

const PORT = process.argv[2] ?? "3001";
const APP = `http://127.0.0.1:${PORT}/`;
const DEBUG_PORT = 9345;
const PERGUNTA_CURTA =
  "Responda com exatamente tres frases curtas cumprimentando-me e confirmando que os sistemas estao operacionais.";
const PERGUNTA_LONGA =
  "Liste seis verificacoes curtas do dia de hoje, uma por frase, em portugues, sem introducao.";

const CHROME = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
].find((p) => existsSync(p));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* --------------------------- CDP mínimo --------------------------------- */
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

async function health(baseUrl) {
  try {
    const url = `${baseUrl.replace(/\/+$/, "")}/api/health`;
    const r = await fetch(url);
    return await r.json();
  } catch {
    return null;
  }
}

/* --------------------------- instrumentação ------------------------------ */
/**
 * Roda ANTES de qualquer script da página: liga a voz, sonda os pontos de
 * medição (fetch /api/tts, Resource Timing, eventos de <audio>, 1º texto).
 * Nenhum texto de conversa é armazenado — apenas selos de tempo e selos.
 */
const INSTRUMENT = `
  try { localStorage.setItem("jarvis:voice", "true"); } catch {}
  window.__vperf = { t0: null, firstText: null, tts: [], res: [], plays: [] };

  // 1º texto do assistente na UI (precisão de evento, não de polling).
  // Markup real: CopilotChat/MessageItem → article.mi-bot > .md (o .mi-think
  // de "aguardando" tem só sr-only — ignorado ao exigir texto visível).
  // Conta só as mensagens NOVAS: baseline registrada no reset do cenário e
  // gravação exige t0 (senão mensagens antigas gerariam falso positivo).
  const startObs = () => {
    const obs = new MutationObserver(() => {
      const p = window.__vperf;
      if (!p || p.firstText || p.t0 == null) return;
      const bodies = document.querySelectorAll(".mi-bot");
      if (bodies.length <= (p.baselineMsgs ?? 0)) return;
      const last = bodies[bodies.length - 1].querySelector(".md");
      if (last && last.textContent.trim()) p.firstText = performance.now();
    });
    obs.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  };
  if (document.documentElement) startObs();
  else document.addEventListener("DOMContentLoaded", startObs, { once: true });

  // Início de cada POST /api/tts (selo + nº de chars do trecho, sem o texto).
  const origFetch = window.fetch;
  window.fetch = function (...args) {
    const input = args[0];
    const url = typeof input === "string" ? input : (input && input.url) || "";
    if (url.includes("/api/tts")) {
      const rec = { t: performance.now(), chars: 0, status: 0, provider: null };
      try { rec.chars = JSON.parse((args[1] && args[1].body) || "{}").text?.length ?? 0; } catch {}
      window.__vperf.tts.push(rec);
      return origFetch.apply(this, args).then((r) => {
        rec.status = r.status;
        rec.provider = r.headers.get("X-TTS-Provider");
        return r;
      });
    }
    return origFetch.apply(this, args);
  };

  // Corpo totalmente recebido por /api/tts (requestStart → responseEnd).
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.name.includes("/api/tts")) {
          window.__vperf.res.push({
            start: e.requestStart || e.startTime,
            head: e.responseStart || 0,
            end: e.responseEnd,
            bytes: e.encodedBodySize || 0,
          });
        }
      }
    }).observe({ type: "resource", buffered: false });
  } catch {}

  // Reprodução real: 'playing' e 'ended' por elemento (ordem + sobreposição).
  // O player reutiliza UM único <audio>: cada nova reprodução troca o src e
  // dispara 'playing' de novo — registra TODOS (cenários seguidos na mesma página).
  let vid = 0;
  const OrigAudio = window.Audio;
  window.Audio = function (...args) {
    const el = new OrigAudio(...args);
    el.__vid = ++vid;
    el.addEventListener("playing", () => {
      window.__vperf.plays.push({ id: el.__vid, t: performance.now(), kind: "play" });
    });
    el.addEventListener("ended", () => {
      window.__vperf.plays.push({ id: el.__vid, t: performance.now(), kind: "ended" });
    });
    return el;
  };
  window.Audio.prototype = OrigAudio.prototype;
`;

const SNAPSHOT = `(() => {
  const p = window.__vperf || { tts: [], res: [], plays: [] };
  return {
    t0: p.t0,
    firstText: p.firstText,
    tts: p.tts.map((r) => ({ ...r })),
    res: p.res.map((r) => ({ ...r })),
    plays: p.plays.map((r) => ({ ...r })),
    streaming: Boolean(document.querySelector('button[aria-label="Interromper geração"]')),
    voz: (() => { try { return localStorage.getItem("jarvis:voice"); } catch { return null; } })(),
  };
})()`;

/* --------------------------- runner ------------------------------------- */
if (!CHROME) {
  console.log("Chrome não encontrado — medição abortada.");
  process.exit(1);
}

let chrome = null;
let ws = null;
let falhas = 0;

function imprimir(label, snap, doneAt) {
  const t0 = snap.t0 ?? 0;
  const rel = (v) => (v == null ? "  n/d" : `${Math.round(v - t0)} ms`.padStart(8));
  const reqs = [...snap.tts].sort((a, b) => a.t - b.t);
  // Só recursos DESTA janela (t0): evita resquícios do cenário anterior.
  const ress = [...snap.res].filter((r) => r.start >= t0).sort((a, b) => a.start - b.start);
  const plays = [...snap.plays].sort((a, b) => a.t - b.t);

  const firstReq = reqs[0] ?? null;
  // "Primeira resposta" = a que TERMINOU primeiro (é ela que alimenta a
  // 1ª reprodução); síntese medida por recurso (requestStart→responseEnd).
  const firstRes = ress.length
    ? ress.reduce((m, r) => (r.end < m.end ? r : m))
    : null;
  const firstPlay = plays.find((p) => p.kind === "play") ?? null;

  console.log(`\n=== ${label} ===`);
  console.log(`  voz ligada (localStorage)     ${snap.voz === "true" ? "sim" : "NAO"}`);
  console.log(`  1º texto na UI               ${rel(snap.firstText)}`);
  console.log(`  1º pedido TTS                ${rel(firstReq?.t)}  [${firstReq?.chars ?? "?"} chars, ${firstReq?.provider ?? "?"}]`);
  if (firstReq && doneAt != null) {
    const antes = firstReq.t < doneAt;
    console.log(`  fim da resposta (NDJSON)     ${rel(doneAt)}  → 1º TTS ${antes ? "ANTES do fim ✓ (progressiva)" : "DEPOIS do fim ✗ (esperou a resposta)"}`);
  }
  if (firstRes) {
    const synthMs = Math.round(firstRes.end - (firstRes.start || firstRes.end));
    console.log(`  síntese (pedido→MP3 completo) ${synthMs} ms  (${firstRes.bytes} B)`);
    if (firstRes.head) {
      console.log(
        `    cabeçalho chegou em         ${Math.round(firstRes.head - (firstRes.start || firstRes.head))} ms (corpo em ${synthMs} ms)`
      );
    }
  }
  console.log(`  1º áudio recebido            ${rel(firstRes?.end)}`);
  console.log(`  início da reprodução         ${rel(firstPlay?.t)}`);
  if (snap.firstText != null && firstPlay) {
    console.log(`  ─ texto→falha percebida      ${Math.round(firstPlay.t - snap.firstText)} ms`);
  }
  if (firstPlay) {
    console.log(`  ─ envio→1ª palavra           ${Math.round(firstPlay.t - t0)} ms`);
  }

  // Ordem e sobreposição
  const violacoes = [];
  const fimPorId = new Map();
  for (const p of plays) {
    if (p.kind === "ended") fimPorId.set(p.id, p.t);
    else {
      for (const [id, t] of fimPorId) {
        if (id !== p.id && t > p.t + 5) violacoes.push(`playing#${p.id} antes do ended#${id}`);
      }
    }
  }
  console.log(`  pedidos TTS=${reqs.length} recepções=${ress.length} reproduções=${plays.filter((p) => p.kind === "play").length}`);
  console.log(`  provedores: ${reqs.map((r) => r.provider ?? "?").join(", ") || "n/d"}`);
  console.log(`  sobreposição de áudio: ${violacoes.length === 0 ? "NENHUMA ✓" : `✗ ${violacoes.join(" | ")}`}`);
  if (violacoes.length > 0) falhas += 1;

  return {
    texto: snap.firstText != null ? Math.round(snap.firstText - t0) : null,
    pedido: firstReq ? Math.round(firstReq.t - t0) : null,
    sintese: firstRes ? Math.round(firstRes.end - (firstRes.start || firstRes.end)) : null,
    audio: firstRes ? Math.round(firstRes.end - t0) : null,
    play: firstPlay ? Math.round(firstPlay.t - t0) : null,
    progressiva: firstReq && doneAt != null ? firstReq.t < doneAt : null,
    pedidos: reqs.length,
    reproducoes: plays.filter((p) => p.kind === "play").length,
  };
}

async function cenario(ws, label, mensagem) {
  await evalJs(
    ws,
    `(() => {
      window.__vperf = { t0: null, firstText: null, tts: [], res: [], plays: [], baselineMsgs: document.querySelectorAll(".mi-bot").length };
      return true;
    })()`
  );

  const set = await evalJs(
    ws,
    `(() => {
      const ta = document.querySelector("#message-input");
      if (!ta) return "sem textarea";
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      setter.call(ta, ${JSON.stringify(mensagem)});
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      return "ok";
    })()`
  );
  if (set !== "ok") throw new Error(`textarea: ${set}`);
  await sleep(250);

  const enviado = await evalJs(
    ws,
    `(() => {
      const btn = document.querySelector('form.cmp-shell button[type="submit"]');
      if (!btn || btn.disabled) return "botao indisponivel";
      window.__vperf.t0 = performance.now();
      btn.click();
      return "ok";
    })()`
  );
  if (enviado !== "ok") throw new Error(`envio: ${enviado}`);

  // Espera: reprodução iniciada + stream encerrado (ou 100 s).
  let snap = null;
  let doneAt = null;
  let streamingVisto = false;
  const limite = Date.now() + 100000;
  while (Date.now() < limite) {
    await sleep(120);
    snap = await evalJs(ws, SNAPSHOT);
    if (snap.streaming) streamingVisto = true;
    else if (streamingVisto && doneAt == null) doneAt = performance.now();
    const temPlay = snap.plays.some((p) => p.kind === "play");
    if (temPlay && doneAt != null && !snap.streaming) break;
  }
  if (!snap) throw new Error("sem snapshot");
  // Pós: espera TODAS as respostas TTS do cenário assentarem (recepções
  // alcançar pedidos) — senão respostas tardias invadem o próximo cenário.
  const limiteSettle = Date.now() + 12000;
  while (Date.now() < limiteSettle) {
    await sleep(400);
    snap = await evalJs(ws, SNAPSHOT);
    if (snap.res.length >= snap.tts.length && snap.tts.length > 0) break;
  }
  await sleep(800);
  snap = await evalJs(ws, SNAPSHOT);
  if (doneAt == null && streamingVisto) doneAt = performance.now();

  return imprimir(label, snap, doneAt);
}

try {
  const h = await health(APP);
  if (!h) {
    console.log(`backend em ${APP} indisponível — inicie com npm start`);
    process.exit(1);
  }
  console.log(`backend ok — cadeia=${JSON.stringify(h.tts?.chain)} voz=${h.tts?.edge?.voice}`);

  chrome = spawn(
    CHROME,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--autoplay-policy=no-user-gesture-required",
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${path.join(os.tmpdir(), `jarvis-voice-lat-${Date.now()}`)}`,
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
  await send(ws, "Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });
  await send(ws, "Page.navigate", { url: APP });

  // 1ª tela → pular briefing → interface principal.
  let iniciou = null;
  for (let i = 0; i < 60 && !iniciou; i++) {
    await sleep(500);
    iniciou = await evalJs(
      ws,
      `(() => {
        const box = document.querySelector(".bs-skip input");
        if (box && !box.checked) box.click();
        const btn = document.querySelector(".bs-start");
        if (!btn) return null;
        btn.click();
        return true;
      })()`
    );
  }
  if (!iniciou) throw new Error("BootScreen não apareceu");

  let textarea = null;
  for (let i = 0; i < 60 && !textarea; i++) {
    await sleep(500);
    textarea = await evalJs(ws, `Boolean(document.querySelector("#message-input"))`);
  }
  if (!textarea) throw new Error("interface principal não abriu");

  const resumo = [];
  resumo.push(await cenario(ws, "CENÁRIO 1 — resposta com 3 frases", PERGUNTA_CURTA));
  await sleep(1000);
  resumo.push(await cenario(ws, "CENÁRIO 2 — resposta longa (6 itens)", PERGUNTA_LONGA));

  console.log("\n=== RESUMO (ms desde o envio) ===");
  console.log("cenário | 1º texto | 1º pedido TTS | síntese | 1º áudio | 1ª palavra | progressiva");
  resumo.forEach((r, i) => {
    console.log(
      `  ${i + 1}     | ${String(r.texto ?? "n/d").padStart(8)} | ${String(r.pedido ?? "n/d").padStart(13)} | ${String(r.sintese ?? "n/d").padStart(7)} | ${String(r.audio ?? "n/d").padStart(8)} | ${String(r.play ?? "n/d").padStart(11)} | ${r.progressiva == null ? "n/d" : r.progressiva ? "SIM" : "NAO"}`
    );
  });
} catch (error) {
  console.log(`FALHA NA MEDIÇÃO: ${error.message ?? error}`);
  falhas += 1;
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

console.log(`\nmedição ${falhas === 0 ? "concluída sem violações" : `com ${falhas} problema(s)`}`);
process.exit(falhas === 0 ? 0 : 1);
