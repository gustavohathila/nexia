import { config } from "../config.js";

export class OllamaError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: options.signal ?? controller.signal });
  } catch (error) {
    if (error.name === "AbortError" && !options.signal?.aborted) {
      throw new OllamaError("OLLAMA_TIMEOUT", "Tempo esgotado ao consultar o Ollama.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function listModels(timeoutMs = config.healthTimeoutMs) {
  let response;
  try {
    response = await fetchWithTimeout(`${config.ollamaUrl}/api/tags`, {}, timeoutMs);
  } catch (error) {
    if (error instanceof OllamaError) throw error;
    throw new OllamaError("OLLAMA_UNREACHABLE", "Não foi possível conectar ao Ollama.");
  }
  if (!response.ok) {
    throw new OllamaError("OLLAMA_ERROR", `Ollama respondeu com erro HTTP ${response.status}.`, response.status);
  }
  const data = await response.json();
  const models = Array.isArray(data.models) ? data.models : [];
  return models
    .map((model) => ({
      name: model.name,
      sizeBytes: model.size ?? 0,
      parameterSize: model.details?.parameter_size ?? null,
      family: model.details?.family ?? null,
      modifiedAt: model.modified_at ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Envia o histórico para o Ollama em streaming.
 * Emite {"type":"delta","content":...} conforme os tokens chegam e
 * finaliza com {"type":"done","metrics":...}.
 */
export async function streamChat({ model, messages, signal, onData, generation }) {
  const startedAt = performance.now();
  let firstDeltaAt = null;

  let response;
  try {
    response = await fetch(`${config.ollamaUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        think: false,
        // Mantém apenas um modelo carregado por vez (descarrega após 5 min).
        keep_alive: generation.keepAlive ?? "5m",
        options: {
          num_ctx: generation.numCtx,
          temperature: generation.temperature,
          num_predict: generation.numPredict,
          ...(generation.topP != null ? { top_p: generation.topP } : {}),
          ...(generation.topK != null ? { top_k: generation.topK } : {}),
        },
      }),
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new OllamaError("OLLAMA_UNREACHABLE", "Não foi possível conectar ao Ollama.");
  }

  if (!response.ok) {
    let detail = "";
    try {
      const body = await response.json();
      detail = body.error ?? "";
    } catch {
      /* resposta sem corpo JSON */
    }
    if (response.status === 404) {
      throw new OllamaError(
        "MODEL_NOT_FOUND",
        `Modelo "${model}" não encontrado no Ollama. Instale-o ou escolha outro modelo.`,
        404
      );
    }
    throw new OllamaError(
      "OLLAMA_ERROR",
      detail || `Ollama respondeu com erro HTTP ${response.status}.`,
      response.status
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let done = false;
  let timedOut = false;

  let idleTimer = null;
  const scheduleIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOut = true;
      reader.cancel().catch(() => {});
    }, generation.idleTimeoutMs);
  };
  scheduleIdle();

  try {
    while (!done) {
      const { value, done: streamDone } = await reader.read();
      if (streamDone) break;
      scheduleIdle();
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex;
      while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        if (!line) continue;
        let chunk;
        try {
          chunk = JSON.parse(line);
        } catch {
          continue;
        }
        if (chunk.error) {
          throw new OllamaError("OLLAMA_ERROR", String(chunk.error));
        }
        const delta = chunk.message?.content;
        if (delta) {
          if (firstDeltaAt === null) firstDeltaAt = performance.now();
          onData({ type: "delta", content: delta });
        }
        if (chunk.done) {
          done = true;
          onData({
            type: "done",
            metrics: {
              totalMs: Math.round(performance.now() - startedAt),
              firstTokenMs:
                firstDeltaAt === null ? null : Math.round(firstDeltaAt - startedAt),
              promptEvalCount: chunk.prompt_eval_count ?? null,
              evalCount: chunk.eval_count ?? null,
              evalRate:
                chunk.eval_count && chunk.eval_duration
                  ? Math.round((chunk.eval_count / chunk.eval_duration) * 1e9 * 10) / 10
                  : null,
            },
          });
        }
      }
    }
  } catch (error) {
    if (error.name === "AbortError") throw error;
    if (error instanceof OllamaError) throw error;
    throw new OllamaError("STREAM_ERROR", "A conexão com o Ollama foi interrompida.");
  } finally {
    clearTimeout(idleTimer);
  }

  if (timedOut) {
    throw new OllamaError("IDLE_TIMEOUT", "O Ollama demorou demais para responder e a geração foi encerrada.");
  }
  if (!done) {
    throw new OllamaError("STREAM_INTERRUPTED", "A resposta do Ollama terminou de forma inesperada.");
  }
}
