import { createReadStream, existsSync, statSync } from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { routeChat } from "../services/router.js";
import { sendJson } from "./health.js";

/**
 * GET /api/briefing/music — Protocolo de inicialização (Fase 8).
 *
 * Serve o arquivo de ÁUDIO LOCAL usado como fundo do briefing. O caminho vem
 * exclusivamente de `BRIEFING_MUSIC_FILE` (server/.env): o cliente NUNCA
 * informa caminho, diretório nem nome — não há input a validar e nenhum
 * caminho de arquivo trafega na rede (anti path-traversal por construção).
 *
 * Música é opcional por design: sem configuração ou com o arquivo ausente a
 * rota responde 404 com código estável e o protocolo continua SEM música,
 * sem erro e sem tentativa de download (direitos autorais do usuário).
 *
 * Mapa de status:
 * - 200 → stream completo (sem cabeçalho Range)
 * - 206 → trecho solicitado (Range válido)
 * - 206/416 → Range malformado ou fora do arquivo
 * - 404 → MUSIC_NOT_CONFIGURED / MUSIC_NOT_FOUND / MUSIC_NOT_A_FILE
 * - 405 → método diferente de GET/HEAD
 * - 500 → erro inesperado (nunca vaza caminho interno)
 */

/** MIME por extensão. Extensão desconhecida → octet-stream (o áudio toca). */
const MIME = Object.freeze({
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".webm": "audio/webm",
});

