import http from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { applyCors } from "./middleware/cors.js";
import { handleHealth, handleModels, sendJson } from "./routes/health.js";
import { handleChat } from "./routes/chat.js";
import { handleWeather } from "./routes/weather.js";
import { handleNews, handleArticle } from "./routes/news.js";
import { handleAgenda } from "./routes/agenda.js";
import { handleTts } from "./routes/tts.js";
import { handleBriefingMusic, handleBriefingTranslate } from "./routes/briefing.js";
import { handleExport } from "./routes/export.js";
import { seedDemoEvents } from "./services/agenda/seed.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIST = path.resolve(__dirname, "../../client/dist");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

function serveStatic(req, res, pathname) {
  if (!existsSync(CLIENT_DIST)) return false;
  let filePath = path.join(CLIENT_DIST, path.normalize(pathname).replace(/^([/\\])+/, ""));
  if (!filePath.startsWith(CLIENT_DIST)) return false;
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    filePath = path.join(CLIENT_DIST, "index.html");
    if (!existsSync(filePath)) return false;
  }
  const ext = path.extname(filePath);
  res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream" });
  createReadStream(filePath).pipe(res);
  return true;
}

const server = http.createServer(async (req, res) => {
  try {
    if (applyCors(req, res)) return;

    const url = new URL(req.url, `http://${req.headers.host ?? "localhost"}`);
    const { pathname } = url;

    if (req.method === "GET" && pathname === "/api/health") {
      await handleHealth(req, res);
      return;
    }
    if (req.method === "GET" && pathname === "/api/models") {
      await handleModels(req, res);
      return;
    }
    if (req.method === "GET" && pathname === "/api/weather") {
      await handleWeather(req, res, url);
      return;
    }
    if (req.method === "GET" && pathname === "/api/news") {
      await handleNews(req, res, url);
      return;
    }
    if (req.method === "GET" && pathname === "/api/news/article") {
      await handleArticle(req, res, url);
      return;
    }
    if (req.method === "POST" && pathname === "/api/chat") {
      await handleChat(req, res);
      return;
    }
    if (req.method === "POST" && pathname === "/api/tts") {
      await handleTts(req, res);
      return;
    }
    // Tradução da notícia do briefing (Correção 3 — etapa 4 em pt-BR).
    if (req.method === "POST" && pathname === "/api/briefing/translate") {
      await handleBriefingTranslate(req, res);
      return;
    }
    // Protocolo de inicialização: música de fundo local (opcional).
    if ((req.method === "GET" || req.method === "HEAD") && pathname === "/api/briefing/music") {
      handleBriefingMusic(req, res);
      return;
    }
    // Exportação de arquivos (CSV/PDF/TXT/MD) para download.
    if (req.method === "POST" && pathname === "/api/export") {
      await handleExport(req, res);
      return;
    }
    if (pathname === "/api/agenda" || pathname.startsWith("/api/agenda/")) {
      await handleAgenda(req, res, url);
      return;
    }
    if (pathname.startsWith("/api/")) {
      sendJson(res, 404, {
        error: { code: "NOT_FOUND", message: "Rota não encontrada." },
      });
      return;
    }
    if (req.method === "GET" && serveStatic(req, res, pathname)) return;

    sendJson(res, 404, { error: { code: "NOT_FOUND", message: "Rota não encontrada." } });
  } catch (error) {
    console.error("[server] erro inesperado:", error.message);
    if (!res.headersSent) {
      sendJson(res, 500, {
        error: { code: "INTERNAL", message: "Erro interno do servidor." },
      });
    } else {
      res.destroy();
    }
  }
});

// Seed de demonstração (4 eventos fictícios FEPROTEC, nov/2026): idempotente
// — verifica existência antes de inserir, nunca duplica nem toca em outros
// eventos. Falha aqui NUNCA impede o backend de subir.
if (config.agenda.enabled) {
  try {
    const seeded = seedDemoEvents();
    if (seeded.created > 0) {
      console.log(`Agenda: ${seeded.created} evento(s) de demonstração cadastrado(s).`);
    }
  } catch (error) {
    console.warn(`Agenda: seed de demonstração pulado (${error?.code ?? "ERRO"}).`);
  }
}

server.listen(config.port, config.host, () => {
  console.log(`NexIA server em http://${config.host}:${config.port}`);
  if (config.localMode) {
    console.log(`Modo local isolado (NexIA_LOCAL_MODE=true): Ollama ${config.ollamaUrl} | Modelo: ${config.ollamaModel}`);
  } else {
    console.log(
      `Provedor: OpenRouter exclusivo | Modelo: ${config.openRouter.model || "(não configurado — defina OPENROUTER_MODEL)"}`
    );
  }
  if (existsSync(CLIENT_DIST)) {
    console.log(`Servindo interface de ${CLIENT_DIST}`);
  }
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  });
}
