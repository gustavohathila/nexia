const BASE = "/api";

class ApiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(`${BASE}${path}`, {
      headers: { "Content-Type": "application/json", ...options.headers },
      ...options,
    });
  } catch {
    throw new ApiError(
      "BACKEND_UNREACHABLE",
      "Não foi possível conectar ao servidor. Verifique se o backend está em execução."
    );
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    /* corpo sem JSON */
  }
  if (!response.ok) {
    const error = data?.error;
    throw new ApiError(
      error?.code ?? "HTTP_ERROR",
      error?.message ?? `O servidor respondeu com erro ${response.status}.`
    );
  }
  return data;
}

export function getHealth() {
  return request("/health");
}

/**
 * GET /api/weather — Fase 4.1, Etapa C.
 * Toda comunicação meteorológica passa pelo backend (nenhuma chamada
 * direta ao Open-Meteo). `signal` permite cancelar a requisição.
 */
export function getWeather({ signal } = {}) {
  return request("/weather", { signal });
}

/**
 * GET /api/news — Fase 4.2, Etapa C.
 * Toda comunicação de notícias passa pelo backend (nenhuma chamada direta
 * a feeds RSS). `signal` permite cancelar a requisição.
 */
export function getNews({ signal } = {}) {
  return request("/news", { signal });
}

/**
 * GET /api/news/article — leitura de matérias (expansão da Fase 4.2).
 * Busca o conteúdo de UMA matéria para a página de leitura interna.
 * `url` é a URL pública da publicação (validada rigorosamente no backend).
 */
export function getArticle({ url, signal } = {}) {
  return request(`/news/article?url=${encodeURIComponent(url ?? "")}`, { signal });
}

/**
 * Envia mensagens e consome o stream NDJSON do backend.
 * onEvent recebe {type:'start'|'delta'|'done'|'cancelled'|'error', ...}.
 */
export async function streamChat({ model, messages, signal, onEvent }) {
  let response;
  try {
    response = await fetch(`${BASE}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages }),
      signal,
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new ApiError(
      "BACKEND_UNREACHABLE",
      "Não foi possível conectar ao servidor local. Verifique se o backend está em execução."
    );
  }

  if (!response.ok) {
    let data = null;
    try {
      data = await response.json();
    } catch {
      /* corpo sem JSON */
    }
    const error = data?.error;
    throw new ApiError(
      error?.code ?? "HTTP_ERROR",
      error?.message ?? `O servidor respondeu com erro ${response.status}.`
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let streamError = null;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex;
      while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        if (!line) continue;
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (event.type === "error") {
          streamError = new ApiError(event.code ?? "STREAM_ERROR", event.message ?? "Falha na geração.");
        }
        onEvent(event);
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }

  if (streamError) throw streamError;
}

/**
 * POST /api/tts — voz: sintetiza UM trecho em áudio.
 *
 * Devolve `{ url, provider }`: a object URL (blob) pronta para a fila de
 * reprodução e QUAL mecanismo gerou o áudio (header X-TTS-Provider do
 * backend: "edge" | "elevenlabs" | "cache") — o indicador discreto da UI.
 * As chaves/credenciais ficam no backend: aqui só trafega o texto.
 *
 * @param {string} text
 * @param {object} [options]
 * @param {AbortSignal} [options.signal]
 * @param {boolean} [options.cache] true → permite cache no backend (APENAS
 *   falas fixas: saudação/encerramento do briefing; nunca dados dinâmicos)
 * @returns {Promise<{url: string, provider: string}>}
 */
export async function fetchTtsAudio(text, { signal, cache = false } = {}) {
  let response;
  try {
    response = await fetch(`${BASE}/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cache ? { text, cache: true } : { text }),
      signal,
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new ApiError(
      "BACKEND_UNREACHABLE",
      "Não foi possível conectar ao servidor local para gerar áudio."
    );
  }
  if (!response.ok) {
    let data = null;
    try {
      data = await response.json();
    } catch {
      /* corpo sem JSON */
    }
    const error = data?.error;
    throw new ApiError(
      error?.code ?? "TTS_ERROR",
      error?.message ?? `Falha ao gerar áudio (HTTP ${response.status}).`
    );
  }
  let blob = null;
  try {
    blob = await response.blob();
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new ApiError("TTS_ERROR", "Falha ao ler o áudio gerado.");
  }
  if (!blob || blob.size === 0) {
    throw new ApiError("TTS_EMPTY", "O áudio gerado está vazio.");
  }
  const provider = (response.headers?.get?.("X-TTS-Provider") || "desconhecido").toLowerCase();
  return { url: URL.createObjectURL(blob), provider };
}