function contentTypeFor(filePath) {
  return MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

/** Resolve o arquivo configurado. Devolve { file, stat } ou { error }. */
function resolveMusicFile() {
  const configured = config.briefing?.musicFile ?? "";
  if (!configured) {
    // DIAGNÓSTICO: configuração ausente é a causa mais comum de "não toca".
    console.warn("[briefing][musica] BRIEFING_MUSIC_FILE ausente — briefing segue sem música.");
    return { error: { code: "MUSIC_NOT_CONFIGURED", message: "Música de inicialização não configurada (BRIEFING_MUSIC_FILE)." } };
  }
  // path.resolve apenas normaliza o valor vindo do .env (sem input externo).
  const file = path.resolve(configured);
  if (!existsSync(file)) {
    console.warn(`[briefing][musica] arquivo inexistente (nome: ${path.basename(file)}) — briefing segue sem música.`);
    return { error: { code: "MUSIC_NOT_FOUND", message: "Arquivo de música de inicialização não encontrado." } };
  }
  let stat;
  try {
    stat = statSync(file);
  } catch {
    console.warn(`[briefing][musica] falha ao ler o arquivo (nome: ${path.basename(file)}).`);
    return { error: { code: "MUSIC_NOT_FOUND", message: "Arquivo de música de inicialização não encontrado." } };
  }
  if (!stat.isFile()) {
    console.warn(`[briefing][musica] o caminho configurado não é um arquivo (nome: ${path.basename(file)}).`);
    return { error: { code: "MUSIC_NOT_A_FILE", message: "O caminho configurado não aponta para um arquivo de áudio." } };
  }
  return { file, stat };
}

/**
 * Interpreta um cabeçalho Range único ("bytes=início-fim").
 * @returns {null|{start:number,end:number}|{invalid:true}}
 *   null → sem Range (responde 200 com o arquivo inteiro).
 */
export function parseRange(header, size) {
  if (typeof header !== "string" || header.trim() === "") return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return { invalid: true };
  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return { invalid: true };

  let start;
  let end;
  if (rawStart === "") {
    // Sufixo: últimos N bytes ("bytes=-500")
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === "" ? size - 1 : Number(rawEnd);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return { invalid: true };
  }
  if (start > end || start >= size) return { invalid: true };
  return { start, end: Math.min(end, size - 1) };
}

/**
 * Diagnóstico de requisição: registra o PRIMEIRO resultado por processo e
 * sempre um erro. Evita spam, porque o <audio> faz várias requisições Range.
 */
let loggedOutcome = false;
function logOutcome(status, { method = "GET", bytes = null } = {}) {
  const isError = status >= 400;
  if (!isError && loggedOutcome) return;
  loggedOutcome = true;
  const detail = bytes !== null ? ` bytes=${bytes}` : "";
  const line = `[briefing][musica] ${method} -> ${status}${detail}`;
  if (isError) console.warn(line);
  else console.log(line);
}

export function handleBriefingMusic(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    logOutcome(405, { method: req.method });
    sendJson(res, 405, {
      error: { code: "METHOD_NOT_ALLOWED", message: "Método não permitido." },
    });
    return;
  }

  const resolved = resolveMusicFile();
  if (resolved.error) {
    logOutcome(404, { method: req.method });
    sendJson(res, 404, { error: resolved.error });
    return;
  }

  const { file, stat } = resolved;
  const contentType = contentTypeFor(file);
  const baseHeaders = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };

  const range = parseRange(req.headers?.range, stat.size);

  if (range && range.invalid) {
    logOutcome(416, { method: req.method });
    res.writeHead(416, {
      ...baseHeaders,
      "Content-Range": `bytes */${stat.size}`,
    });
    res.end();
    return;
  }

  if (range) {
    const length = range.end - range.start + 1;
    logOutcome(206, { method: req.method, bytes: length });
    res.writeHead(206, {
      ...baseHeaders,
      "Content-Range": `bytes ${range.start}-${range.end}/${stat.size}`,
      "Content-Length": String(length),
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    createReadStream(file, { start: range.start, end: range.end })
      .on("error", () => res.destroy())
      .pipe(res);
    return;
  }

  logOutcome(200, { method: req.method, bytes: stat.size });
  res.writeHead(200, {
    ...baseHeaders,
    "Content-Length": String(stat.size),
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  createReadStream(file)
    .on("error", () => res.destroy())
    .pipe(res);
}

/* =================== tradução da notícia (Correção 3) =================== */

/**
 * POST /api/briefing/translate — prepara a NOTÍCIA da etapa 4 em pt-BR.
 *
 * O RSS chega em inglês e a fala do briefing é em português (Correção 3):
 * este endpoint traduz {title, summary} ANTES de o texto chegar ao TTS.
 *
 * Regras:
 * - Reusa a infraestrutura de IA existente (routeChat → OpenRouter
 *   streamChat), sem alterar nenhum módulo de provedor e sem nova
 *   dependência. A chave permanece exclusivamente no backend.
 * - Nome próprio/marca/fonte (ex.: "Ars Technica") NÃO é traduzido e
 *   números/fatos são preservados — exigido no prompt e verificado aqui.
 * - A resposta precisa ser JSON com título não vazio; caso contrário o
 *   endpoint devolve erro EXPLÍCITO e o cliente fala uma frase curta em
 *   pt-BR no lugar — o texto em inglês nunca é lido em voz alta.
 * - Desconexão do cliente aborta a chamada ao provedor (AbortError).
 */

const TRANSLATE_BODY_LIMIT = 32 * 1024;

const TRANSLATE_LIMITS = Object.freeze({ title: 600, summary: 2000, source: 160 });

/** Códigos estáveis → mensagem segura (sem segredos) para o cliente. */
const TRANSLATE_ERROR_MESSAGES = {
  OPENROUTER_CONFIG: "Provedor online mal configurado no backend.",
  OPENROUTER_DISABLED: "Provedor online desativado.",
  OPENROUTER_UNREACHABLE: "O provedor online não está acessível.",
  OPENROUTER_TIMEOUT: "O provedor online demorou demais para responder.",
  OPENROUTER_RATE_LIMIT: "O provedor online atingiu o limite de requisições.",
  OPENROUTER_AUTH: "Credencial do provedor online recusada.",
  OPENROUTER_INSUFFICIENT_CREDITS: "Créditos insuficientes no OpenRouter.",
  OPENROUTER_HTTP: "O provedor online respondeu com erro.",
  OPENROUTER_EMPTY: "O provedor online retornou uma resposta vazia.",
  OPENROUTER_MALFORMED: "O provedor online retornou uma resposta malformada.",
  MODEL_NOT_FOUND: "Modelo não encontrado no Ollama.",
  OLLAMA_UNREACHABLE: "O Ollama não está acessível.",
  IDLE_TIMEOUT: "O Ollama parou de responder.",
};

const TRANSLATE_SYSTEM_PROMPT = [
  "Você é o tradutor de notícias do briefing do J.A.R.V.I.S.",
  'Receberá JSON com "title", "summary" e "source" de uma notícia em inglês.',
  "Traduza title e summary para português brasileiro natural, prontos para serem LIDOS EM VOZ ALTA.",
  "Regras obrigatórias:",
  '1. NÃO traduza nomes próprios, marcas, empresas, produtos, serviços nem o nome da fonte (ex.: "Ars Technica", "OpenAI").',
  "2. Preserve exatamente números, datas, percentuais, valores e fatos: não invente, não omita, não comente.",
  "3. Se um trecho já estiver em português, mantenha-o como está.",
  '4. Responda APENAS com um objeto JSON válido no formato {"title": "...", "summary": "..."} — sem markdown e sem texto fora do JSON.',
].join("\n");

/** Mensagens enviadas ao provedor (pura — testável sem rede). */
export function buildTranslateMessages({ title, summary = "", source = null }) {
  return [
    { role: "system", content: TRANSLATE_SYSTEM_PROMPT },
    { role: "user", content: JSON.stringify({ title, summary, source }) },
  ];
}

/**
 * Lê a resposta do modelo: aceita JSON puro ou cercado por ```/prosa e
 * devolve {title, summary} (título NÃO pode ser vazio). Nunca lança.
 * @param {string} raw
 * @returns {{title: string, summary: string}|null}
 */
export function parseTranslation(raw) {
  if (typeof raw !== "string") return null;
  const text = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const title = typeof parsed.title === "string" ? parsed.title.trim() : "";
  if (!title) return null;
  const summary = typeof parsed.summary === "string" ? parsed.summary.trim() : "";
  return {
    title: title.slice(0, TRANSLATE_LIMITS.title),
    summary: summary.slice(0, TRANSLATE_LIMITS.summary),
  };
}

/** Lê o corpo JSON com teto de tamanho (nunca estoura memória). */
function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on("data", (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) {
        reject(
          Object.assign(new Error("Corpo da requisição grande demais."), {
            code: "PAYLOAD_TOO_LARGE",
            status: 413,
          })
        );
        return;
      }
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(
          Object.assign(new Error("JSON inválido."), { code: "INVALID_JSON", status: 400 })
        );
      }
    });
    req.on("error", (error) =>
      reject(Object.assign(error, { code: error.code ?? "BAD_REQUEST", status: 400 }))
    );
  });
}

