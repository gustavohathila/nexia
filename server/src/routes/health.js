import { config } from "../config.js";
import { listModels, OllamaError } from "../services/ollama.js";
import { planRoute } from "../services/router.js";
import { getEdgeProbeState } from "../services/ttsEdge.js";
import { buildChain } from "../services/ttsChain.js";

/**
 * Health da Fase 3: reporta o provedor ativo (OpenRouter por padrão).
 * Nenhuma chamada externa é feita aqui — "configured" reflete apenas a
 * presença de chave/modelo no ambiente, sem tocar na rede.
 * O Ollama só é consultado no modo local isolado (NEXIA_LOCAL_MODE=true).
 */
export async function handleHealth(req, res) {
  const plan = planRoute();
  const openRouterConfigured = Boolean(
    config.openRouter.apiKey && config.openRouter.model
  );

  const payload = {
    server: "nexia",
    time: new Date().toISOString(),
    provider: plan.provider,
    ready: false,
    openrouter: {
      enabled: config.openRouter.enabled,
      configured: openRouterConfigured,
      model: config.openRouter.model || null,
    },
    ollama: { reachable: false, checked: false, url: config.ollamaUrl, error: null },
    // Voz (Fase 7 + migração): presença de configuração (nenhuma credencial),
    // ordem da cadeia de provedores e estado da sonda do Edge-TTS (lazy —
    // a sonda só roda na primeira síntese, nunca no startup).
    tts: {
      enabled: config.elevenlabs.enabled || config.tts.primary === "edge",
      configured: Boolean(config.elevenlabs.apiKey && config.elevenlabs.voiceId),
      model: config.elevenlabs.enabled ? config.elevenlabs.modelId : null,
      primary: config.tts.primary,
      fallback: config.tts.fallback,
      chain: buildChain(),
      edge: {
        voice: config.edgeTts.voice,
        probed: getEdgeProbeState().probed,
        available: getEdgeProbeState().available,
      },
    },
    models: [],
    defaultModel: null,
  };

  if (plan.provider === "openrouter") {
    payload.ready = openRouterConfigured;
    payload.defaultModel = config.openRouter.model || null;
    if (config.openRouter.model) {
      payload.models = [{ name: config.openRouter.model }];
    }
    sendJson(res, 200, payload);
    return;
  }

  // Modo local isolado: diagnóstico do Ollama como na Fase 2.
  payload.ollama.checked = true;
  try {
    const models = await listModels();
    payload.ollama.reachable = true;
    payload.ready = true;
    payload.models = models;
    payload.defaultModel = config.ollamaModel;
  } catch (error) {
    payload.ollama.error =
      error instanceof OllamaError ? error.message : "Falha inesperada ao consultar o Ollama.";
  }

  sendJson(res, 200, payload);
}

export async function handleModels(req, res) {
  const plan = planRoute();
  if (plan.provider === "openrouter") {
    const models = config.openRouter.model ? [{ name: config.openRouter.model }] : [];
    sendJson(res, 200, { models, defaultModel: config.openRouter.model || null });
    return;
  }
  try {
    const models = await listModels();
    sendJson(res, 200, { models, defaultModel: config.ollamaModel });
  } catch (error) {
    const status = error instanceof OllamaError && error.status ? 502 : 503;
    sendJson(res, status, {
      error: {
        code: error.code ?? "OLLAMA_ERROR",
        message: error.message ?? "Falha ao consultar o Ollama.",
      },
    });
  }
}

export function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}