/**
 * POST /api/briefing/translate — tradução da notícia do briefing
 * (Correção 3 — etapa 4 em português).
 *
 * Envia { title, summary, source } em inglês e devolve { ok, title, summary }
 * já em pt-BR. Qualquer falha é tratada pelo chamador (frase curta em pt-BR
 * no lugar): o texto original em inglês NUNCA segue para o TTS.
 *
 * @param {object} payload
 * @param {string} payload.title
 * @param {string} [payload.summary]
 * @param {string|null} [payload.source] nome da fonte (preservado na fala)
 * @param {object} [options]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ok: boolean, title: string, summary: string}>}
 */
export function fetchBriefingTranslate(
  { title, summary = "", source = null } = {},
  { signal } = {}
) {
  return request("/briefing/translate", {
    method: "POST",
    body: JSON.stringify({ title, summary, source }),
    signal,
  });
}

/**
 * Agenda interna (Fase 6) — SQLite local, 100% offline.
 * O backend é o único dono do banco: aqui só trafegam dados públicos
 * (status/lista) e ids de operações pendentes (nunca parâmetros crus).
 */
export function getAgendaStatus({ signal } = {}) {
  return request("/agenda/status", { signal });
}

/** Lista compromissos com filtros (period=today|tomorrow|week|month|upcoming). */
export function listAgendaEvents(params = {}, { signal } = {}) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") qs.set(key, String(value));
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return request(`/agenda/events${suffix}`, { signal });
}

/** Detalhe de UM compromisso. */
export function getAgendaEvent(id, { signal } = {}) {
  return request(`/agenda/events/${encodeURIComponent(id)}`, { signal });
}

/**
 * PREPARA uma operação (valida e cria o pendente) — NÃO escreve nada.
 * A escrita só acontece em confirmAgendaOperation (uso único, id congelado).
 */
export function prepareAgendaOperation(body, { signal } = {}) {
  return request("/agenda/operations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    signal,
  });
}

/** Visão pública de uma operação pendente (para re-sincronizar estados). */
export function getAgendaOperation(id, { signal } = {}) {
  return request(`/agenda/pending/${encodeURIComponent(id)}`, { signal });
}

/** Executa a escrita UMA vez (o backend valida id/expiracao/uso único). */
export function confirmAgendaOperation(id, { signal } = {}) {
  return request(`/agenda/pending/${encodeURIComponent(id)}/confirm`, { method: "POST", signal });
}

/** Cancela a operação pendente (estado final "cancelled", sem efeito). */
export function cancelAgendaOperation(id, { signal } = {}) {
  return request(`/agenda/pending/${encodeURIComponent(id)}/cancel`, { method: "POST", signal });
}

export const MAX_INPUT_LENGTH = 8000;
export const MAX_CONTEXT_MESSAGES = 24;


/**
 * POST /api/export — gera arquivo (csv/txt/md/pdf) e retorna blob para download.
 */
export async function exportFile({ format, filename, content, title, columns, rows }) {
  let response;
  try {
    response = await fetch(`${BASE}/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ format, filename, content, title, columns, rows }),
    });
  } catch {
    throw new ApiError(
      "BACKEND_UNREACHABLE",
      "Não foi possível conectar ao servidor local. Verifique se o backend está em execução."
    );
  }
  if (!response.ok) {
    let data = null;
    try { data = await response.json(); } catch { /* ignore */ }
    const error = data?.error;
    throw new ApiError(error?.code ?? "EXPORT_ERROR", error?.message ?? `Erro ${response.status} ao exportar.`);
  }
  const blob = await response.blob();
  const cd = response.headers.get("Content-Disposition") || "";
  const m = cd.match(/filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i);
  const name = decodeURIComponent(m?.[1] || m?.[2] || (filename || "arquivo"));
  return { blob, filename: name };
}