/** Escreve JSON apenas se a resposta ainda estiver aberta (pós-aborto). */
function reply(res, status, payload) {
  if (res.writableEnded || res.destroyed) return;
  sendJson(res, status, payload);
}

/**
 * POST /api/briefing/translate — handler.
 * @param {object} [deps] injeção para testes { routeChat, routerDeps }
 */
export async function handleBriefingTranslate(req, res, deps = {}) {
  if (req.method !== "POST") {
    sendJson(res, 405, {
      error: { code: "METHOD_NOT_ALLOWED", message: "Método não permitido. Use POST." },
    });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req, TRANSLATE_BODY_LIMIT);
  } catch (error) {
    reply(res, error.status ?? 400, {
      error: { code: error.code ?? "INVALID_JSON", message: error.message },
    });
    return;
  }

  const title = typeof body.title === "string" ? body.title.trim() : "";
  const summary = typeof body.summary === "string" ? body.summary.trim() : "";
  const source =
    typeof body.source === "string" ? body.source.trim().slice(0, TRANSLATE_LIMITS.source) : null;
  if (!title || title.length > TRANSLATE_LIMITS.title || summary.length > TRANSLATE_LIMITS.summary) {
    sendJson(res, 400, {
      error: { code: "INVALID_PAYLOAD", message: "Payload de tradução inválido." },
    });
    return;
  }

  const chat = deps.routeChat ?? routeChat;
  const abort = new AbortController();
  const onClose = () => {
    if (!res.writableFinished) abort.abort();
  };
  res.on("close", onClose);

  try {
    let raw = "";
    const result = await chat({
      messages: buildTranslateMessages({ title, summary, source }),
      signal: abort.signal,
      generation: {
        ...config.generation,
        profile: "translate",
        // Tradução curta e FIEL: cabe título+resumo e não "inventa" giro.
        numPredict: 700,
        temperature: 0.2,
      },
      onData: (event) => {
        if (event?.type === "delta" && typeof event.content === "string") raw += event.content;
      },
      deps: deps.routerDeps,
    });

    const translated = parseTranslation(raw);
    if (!translated) {
      reply(res, 502, {
        error: { code: "TRANSLATE_INVALID", message: "A tradução voltou em formato inesperado." },
      });
      return;
    }
    reply(res, 200, {
      ok: true,
      title: translated.title,
      summary: translated.summary,
      model: result?.model ?? null,
    });
  } catch (error) {
    if (error?.name === "AbortError") return; // cliente desistiu: sem resposta
    const code = error?.code ?? "TRANSLATE_FAILED";
    // Nunca registrar segredos: apenas o código estável.
    console.warn(`[briefing] traducao falhou code=${code}`);
    reply(res, 503, {
      error: {
        code,
        message: TRANSLATE_ERROR_MESSAGES[code] ?? "Não foi possível traduzir a notícia agora.",
      },
    });
  } finally {
    res.off?.("close", onClose);
  }
}
