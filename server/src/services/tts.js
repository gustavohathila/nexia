import { config } from "../config.js";

/**
 * Provedor de voz (Fase 7) — ElevenLabs Text-to-Speech.
 *
 * Regras:
 * - A chave (xi-api-key) permanece exclusivamente no backend: nunca aparece
 *   em resposta ao frontend, em logs ou em mensagens de erro.
 * - Usa o endpoint OFICIAL de streaming (POST /v1/text-to-speech/{voice_id}/stream)
 *   e faz o pipe progressivo dos bytes de áudio — sem guardar em disco.
 * - Aceita `fetchImpl` para simular a API inteira nos testes (sem créditos).
 * - Nunca faz retry: falha vira erro explícito (TTS_*) e o chat textual
 *   segue intacto (a rota de voz é independente da rota de chat).
 */

export class TtsError extends Error {
  // `provider` identifica qual mecanismo gerou o erro (edge | elevenlabs |
  // none). O padrão "elevenlabs" preserva o contrato antigo da Fase 7.
  constructor(code, message, status = 0, provider = "elevenlabs") {
    super(message);
    this.code = code;
    this.status = status;
    this.provider = provider;
  }
}

// ---------------------------------------------------------------------------
// Bloqueio de conta (HTTP 402 / créditos) — evita chamadas repetitivas
// ---------------------------------------------------------------------------
// Quando a ElevenLabs responde 402 (payment_required: créditos insuficientes
// ou restrição de plano — ex.: voz de biblioteca exige plano pago), novas
// sínteses durante o cooldown falham rápido AQUI, sem tocar a API.
// Estado em memória e sem segredos: reiniciar o backend limpa o bloqueio.
let accountBlock = null; // { code, message, status, until }

/** Padrão: 10 minutos — dá tempo de renovar créditos/upgrade sem reiniciar. */
const DEFAULT_BLOCK_COOLDOWN_MS = 10 * 60 * 1000;

/** Estado do bloqueio ATIVO (diagnóstico/testes) — nunca contém credenciais. */
export function getTtsBlockState() {
  if (!accountBlock || Date.now() >= accountBlock.until) return null;
  return { code: accountBlock.code, until: accountBlock.until };
}

/** Limpa o bloqueio manualmente (testes / recuperação). */
export function resetTtsBlock() {
  accountBlock = null;
}

function blockAccount(err, ttsConfig) {
  const cooldown = Number(ttsConfig?.blockCooldownMs) || DEFAULT_BLOCK_COOLDOWN_MS;
  accountBlock = {
    code: err.code,
    message: err.message,
    status: err.status,
    until: Date.now() + cooldown,
  };
}

