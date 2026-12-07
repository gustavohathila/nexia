/**
 * Smoke de integração do App (Fase 8) — não faz parte da suíte npm.
 * Uso: node scripts/app-smoke.mjs (roda na pasta client/)
 *
 * Renderiza o App INTEIRO com react-dom/server na fase "boot" e verifica
 * que aparece APENAS a primeira tela (núcleo + botão + checkbox), sem a
 * interface principal. O Vite transforma o JSX; os globals de navegador
 * ausentes no Node são simulados só o suficiente para o render.
 */
import { createServer } from "vite";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// --- globals de navegador usados durante o render (fora de efeitos) ---
class FakeAudio {
  constructor() {
    this.volume = 1;
    this.loop = false;
    this.preload = "";
    this.src = "";
    this.paused = true;
    this.currentTime = 0;
  }
  addEventListener() {}
  removeEventListener() {}
  play() { return Promise.resolve(); }
  pause() { this.paused = true; }
  load() {}
  removeAttribute(name) { if (name === "src") this.src = ""; }
}
globalThis.Audio = FakeAudio;
globalThis.localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  logLevel: "error",
});

const { default: App } = await server.ssrLoadModule("/src/App.jsx");

const h = React.createElement;
const out = [];
let failures = 0;
const check = (label, ok) => {
  out.push(`${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) failures += 1;
};

const html = renderToStaticMarkup(h(App));
out.push("=== App renderizado (fase boot) ===");

check("renderiza sem exceção", html.length > 0);
check("tem botão INICIAR JARVIS", html.includes("INICIAR JARVIS"));
check("tem checkbox 'Pular animação'", html.includes("Pular animação"));
check("tem o núcleo (classe jc)", html.includes('class="jc"'));
check("estado inicial STANDBY", html.includes("Aguardando inicialização"));
check("NÃO renderiza a interface principal", !html.includes("cc-grid"));
check("NÃO renderiza o chat", !html.includes('class="hist"') && !html.includes("cc-right"));
check("NÃO renderiza cabeçalho do sistema", !html.includes("sh-brand"));
check("NÃO renderiza sidebar", !html.includes('class="lc"'));
check("NÃO renderiza painel do clima", !html.includes("wp-card"));

await server.close();
console.log(out.join("\n"));
console.log(`\n${failures === 0 ? "TODOS OS CHECKS PASSARAM" : `${failures} CHECK(S) FALHARAM`}`);
process.exit(failures === 0 ? 0 : 1);
