import { config } from "../../config.js";

/**
 * Adaptador OpenRouter (API compatível com OpenAI) — Fase 3.
 *
 * Regras:
 * - OpenRouter é o único provedor de IA. Sem chave/modelo configurados,
 *   nenhuma chamada é feita: OPENROUTER_CONFIG é respondido de forma explícita.
 * - A chave de API permanece exclusivamente no backend e nunca aparece em
 *   logs, mensagens de erro ou respostas ao frontend.
 * - Aceita `fetchImpl` para permitir simulação completa em testes sem internet.
 * - Fallback, quando configurado, é feito DENTRO do OpenRouter (parâmetro
 *   oficial `models`), nunca para um modelo local silencioso.
 */

export class OpenRouterError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
    this.provider = "openrouter";
  }
}

/** Nunca inclui segredos em mensagens de erro. */
function safeMessage(detail, fallback) {
  const text = typeof detail === "string" ? detail.trim() : "";
  if (!text) return fallback;
  // Remove qualquer possível reflexo de credencial antes de expor.
  return text.replace(/sk-or-v1-[A-Za-z0-9_-]+/g, "[REDACTED]").slice(0, 300);
}

/**
 * Valida a configuração do provedor. Lança OPENROUTER_CONFIG se ativado sem
 * chave/modelo válidos. Se desativado, lança OPENROUTER_DISABLED — o chamador
 * (roteador) jamais deve chegar aqui quando desativado.
 */
export function assertConfigured(openRouterConfig = config.openRouter) {
  if (!openRouterConfig.enabled) {
    throw new OpenRouterError("OPENROUTER_DISABLED", "Provedor online desativado.");
  }
  if (!openRouterConfig.apiKey || openRouterConfig.apiKey.trim().length < 8) {
    throw new OpenRouterError(
      "OPENROUTER_CONFIG",
      "OpenRouter ativado, mas OPENROUTER_API_KEY não está configurada."
    );
  }
  if (!openRouterConfig.model || !openRouterConfig.model.trim()) {
    throw new OpenRouterError(
      "OPENROUTER_CONFIG",
      "OpenRouter ativado, mas OPENROUTER_MODEL não está configurado."
    );
  }
}

function statusToError(status, detail) {
  if (status === 401 || status === 403) {
    return new OpenRouterError(
      "OPENROUTER_AUTH",
      "Credencial do OpenRouter recusada pelo provedor.",
      status
    );
  }
  if (status === 402) {
    return new OpenRouterError(
      "OPENROUTER_INSUFFICIENT_CREDITS",
      "Créditos insuficientes no OpenRouter (HTTP 402). Verifique seu saldo.",
      status
    );
  }
  if (status === 429) {
    return new OpenRouterError(
      "OPENROUTER_RATE_LIMIT",
      "Limite de requisições do OpenRouter atingido (HTTP 429).",
      status
    );
  }
  if (status >= 500) {
    return new OpenRouterError(
      "OPENROUTER_HTTP",
      `Erro interno do OpenRouter (HTTP ${status}).`,
      status
    );
  }
  return new OpenRouterError(
    "OPENROUTER_HTTP",
    safeMessage(detail, `OpenRouter respondeu com erro HTTP ${status}.`),
    status
  );
}

/**
 * Envia o histórico ao OpenRouter em streaming (formato OpenAI/SSE).
 * Emite {"type":"delta","content":...} e finaliza com {"type":"done","metrics":...}.
 *
 * Tempo até a primeira resposta (TTFT):
 * - OPENROUTER_CONNECT_TIMEOUT_MS cobre a conexão/headers (fase pré-stream).
 * - OPENROUTER_TIMEOUT_MS cobre a inatividade entre chunks durante o stream.
 *
 * Comportamento por cenário:
 * - timeout: OPENROUTER_TIMEOUT
 * - falha de conexão: OPENROUTER_UNREACHABLE
 * - HTTP 402: OPENROUTER_INSUFFICIENT_CREDITS
 * - resposta vazia: OPENROUTER_EMPTY
 * - resposta malformada: OPENROUTER_MALFORMED
 * - cancelamento do usuário: AbortError (propaga, igual ao Ollama)
 */
