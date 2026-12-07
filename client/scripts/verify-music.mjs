/**
 * Validação Fase 8 — MÚSICA de ponta a ponta (script manual).
 * Uso: node scripts/verify-music.mjs [porta] [urlMusica]
 *
 * Parte 1 (HTTP): GET, HEAD, Content-Type, Content-Length, Range e
 *                 integridade RIFF/WAVE do corpo.
 * Parte 2 (NAVEGADOR REAL): abre o Chrome de verdade e confirma que o
 *                 <audio> DECODIFICA, chama play() e AVANÇA o relógio —
 *                 retornar 200 não basta.
 *
 * O Chrome relata por HTTP (em vez de --dump-dom + --virtual-time-budget,
 * que acelera timers mas NÃO o currentTime real do áudio).
 */
import { spawn } from "node:child_process";
import http from "node:http";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";

const MUSIC_PORT = process.argv[2] ?? "3097";
const MUSIC_URL =
  process.argv[3] ?? `http://127.0.0.1:${MUSIC_PORT}/api/briefing/music`;

const out = [];
const fail = [];
const check = (label, ok, extra = "") => {
  out.push(`${ok ? "ok  " : "FAIL"} ${label}${extra ? ` — ${extra}` : ""}`);
  if (!ok) fail.push(label);
};

/* ------------------------- Parte 1 · HTTP --------------------------- */
out.push("=== Parte 1 · HTTP ===");

function request(headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(MUSIC_URL, { method: "GET", headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () =>
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) })
      );
    });
    req.on("error", reject);
    req.end();
  });
}

function head() {
  return new Promise((resolve, reject) => {
    const req = http.request(MUSIC_URL, { method: "HEAD" }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () =>
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) })
      );
    });
    req.on("error", reject);
    req.end();
  });
}

let audioSize = 0;
try {
  const get = await request();
  audioSize = Number(get.headers["content-length"]);
  check("GET /api/briefing/music -> 200", get.status === 200, `status=${get.status}`);
  const ct = get.headers["content-type"] ?? "";
  check("Content-Type é áudio", /^(audio\/|application\/octet-stream)/.test(ct), `ct=${ct}`);
  check(
    "Content-Length == corpo enviado",
    Number.isFinite(audioSize) && audioSize === get.body.length,
    `header=${audioSize} body=${get.body.length}`
  );
  check("Accept-Ranges: bytes", get.headers["accept-ranges"] === "bytes");

  const magic = get.body.subarray(0, 4).toString("latin1");
  check(
    "Corpo é áudio real (RIFF/ID3/0xFF)",
    magic === "RIFF" || magic === "ID3" || (magic.charCodeAt(0) === 0xff && (get.body[1] & 0xe0) === 0xe0),
    `magic=${JSON.stringify(magic)}`
  );

  const h = await head();
  check("HEAD -> 200", h.status === 200, `status=${h.status}`);
  check("HEAD sem corpo", h.body.length === 0, `body=${h.body.length}`);
  check("HEAD Content-Length == GET", Number(h.headers["content-length"]) === audioSize);

  const part = await request({ Range: "bytes=0-99" });
  check("Range -> 206", part.status === 206, `status=${part.status}`);
  check("Range corpo = 100 bytes", part.body.length === 100, `body=${part.body.length}`);
  check(
    "Content-Range coerente",
    part.headers["content-range"] === `bytes 0-99/${audioSize}`,
    `cr=${part.headers["content-range"]}`
  );
  check("Trecho == início do arquivo", part.body.equals(get.body.subarray(0, 100)));

  const bad = await request({ Range: "bytes=999999999-1000000000" });
  check("Range inválido -> 416", bad.status === 416, `status=${bad.status}`);
} catch (error) {
  check("requisições HTTP", false, String(error.message));
}

/* --------------------- Parte 2 · navegador real ---------------------- */
out.push("\n=== Parte 2 · Chrome real (decode + play) ===");

const CHROME = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
].find((p) => existsSync(p));

