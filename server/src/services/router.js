import { config } from "../config.js";
import { listModels, streamChat as ollamaStream, OllamaError } from "./ollama.js";
import * as openRouter from "./providers/openrouter.js";

/**
 * Camada central de seleção de provedor (Fase 3 — OpenRouter exclusivo).
 *
 * Comportamento:
 * - Padrão: OpenRouter é o ÚNICO provedor de IA. Falha do provedor vira erro
 *   explícito ao usuário — NUNCA fallback local silencioso.
 * - NEXIA_LOCAL_MODE=true: ativa o modo local isolado da Fase 2 (rollback
 *   manual da migração, enquanto a migração não está 100% validada).
 * - Fallback DENTRO do OpenRouter (parâmetro oficial `models`) é possível via
 *   OPENROUTER_FALLBACK_MODEL — acontece no provedor, não no nosso código.
 * - Sem alternância aleatória, sem chamadas duplicadas.
 *
 * A chave do OpenRouter nunca passa por aqui em texto plano para o cliente:
 * este módulo é interno ao backend.
 */

/**
 * Decide qual provedor atenderá a requisição.
 * Retorna { provider: "openrouter" | "ollama", reason: string }.
 */
export function planRoute() {
  if (config.localMode) {
    return { provider: "ollama", reason: "NEXIA_LOCAL_MODE=true (modo local isolado)" };
  }
  return { provider: "openrouter", reason: "OpenRouter exclusivo (Fase 3)" };
}

/**
 * Resolve o modelo local com verificação de instalação — usado apenas no
 * modo local (NEXIA_LOCAL_MODE=true). Lança OllamaError se o Ollama
 * estiver inacessível.
 */
export async function resolveLocalModel(requestedModel) {
  let model = requestedModel || config.models.default;
  try {
    const installed = await listModels();
    if (installed.length > 0 && !installed.some((m) => m.name === model)) {
      const base = model.split(":")[0];
      const fallback = installed.find((m) => m.name.startsWith(`${base}:`)) ?? installed[0];
      model = fallback.name;
    }
  } catch (error) {
    if (error instanceof OllamaError) throw error;
    throw new OllamaError("OLLAMA_UNREACHABLE", "Não foi possível conectar ao Ollama.");
  }
  return model;
}

/**
 * Executa a geração respeitando o plano de roteamento.
 *
 * @param {object} p
 * @param {Array} p.messages     histórico já incluindo a mensagem de sistema
 * @param {string|null} p.requestedModel modelo local pedido pelo cliente (modo local)
 * @param {AbortSignal} p.signal cancelamento do usuário
 * @param {Function} p.onData    emite eventos NDJSON ({type, ...})
 * @param {object} p.generation  parâmetros de geração
 * @param {object} [p.deps]      injeção para testes { openRouter, ollama, plan }
 * @returns {Promise<{provider: string, model: string, usage: object|null}>}
 */
export async function routeChat({
  messages,
  requestedModel = null,
  resolvedLocalModel = null,
  signal,
  onData,
  generation = config.generation,
  deps = {},
}) {
  const openRouterProvider = deps.openRouter ?? openRouter;
  const ollamaProvider = deps.ollama ?? {
    streamChat: ollamaStream,
    resolveLocalModel,
  };
  const plan = deps.plan ?? planRoute();

  if (plan.provider === "openrouter") {
    // Falha de configuração ou de provedor é erro explícito ao usuário.
    // Sem fallback silencioso: o frontend exibe a mensagem de erro.
    openRouterProvider.assertConfigured(config.openRouter);
    console.log(
      `[router] provedor=openrouter model=${config.openRouter.model} msgs=${messages.length}`
    );
    const result = await openRouterProvider.streamChat({
      messages,
      signal,
      onData,
      generation,
    });
    return {
      provider: "openrouter",
      model: config.openRouter.model,
      usage: result?.usage ?? null,
    };
  }

  // Modo local isolado (NEXIA_LOCAL_MODE=true) — comportamento da Fase 2.
  const localModel =
    resolvedLocalModel ?? (await ollamaProvider.resolveLocalModel(requestedModel));
  console.log(`[router] provedor=ollama model=${localModel} msgs=${messages.length}`);
  await ollamaProvider.streamChat({
    model: localModel,
    messages,
    signal,
    generation,
    onData: (event) => withProvider(event, "ollama", onData),
  });
  return { provider: "ollama", model: localModel, usage: null };
}

function withProvider(event, provider, onData) {
  if (event.type === "done" && event.metrics && !event.metrics.provider) {
    onData({ ...event, metrics: { ...event.metrics, provider } });
  } else {
    onData(event);
  }
}