export async function streamChat({
  messages,
  signal,
  onData,
  generation,
  timeoutMs = config.openRouter.timeoutMs,
  connectTimeoutMs = config.openRouter.connectTimeoutMs,
  openRouterConfig = config.openRouter,
  fetchImpl = globalThis.fetch,
}) {
  assertConfigured(openRouterConfig);
  const startedAt = performance.now();
  let firstDeltaAt = null;

  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }
    signal.addEventListener("abort", onOuterAbort, { once: true });
  }
  // Fase de conexão: limite rígido até os headers da resposta.
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, connectTimeoutMs);

  // Teto de custo (OPENROUTER_MAX_TOKENS): quando > 0, limita o numPredict do
  // perfil. Antes esta variável era apenas parseada (não aplicava) — agora o
  // min() garante que nenhum request exceda o teto configurado.
  const cap = Number(openRouterConfig.maxTokens ?? 0);
  const effectiveNumPredict =
    cap > 0 ? Math.min(generation.numPredict ?? cap, cap) : generation.numPredict;

  const requestBody = {
    messages,
    stream: true,
    temperature: generation.temperature,
    max_tokens: effectiveNumPredict,
  };
  // Fallback oficial do OpenRouter: lista ordenada de modelos ("models").
  // A tentativa de fallback acontece no provedor, antes do streaming iniciar.
  const fallback = (openRouterConfig.fallbackModel ?? "").trim();
  if (fallback && fallback !== openRouterConfig.model) {
    requestBody.models = [openRouterConfig.model, fallback];
  } else {
    requestBody.model = openRouterConfig.model;
  }

  let response;
  try {
    response = await fetchImpl(`${openRouterConfig.url}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${openRouterConfig.apiKey}`,
        // Cabeçalhos opcionais recomendados pela doc do OpenRouter.
        "HTTP-Referer": "http://127.0.0.1:3001",
        "X-Title": "J.A.R.V.I.S. local",
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });
  } catch (error) {
    if (signal?.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }
    if (timedOut) {
      throw new OpenRouterError(
        "OPENROUTER_TIMEOUT",
        "Tempo esgotado ao conectar ao OpenRouter."
      );
    }
    throw new OpenRouterError(
      "OPENROUTER_UNREACHABLE",
      "Não foi possível conectar ao OpenRouter."
    );
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    let detail = "";
    try {
      const body = await response.json();
      detail = body?.error?.message ?? body?.message ?? "";
    } catch {
      /* resposta sem corpo JSON */
    }
    throw statusToError(response.status, detail);
  }

  if (!response.body) {
    throw new OpenRouterError("OPENROUTER_EMPTY", "O OpenRouter não retornou corpo de resposta.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawDone = false;
  let malformedLines = 0;
  let contentChars = 0;
  let usage = null;

  // Timeout de inatividade durante o stream (entre chunks).
  let idleTimer = null;
  const scheduleIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  };
  scheduleIdle();

  const handleEvent = (payload) => {
    if (payload === "[DONE]") {
      sawDone = true;
      return;
    }
    let chunk;
    try {
      chunk = JSON.parse(payload);
    } catch {
      malformedLines += 1;
      return;
    }
    if (chunk.error) {
      throw new OpenRouterError(
        "OPENROUTER_HTTP",
        safeMessage(chunk.error.message ?? chunk.error, "Erro reportado pelo OpenRouter.")
      );
    }
    // A doc do OpenRouter garante "usage" (tokens e custo real) num chunk final
    // enviado ANTES do [DONE], que repete o finish_reason do último chunk de
    // conteúdo. Por isso NÃO encerramos no primeiro finish_reason: seguimos
    // lendo até o [DONE] (ou o fim do stream) para capturar esse usage.
    if (chunk.usage) {
      usage = {
        promptTokens: chunk.usage.prompt_tokens ?? null,
        completionTokens: chunk.usage.completion_tokens ?? null,
        totalTokens: chunk.usage.total_tokens ?? null,
        // Custo em USD informado pelo provedor (null em mocks/alguns provedores).
        costUsd: typeof chunk.usage.cost === "number" ? chunk.usage.cost : null,
      };
    }
    const delta = chunk.choices?.[0]?.delta?.content ?? "";
    if (delta) {
      if (firstDeltaAt === null) firstDeltaAt = performance.now();
      contentChars += delta.length;
      onData({ type: "delta", content: delta });
    }
    // finish_reason é apenas sinalização; o encerramento real é [DONE] ou o
    // fim do stream (tratados fora), para não perder o chunk de usage final.
  };

  try {
    while (!sawDone) {
      const { value, done: streamDone } = await reader.read();
      if (streamDone) break;
      scheduleIdle();
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex;
      while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        if (!line) continue;
        // Comentário SSE (ex.: ": OPENROUTER PROCESSING") — descartar conforme
        // a spec; a doc do OpenRouter avisa que não é JSON e pode quebrar o parser.
        if (line.startsWith(":")) continue;
        const payload = line.startsWith("data:") ? line.slice(5).trim() : line;
        handleEvent(payload);
        if (sawDone) break;
      }
    }
  } catch (error) {
    if (signal?.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }
    if (timedOut) {
      throw new OpenRouterError(
        "OPENROUTER_TIMEOUT",
        "O OpenRouter demorou demais para responder e a geração foi encerrada."
      );
    }
    if (error instanceof OpenRouterError) throw error;
    throw new OpenRouterError(
      "OPENROUTER_UNREACHABLE",
      "A conexão com o OpenRouter foi interrompida."
    );
  } finally {
    clearTimeout(idleTimer);
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onOuterAbort);
  }

  if (contentChars === 0) {
    if (malformedLines > 0) {
      throw new OpenRouterError(
        "OPENROUTER_MALFORMED",
        "O OpenRouter retornou uma resposta malformada."
      );
    }
    throw new OpenRouterError("OPENROUTER_EMPTY", "O OpenRouter retornou uma resposta vazia.");
  }

  onData({
    type: "done",
    metrics: {
      totalMs: Math.round(performance.now() - startedAt),
      firstTokenMs: firstDeltaAt === null ? null : Math.round(firstDeltaAt - startedAt),
      promptEvalCount: usage?.promptTokens ?? null,
      evalCount: usage?.completionTokens ?? null,
      evalRate: null,
      costUsd: usage?.costUsd ?? null,
      provider: "openrouter",
    },
  });

  return { usage };
}