if (!CHROME) {
  out.push("SKIP  Chrome não encontrado");
  fail.push("reprodução real no navegador");
} else {
  let resolveReport;
  const reported = new Promise((res) => {
    resolveReport = res;
  });

  const PAGE_HTML = `<!doctype html><meta charset="utf-8"><title>TESTE AUDIO</title>
<body style="font:14px monospace;background:#111;color:#eee"><p id="log">…</p>
<audio id="a" preload="auto" loop></audio>
<script>
const a = document.getElementById('a');
const log = document.getElementById('log');
const steps = [];
const say = (s) => { steps.push(s); log.textContent = steps.join(' | '); };
const result = { steps, userAgent: navigator.userAgent };
(async () => {
  try {
    a.src = ${JSON.stringify(MUSIC_URL)};
    say('src-set');
    const canPlay = await new Promise((res) => {
      if (a.readyState >= 1) return res(true);
      a.addEventListener('loadedmetadata', () => res(true), { once: true });
      a.addEventListener('error', () => res(false), { once: true });
      setTimeout(() => res(false), 8000);
    });
    result.canPlay = canPlay;
    result.duration = Number.isFinite(a.duration) ? a.duration : null;
    result.mediaError = a.error ? a.error.code : null;
    say('metadata:' + canPlay + ' dur=' + result.duration);
    if (!canPlay) throw new Error('metadados não carregaram');

    const volAntes = a.volume;
    await a.play();
    say('play-resolved');
    result.playResolved = true;

    // No Chrome headless o relógio do áudio só começa a mover após ~1,6s de
    // atraso, e --mute-audio o atrasa ainda mais. Faz POLLING (espera real,
    // sem virtual-time) até currentTime avançar ou estourar o limite.
    const limite = 12000;
    const inicio = performance.now();
    while (a.currentTime <= 0 && performance.now() - inicio < limite) {
      await new Promise((r) => setTimeout(r, 250));
    }
    result.currentTime = a.currentTime;
    result.paused = a.paused;
    result.readyState = a.readyState;
    result.esperaMs = Math.round(performance.now() - inicio);
    say('t=' + a.currentTime.toFixed(2) + ' paused=' + a.paused + ' espera=' + result.esperaMs + 'ms');

    // Simula o DUCKING do briefing (mesma API usada por createMusicController).
    a.volume = 0.1;
    result.ducked = a.volume === 0.1;
    a.volume = volAntes;
    say('duck-ok');

    if (!a.paused) a.pause();
    result.ok = result.currentTime > 0 && result.playResolved && !result.mediaError;
  } catch (e) {
    result.ok = false;
    result.playError = e.name + ': ' + e.message;
    say('ERRO ' + result.playError);
  }
  try {
    await fetch('/report', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(result),
    });
    say('reportado');
  } catch (e) { say('falha-report'); }
})();
</script></body>`;

  const REPORT_PORT = Number(MUSIC_PORT) + 41;
  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/report") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("ok");
        try {
          resolveReport(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          resolveReport({ ok: false, parseError: true });
        }
      });
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PAGE_HTML);
  });

  await new Promise((r) => server.listen(REPORT_PORT, "127.0.0.1", r));

  const profile = path.join(os.tmpdir(), `jarvis-audio-${Date.now()}`);
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--autoplay-policy=no-user-gesture-required",
      // Sem --mute-audio: ele atrasa bastante o relógio do áudio no headless.
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      `http://127.0.0.1:${REPORT_PORT}/`,
    ],
    { stdio: "ignore", detached: false }
  );

  const timeout = new Promise((r) => setTimeout(() => r(null), 60000));
  const r = await Promise.race([reported, timeout]);

  try {
    chrome.kill();
  } catch { /* já encerrado */ }
  server.close();

  if (!r) {
    check("Chrome reportou resultado", false, "timeout de 45s sem resposta");
  } else {
    out.push(`      user-agent: ${(r.userAgent ?? "").slice(0, 60)}…`);
    out.push(`      passos: ${(r.steps ?? []).join(" | ")}`);
    check("Navegador carregou os metadados", r.canPlay === true, `mediaError=${r.mediaError}`);
    check("Duração decodificada", typeof r.duration === "number" && r.duration > 0, `dur=${r.duration}`);
    check("a.play() resolveu", r.playResolved === true, r.playError ?? "");
    check(
      "Áudio REALMENTE avançou (currentTime > 0)",
      typeof r.currentTime === "number" && r.currentTime > 0,
      `t=${r.currentTime}`
    );
    check("Elemento não estava pausado durante a leitura", r.paused === false);
    check("Sem erro de mídia", r.mediaError === null || r.mediaError === undefined, `code=${r.mediaError}`);
    check("Volume ajustável (ducking possível)", r.ducked === true);
    check("Cadeia completa confirmada pelo navegador", r.ok === true);
  }
}

console.log(out.join("\n"));
console.log(
  `\n${fail.length === 0 ? "TODOS OS CHECKS PASSARAM" : `${fail.length} FALHA(S): ${fail.join(" | ")}`}`
);
process.exit(fail.length === 0 ? 0 : 1);