/** Remove qualquer possível reflexo de credencial antes de expor detalhe. */
function safeMessage(detail, fallback) {
  const text = typeof detail === "string" ? detail.trim() : "";
  if (!text) return fallback;
  return text
    .replace(/xi-api-key[^\s"']*/gi, "[REDACTED]")
    .replace(/sk-[A-Za-z0-9_-]+/g, "[REDACTED]")
    .slice(0, 300);
}

/**
 * Extrai o detalhe estruturado do corpo de erro da API.
 * Retorna { text, type, code } — sem nunca logar credenciais.
 */
async function readErrorDetail(response) {
  let raw = "";
  try {
    raw = await response.text();
  } catch {
    return { text: "", type: null, code: null };
  }
  try {
    const data = JSON.parse(raw);
    // ElevenLabs encapsula o detalhe em data.detail (objeto ou lista)
    const detail = data?.detail;
    if (detail && typeof detail === "object" && !Array.isArray(detail)) {
      // Formato estruturado: { type, code, message, ... }
      return {
        text: typeof detail.message === "string" ? detail.message : raw.slice(0, 300),
        type: typeof detail.type === "string" ? detail.type : null,
        code: typeof detail.code === "string" ? detail.code : null,
      };
    }
    if (Array.isArray(detail)) {
      return {
        text: detail.map((d) => (typeof d === "string" ? d : d?.msg ?? "")).filter(Boolean).join("; "),
        type: null,
        code: null,
      };
    }
    if (typeof detail === "string") return { text: detail, type: null, code: null };
    if (typeof data?.message === "string") return { text: data.message, type: null, code: null };
    return { text: raw.slice(0, 300), type: null, code: null };
  } catch {
    return { text: raw.slice(0, 300), type: null, code: null };
  }
}

/**
 * Valida a configuração. Lança TTS_DISABLED/TTS_NOT_CONFIGURED — a rota
 * responde 503 e o chat textual nunca é afetado.
 */
export function assertTtsConfigured(ttsConfig = config.elevenlabs) {
  if (!ttsConfig.enabled) {
    throw new TtsError("TTS_DISABLED", "Resposta por voz desativada (ELEVENLABS_ENABLED=false).");
  }
  if (!ttsConfig.apiKey || ttsConfig.apiKey.trim().length < 8) {
    throw new TtsError(
      "TTS_NOT_CONFIGURED",
      "Voz ativada, mas ELEVENLABS_API_KEY não está configurada no backend."
    );
  }
  if (!ttsConfig.voiceId || !ttsConfig.voiceId.trim()) {
    throw new TtsError(
      "TTS_NOT_CONFIGURED",
      "Voz ativada, mas ELEVENLABS_VOICE_ID não está configurado no backend."
    );
  }
}

/**
 * HTTP do ElevenLabs → código seguro para o frontend. Sem segredos.
 * @param {number} status HTTP status da resposta
 * @param {{ text: string, type: string|null, code: string|null }} detail detalhe estruturado
 */
function statusToError(status, detail) {
  const text = String(detail?.text ?? detail ?? "");
  const detailType = detail?.type ?? null;
  const detailCode = detail?.code ?? null;

  // Limite de créditos/quota: pode vir em qualquer status — verificado primeiro.
  if (/quota|crédito|credit|character_limit/i.test(text) || detailCode === "quota_exceeded") {
    return new TtsError(
      "TTS_CREDITS",
      "Limite de créditos do ElevenLabs atingido. Aguarde a renovação do plano ou desative a voz (ELEVENLABS_ENABLED=false).",
      status
    );
  }

  // HTTP 402 — payment_required (docs oficiais): créditos insuficientes OU
  // restrição do plano (caso real: "Free users cannot use library voices via
  // the API"). NÃO é erro de chave: a autenticação já passou.
  if (status === 402 || detailType === "payment_required") {
    if (
      detailCode === "paid_plan_required" ||
      /\bplan\b|upgrade|subscription|assinatura/i.test(text)
    ) {
      return new TtsError(
        "TTS_PLAN",
        "O plano atual do ElevenLabs não permite esta síntese (HTTP 402: restrição de plano). Faça upgrade da assinatura em https://elevenlabs.io ou troque ELEVENLABS_VOICE_ID por uma voz premade disponível no plano gratuito.",
        status
      );
    }
    return new TtsError(
      "TTS_CREDITS",
      "Créditos do ElevenLabs insuficientes (HTTP 402). Aguarde a renovação do plano ou desative a voz (ELEVENLABS_ENABLED=false) — a resposta textual segue normal.",
      status
    );
  }

  // HTTP 400 — ElevenLabs usa 400 para erros de autenticação (api_key_id_used_as_api_key)
  // e voice não encontrada. Inspeciona o detail.type/code antes de classificar.
  if (status === 400) {
    if (
      detailType === "authentication_error" ||
      detailCode === "invalid_api_key" ||
      detailCode === "api_key_id_used_as_api_key" ||
      /api.key|invalid_api_key|authentication/i.test(text)
    ) {
      return new TtsError(
        "TTS_AUTH",
        "Credencial do ElevenLabs inválida (HTTP 400). A ELEVENLABS_API_KEY deve ser a chave secreta (começa com 'sk_'), não o ID da chave. Gere ou copie a chave em https://elevenlabs.io.",
        status
      );
    }
    if (
      detailCode === "voice_not_found" ||
      detailCode === "invalid_voice_id" ||
      /voice_not_found|voice.*not.*found|invalid.*voice/i.test(text)
    ) {
      return new TtsError(
        "TTS_VOICE_NOT_FOUND",
        "Voice ID do ElevenLabs não encontrado ou sem acesso. Verifique ELEVENLABS_VOICE_ID.",
        status
      );
    }
    return new TtsError(
      "TTS_INVALID",
      safeMessage(text, "O ElevenLabs recusou os parâmetros da requisição (HTTP 400)."),
      status
    );
  }

  if (status === 401 || status === 403) {
    return new TtsError(
      "TTS_AUTH",
      "Credencial do ElevenLabs recusada (401/403). Verifique ELEVENLABS_API_KEY.",
      status
    );
  }
  if (status === 429) {
    return new TtsError(
      "TTS_RATE_LIMIT",
      "Limite de requisições do ElevenLabs atingido (HTTP 429). Tente novamente em instantes.",
      status
    );
  }
  if (status === 422) {
    return new TtsError(
      "TTS_INVALID",
      "O ElevenLabs recusou os parâmetros da síntese (HTTP 422).",
      status
    );
  }
  if (status >= 500) {
    return new TtsError("TTS_HTTP", `Erro interno do ElevenLabs (HTTP ${status}).`, status);
  }
  return new TtsError(
    "TTS_HTTP",
    safeMessage(text, `ElevenLabs respondeu com erro HTTP ${status}.`),
    status
  );
}

function abortedError() {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

/**
 * Sintetiza UM trecho de texto em áudio, em streaming.
 *
 * Envia o texto ao endpoint oficial `/stream` do ElevenLabs e entrega os
 * bytes progressivamente via `onChunk` (a rota faz o pipe ao navegador).
 * `onChunk` só é chamado depois do HTTP 200 validar — se nenhum byte chegar,
 * lança TTS_INVALID antes de o frontend receber qualquer áudio.
 *
 * @param {object} p
 * @param {string} p.text        trecho já validado (limite do config)
 * @param {AbortSignal} [p.signal] cancelamento (cliente/timeout interno)
 * @param {number} [p.timeoutMs]  teto total por requisição (default do config)
 * @param {(chunk: Uint8Array) => void} [p.onChunk] pipe progressivo
 * @param {object} [p.ttsConfig]  injeção para testes
 * @param {Function} [p.fetchImpl] injeção para testes
 * @returns {Promise<{bytes: number}>}
 */
export async function synthesize({
  text,
  signal,
  timeoutMs,
  onChunk,
  ttsConfig = config.elevenlabs,
  fetchImpl = globalThis.fetch,
}) {
  assertTtsConfigured(ttsConfig);

  // Bloqueio de conta ativo (402/créditos): falha rápida SEM nova chamada
  // à API — evita martelar o upstream a cada trecho da fila.
  if (accountBlock) {
    if (Date.now() < accountBlock.until) {
      console.warn(
        `[tts] bloqueio de conta ativo code=${accountBlock.code} — chamada ignorada (sem nova requisição à API)`
      );
      throw new TtsError(accountBlock.code, accountBlock.message, accountBlock.status);
    }
    accountBlock = null; // cooldown expirado: volta a tentar normalmente
  }

  const controller = new AbortController();
  let timedOut = false;
  let outerAborted = false;
  const onOuterAbort = () => {
    outerAborted = true;
    controller.abort();
  };
  if (signal) {
    if (signal.aborted) throw abortedError();
    signal.addEventListener("abort", onOuterAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs ?? ttsConfig.timeoutMs);

  const cleanup = () => {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onOuterAbort);
  };

  const url =
    `${ttsConfig.url}/v1/text-to-speech/${encodeURIComponent(ttsConfig.voiceId)}/stream` +
    `?output_format=${encodeURIComponent(ttsConfig.outputFormat)}`;

  try {
    let response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
          // Credencial exclusiva do backend — nunca sai daqui.
          "xi-api-key": ttsConfig.apiKey,
        },
        body: JSON.stringify({
          text,
          model_id: ttsConfig.modelId,
          // Zero retention: não usamos histórico/estitching da ElevenLabs.
          enable_logging: false,
        }),
        signal: controller.signal,
      });
    } catch (error) {
      if (outerAborted) throw abortedError();
      if (timedOut) {
        throw new TtsError("TTS_TIMEOUT", "Tempo esgotado ao conectar ao ElevenLabs.");
      }
      throw new TtsError("TTS_UNREACHABLE", "Não foi possível conectar ao ElevenLabs.");
    }

    if (!response.ok) {
      const detail = await readErrorDetail(response);
      const err = statusToError(response.status, detail);
      // Log seguro: informa o status e o code para diagnóstico, nunca a chave.
      console.warn(`[tts] upstream HTTP ${response.status} → ${err.code}`);
      // Falha de conta/créditos: abre o bloqueio (cooldown sem retry na API).
      if (err.code === "TTS_CREDITS" || err.code === "TTS_PLAN") {
        blockAccount(err, ttsConfig);
      }
      throw err;
    }
    if (!response.body) {
      throw new TtsError("TTS_INVALID", "O ElevenLabs não retornou corpo de áudio.");
    }

    let bytes = 0;
    try {
      for await (const chunk of response.body) {
        const view = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        bytes += view.byteLength;
        if (onChunk) onChunk(view);
      }
    } catch (error) {
      if (outerAborted) throw abortedError();
      if (timedOut) {
        throw new TtsError("TTS_TIMEOUT", "Tempo esgotado durante a geração do áudio.");
      }
      if (error?.name === "AbortError") throw abortedError();
      throw new TtsError("TTS_UNREACHABLE", "A conexão com o ElevenLabs foi interrompida.");
    }

    if (bytes === 0) {
      throw new TtsError("TTS_INVALID", "O ElevenLabs retornou áudio vazio.");
    }
    // Síntese bem-sucedida: qualquer bloqueio anterior de conta é invalidado
    // (ex.: upgrade de plano ou renovação de créditos durante o cooldown).
    accountBlock = null;
    return { bytes };
  } finally {
    cleanup();
  }
}
