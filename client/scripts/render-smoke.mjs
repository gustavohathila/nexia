/**
 * Smoke test de renderização (Fase 8) — não faz parte da suíte npm.
 * Uso: node scripts/render-smoke.mjs (roda na pasta client/)
 *
 * Usa o Vite para transformar JSX e renderiza BootScreen/BootOverlay com
 * react-dom/server, verificando o markup real das telas do protocolo.
 * Navegador não é necessário.
 */
import { createServer } from "vite";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  logLevel: "error",
});

const { default: BootScreen } = await server.ssrLoadModule(
  "/src/components/BootScreen/BootScreen.jsx"
);
const { default: BootOverlay } = await server.ssrLoadModule(
  "/src/components/BootOverlay/BootOverlay.jsx"
);

const h = React.createElement;
const out = [];
let failures = 0;
const check = (label, ok) => {
  out.push(`${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) failures += 1;
};

/* ------------------------------ BootScreen ----------------------------- */
const boot = renderToStaticMarkup(h(BootScreen, { coreState: "STANDBY", onStart: () => {} }));
out.push("=== BootScreen (1ª tela) ===");
check("botão INICIAR JARVIS presente", boot.includes("INICIAR JARVIS"));
check("checkbox 'Pular animação' presente", boot.includes("Pular animação"));
check("núcleo central presente (jc)", boot.includes('class="jc"'));
check("variante boot do orbe", boot.includes('data-variant="boot"'));
check("estado STANDBY exibido", boot.includes("Aguardando inicialização"));
const proibidos = ["commandcenter", "copilotchat", "leftsidebar", "weatherpanel", "article reader", "systemheader", "systemfooter"];
for (const p of proibidos) {
  check(`NÃO contém "${p}"`, !boot.toLowerCase().includes(p));
}
// A palavra "agenda" só é permitida no texto de dica (conteúdo do briefing),
// nunca como componente da interface principal.
check("sem painel de agenda renderizado", !/class="[^"]*(agenda|calendar)[^"]*"/i.test(boot));

/* ------------------------------ BootOverlay ---------------------------- */
const over = renderToStaticMarkup(
  h(BootOverlay, {
    stage: "weather",
    caption: "Senhor, começando pelo clima.",
    coreState: "SPEAKING",
    musicOn: true,
    leaving: false,
    onSkip: () => {},
  })
);
out.push("=== BootOverlay (briefing) ===");
check("legenda da etapa exibida", over.includes("Senhor, começando pelo clima."));
check("rótulo ETAPA 2 exibido", over.includes("ETAPA 2"));
check("indicador de música exibido", over.includes("BACK IN BLACK"));
check("botão PULAR presente", over.includes("PULAR"));
check("legenda em aria-live", over.includes('aria-live="polite"'));
check("5 pontos de progresso", (over.match(/<span/g) || []).length >= 5);
check("sem interface principal", !proibidos.some((p) => over.toLowerCase().includes(p)));
check("sem painel de agenda no overlay", !/class="[^"]*(agenda|calendar)[^"]*"/i.test(over));

const overSkip = renderToStaticMarkup(
  h(BootOverlay, {
    stage: "greeting",
    caption: "",
    coreState: "BRIEFING",
    musicOn: false,
    leaving: true,
    onSkip: () => {},
  })
);
check("classe de saída (leaving) aplicada", overSkip.includes("bo-leaving"));
check("sem música → sem indicador de faixa", !overSkip.includes("BACK IN BLACK"));
check("caption vazio não quebra (nbsp)", overSkip.includes("\u00A0"));

await server.close();
console.log(out.join("\n"));
console.log(`\n${failures === 0 ? "TODOS OS CHECKS PASSARAM" : `${failures} CHECK(S) FALHARAM`}`);
process.exit(failures === 0 ? 0 : 1);
