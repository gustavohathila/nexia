/**
 * E2E do BRIEFING completo em Chrome real (validação Fase 8).
 * Uso: node scripts/verify-briefing-e2e.mjs [porta]
 *
 * O que confirma em navegador REAL (não é teste automatizado de unidade):
 *  1. A 1ª tela mostra SÓ núcleo + botão + checkbox (sem interface principal).
 *  2. Clicar em INICIAR JARVIS dispara a música (elemento <audio> tocando).
 *  3. O indicador "BACK IN BLACK — AC/DC" aparece.
 *  4. As etapas avançam e a ETAPA 4 anuncia uma notícia REAL (não o
 *     "Não encontrei nenhuma notícia" que era o bug).
 *
 * Usa CDP (Chrome DevTools Protocol) via WebSocket nativo do Node 22.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";

const PORT = process.argv[2] ?? "3097";
const APP = `http://127.0.0.1:${PORT}/`;
const DEBUG_PORT = 9333;

const CHROME = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
].find((p) => existsSync(p));

if (!CHROME) {
  console.log("Chrome não encontrado");
  process.exit(1);
}

const out = [];
const fail = [];
const check = (label, ok, extra = "") => {
  out.push(`${ok ? "ok  " : "FAIL"} ${label}${extra ? ` — ${extra}` : ""}`);
  if (!ok) fail.push(label);
};

/* --------------------------- CDP mínimo ------------------------------ */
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

/** Avalia expressão no contexto da página, aguardando promises. */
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------ runner ------------------------------- */
const profile = path.join(os.tmpdir(), `jarvis-e2e-${Date.now()}`);
const chrome = spawn(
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

let ws = null;
try {
  // Espera o alvo da página aparecer no CDP.
  let target = null;
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(500);
    try {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json();
      target = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    } catch {
      /* CDP ainda subindo */
    }
  }
  if (!target) throw new Error("CDP não respondeu em 30s");

  ws = await connect(target.webSocketDebuggerUrl);
  await send(ws, "Page.enable");
  await send(ws, "Runtime.enable");
  await send(ws, "Network.enable");

  // IMPORTANTE: createMusicController usa `new Audio()`, que NÃO é anexado
  // ao DOM — por isso querySelectorAll('audio') nunca o encontra. Intercepts
  // o construtor ANTES do app carregar para observar o elemento real, e
  // registra a requisição de rede para provar o HTTP.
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
      window.__jarvisNet = [];
      window.addEventListener('load', () => {});
    `,
  });

  // Captura requisições/Respostas de /api/briefing/music via CDP.
  const musicRequests = [];
  ws.addEventListener("message", (ev) => {
    let d;
    try {
      d = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (d.method === "Network.requestWillBeSent" && /briefing\/music/.test(d.params?.request?.url ?? "")) {
      musicRequests.push({ fase: "enviada", url: d.params.request.url, metodo: d.params.request.method });
    }
    if (d.method === "Network.responseReceived" && /briefing\/music/.test(d.params?.response?.url ?? "")) {
      const h = d.params.response.headers ?? {};
      // CDP preserva o casing original dos cabeçalhos → procura case-insensitive.
      const pick = (name) => {
        const key = Object.keys(h).find((k) => k.toLowerCase() === name);
        return key ? h[key] : undefined;
      };
      musicRequests.push({
        fase: "resposta",
        status: d.params.response.status,
        ct: pick("content-type"),
        cl: pick("content-length"),
      });
    }
    if (d.method === "Network.loadingFailed" && /briefing\/music/.test(d.params?.requestId ?? "")) {
      musicRequests.push({ fase: "falhou", erro: d.params.errorText });
    }
  });

  await send(ws, "Page.navigate", { url: APP });

  // Aguarda o React montar a 1ª tela.
  let boot = null;
  for (let i = 0; i < 40 && !boot; i++) {
    await sleep(500);
    boot = await evalJs(
      ws,
      `(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('INICIAR JARVIS'));
        if (!btn) return null;
        const chk = document.querySelector('input[type=checkbox]');
        return {
          botao: true,
          checkbox: Boolean(chk && chk.parentElement && chk.parentElement.textContent.includes('Pular animação')),
          semChat: !document.querySelector('.cc-right, [class*=copilot]'),
          semSidebar: !document.querySelector('.lc'),
          semHeader: !document.querySelector('.sh-brand'),
          temNucleo: Boolean(document.querySelector('.jc')),
          temCorpo: document.body.innerText.length,
        };
      })()`
    );
  }

  check("1ª tela: botão INICIAR JARVIS presente", boot?.botao === true);
  check("1ª tela: checkbox 'Pular animação' presente", boot?.checkbox === true);
  check("1ª tela: núcleo renderizado", boot?.temNucleo === true);
  check("1ª tela: SEM chat da interface principal", boot?.semChat === true);
  check("1ª tela: SEM sidebar", boot?.semSidebar === true);
  check("1ª tela: SEM cabeçalho do sistema", boot?.semHeader === true);
  out.push(`      tamanho do corpo da 1ª tela: ${boot?.temCorpo} chars`);

  // ---- clique em INICIAR (gesto do usuário -> autoplay liberado) ----
  await evalJs(
    ws,
    `(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('INICIAR JARVIS'));
      btn.click();
      return true;
    })()`
  );
  out.push("      clique em INICIAR JARVIS enviado");

  // ---- coleta o estado: música tocando + legendas por etapa ----
  const seenCaptions = [];
  const stages = new Set();
  let musicState = null;
  let musicIndicator = false;
  let duckingSeen = false;
  let minVolumeSeen = null;
  // O estado FINAL é pós-fadeOutAndStop (currentTime zerado, pausado).
  // Guardamos o pico visto DURANTE o briefing.
  let maxMusicTime = 0;
  let musicEverUnpaused = false;
  let musicFinalState = null;
  let t0 = Date.now();
  const DEADLINE = 240000; // briefing completo com fallback de leitura

  while (Date.now() - t0 < DEADLINE) {
    const snap = await evalJs(
      ws,
      `(() => {
        // Elementos REAIS criados por createMusicController (fora do DOM).
        const audios = (window.__jarvisAudios || []).map(a => ({
          src: a.currentSrc || a.src,
          paused: a.paused,
          t: Number(a.currentTime.toFixed(2)),
          vol: Number(a.volume.toFixed(2)),
          dur: Number.isFinite(a.duration) ? Number(a.duration.toFixed(2)) : null,
          err: a.error ? a.error.code : null,
          readyState: a.readyState,
          loop: a.loop,
        }));
        const overlay = document.querySelector('.bo');
        const caption = overlay ? (overlay.querySelector('.bo-caption')?.textContent ?? '').trim() : null;
        const step = overlay ? (overlay.querySelector('.bo-step')?.textContent ?? '').trim() : null;
        const music = overlay ? Boolean(overlay.querySelector('.bo-music')) : false;
        const overlayGone = !overlay;
        const ui = Boolean(document.querySelector('.cc-grid'));
        return { audios, caption, step, music, overlayGone, ui, body: document.body.innerText };
      })()`
    );

    if (snap.audios.some((a) => a.src.includes("/api/briefing/music"))) {
      musicState = snap.audios.find((a) => a.src.includes("/api/briefing/music"));
      // Pico de reprodução observado DURANTE o briefing.
      maxMusicTime = Math.max(maxMusicTime, musicState.t);
      if (musicState.t > 0) musicEverUnpaused = true;
      if (musicState.t > 0) {
        minVolumeSeen =
          minVolumeSeen === null ? musicState.vol : Math.min(minVolumeSeen, musicState.vol);
        // O controlador sobe até 0.55; ducking derruba para 0.1.
        if (musicState.vol < 0.4) duckingSeen = true;
      }
    }
    if (snap.music) musicIndicator = true;
    if (snap.step) stages.add(snap.step);
    if (snap.caption && snap.caption !== "\u00A0" && !seenCaptions.includes(snap.caption)) {
      seenCaptions.push(snap.caption);
      out.push(`      [${((Date.now() - t0) / 1000).toFixed(0)}s] ${snap.step ?? "?"} :: ${snap.caption.slice(0, 110)}`);
    }
    if (snap.ui) break;
    await sleep(700);
  }
  // Último snapshot = estado pós-fadeOutAndStop (t zerado, pausado).
  musicFinalState = musicState;

  check(
    "Música requisitou /api/briefing/music",
    Boolean(musicState),
    musicState ? `src=${musicState.src.slice(-40)}` : "elemento não encontrado"
  );
  check(
    "Requisição HTTP da música capturada (CDP)",
    musicRequests.some((r) => r.fase === "enviada"),
    musicRequests.map((r) => `${r.fase}${r.status ? ":" + r.status : ""}`).join(" / ") || "nenhuma"
  );
  const musicResp = musicRequests.find((r) => r.fase === "resposta");
  check(
    "Resposta da música foi 200/206 com Content-Type de áudio",
    Boolean(musicResp && [200, 206].includes(musicResp.status) && /^audio\//.test(musicResp.ct ?? "")),
    musicResp ? `${musicResp.status} ${musicResp.ct} cl=${musicResp.cl}` : "sem resposta"
  );
  // O estado FINAL é pós-fade-out (t=0, pausado) — o pico foi guardado
  // durante o briefing em maxMusicTime/musicEverUnpaused.
  check(
    "Música TOCOU de verdade (currentTime avançou durante o briefing)",
    Boolean(musicEverUnpaused && maxMusicTime > 0),
    `picoT=${maxMusicTime}s | estadoFinal: t=${musicFinalState?.t ?? "n/d"}s paused=${musicFinalState?.paused ?? "n/d"} (pós fade-out)`
  );
  check(
    "Música em loop (fundo contínuo)",
    Boolean(musicState && musicState.loop === true),
    musicState ? `loop=${musicState.loop}` : "sem estado"
  );
  check(
    "Música sem erro de mídia",
    Boolean(musicState && (musicState.err === null || musicState.err === undefined)),
    musicState ? `code=${musicState.err}` : "sem estado"
  );
  check(
    "Música encerrada com fade-out ao final (pausada após ETAPA 5)",
    Boolean(musicFinalState && musicFinalState.paused === true),
    `final: t=${musicFinalState?.t ?? "n/d"}s paused=${musicFinalState?.paused ?? "n/d"}`
  );
  check("Indicador 'BACK IN BLACK — AC/DC' exibido", musicIndicator);
  check(
    "Ducking observado (volume abaixou durante a fala)",
    Boolean(duckingSeen),
    `volumeMínimoVisto=${minVolumeSeen ?? "n/d"}`
  );

  check("5 etapas percorridas", stages.size >= 5, [...stages].join(" / "));
  check(
    "5ª etapa (ENCERRAMENTO) alcançada",
    [...stages].some((s) => /ENCERRAMENTO/.test(s)),
    [...stages].join(" / ")
  );

  // ---- notícias: o cerne do Problema 2 ----
  const newsCaption = seenCaptions.find((c) => /notícia|notícias/i.test(c) && !/ETAPA/.test(c));
  check("ETAPA 4 anunciou ALGUMA notícia", Boolean(newsCaption), newsCaption?.slice(0, 100) ?? "nenhuma legenda de notícia");
  check(
    "ETAPA 4 NÃO caiu no 'Não encontrei nenhuma notícia'",
    Boolean(newsCaption) && !/Não encontrei nenhuma notícia/i.test(newsCaption),
    newsCaption?.slice(0, 120) ?? ""
  );

  // ---- saudação e encerramento literais da spec ----
  check(
    "ETAPA 1 saudação literal da spec",
    seenCaptions.some((c) => c.startsWith("Olá, senhor. Nada exige interromper seu dia antes do deploy."))
  );
  check(
    "ETAPA 5 encerramento literal da spec",
    seenCaptions.some((c) => c.startsWith("O que temos para hoje senhor? Quero manter o foco naquilo que é nossa prioridade."))
  );

  // ---- transição para a interface principal ----
  const finalState = await evalJs(
    ws,
    `(() => ({ ui: Boolean(document.querySelector('.cc-grid')), overlay: Boolean(document.querySelector('.bo')) }))()`
  );
  check("Interface principal ABERTA ao final", finalState.ui === true);
  check("Overlay do briefing REMOVIDO", finalState.overlay === false);

  out.push(`      legendas únicas vistas: ${seenCaptions.length}`);
} catch (error) {
  check("execução do E2E", false, String(error.message));
} finally {
  try {
    ws?.close();
  } catch { /* já fechado */ }
  try {
    chrome.kill();
  } catch { /* já encerrado */ }
}

console.log(out.join("\n"));
console.log(
  `\n${fail.length === 0 ? "E2E: TODOS OS CHECKS PASSARAM" : `E2E: ${fail.length} FALHA(S): ${fail.join(" | ")}`}`
);
process.exit(fail.length === 0 ? 0 : 1);
