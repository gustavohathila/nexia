import { config } from "../config.js";
import { synthesize, TtsError } from "./tts.js";
import { synthesizeEdge } from "./ttsEdge.js";
import { cacheGet, cachePut } from "./ttsCache.js";

/**
 * Cadeia de provedores de voz (migração Edge-TTS).
 *
 * Ordem aprovada:
 * 1. cache   — APENAS para textos marcados `cache:true` (falas fixas);
 * 2. primary — por padrão Edge-TTS (1 retry controlado em falha transitória);
 * 3. fallback— por padrão ElevenLabs (código existente, intacto);
 * 4. erro    — lança o erro do PRIMEIRO provedor da cadeia (o que o
 *              frontend/report usa como diagnóstico principal).
 *
 * Garantias:
 * - no máximo 2 tentativas por provedor (1 retry) — nunca infinito;
 * - retry somente em falhas transitórias (timeout/alcance/inválido);
 * - aborto (AbortError) propaga na hora, sem retry e sem fallback;
 * - nunca lança erro que não seja TtsError/AbortError;
 * - ElevenLabs NÃO é tocada quando o Edge responde normalmente;
 * - cache só é lido/gravado em textos `cache:true` (nunca dados dinâmicos).
 */

/** Códigos transitórios que justificam UMA nova tentativa no mesmo provedor. */
const RETRYABLE = new Set(["TTS_TIMEOUT", "TTS_UNREACHABLE", "TTS_INVALID"]);

/**
 * Monta a ordem de provedores a partir da config (dedupe, `none` removido).
 * Exportada p/ testes.
 */
export function buildChain(ttsConfig = config.tts) {
  const order = [];
  for (const name of [ttsConfig.primary, ttsConfig.fallback]) {
    const provider = String(name ?? "").trim().toLowerCase();
    if (provider && provider !== "none" && !order.includes(provider)) {
      order.push(provider);
    }
  }
  return order;
}

function isAbort(error) {
  return error?.name === "AbortError";
}

function shouldRetry(error) {
  return error instanceof TtsError && RETRYABLE.has(error.code);
}

/**
 * Sintetiza UM texto percorrendo a cadeia de provedores.
 *
 * @param {object} p
 * @param {string} p.text       trecho já validado pela rota
 * @param {AbortSignal} [p.signal]
 * @param {number} [p.timeoutMs]
 * @param {(chunk: Uint8Array) => void} [p.onChunk]   pipe progressivo
 * @param {(provider: string) => void} [p.onProvider] anunciado ANTES do
 *   primeiro chunk (a rota usa no header X-TTS-Provider)
 * @param {boolean} [p.cache]   true → permite cache (somente falas fixas)
 * @param {object} [p.ttsConfig]    injeção (config.tts)
 * @param {object} [p.edgeConfig]   injeção (config.edgeTts)
 * @param {object} [p.elevenConfig] injeção (config.elevenlabs)
 * @param {Function} [p.edgeFn]     injeção p/ testes (synthesizeEdge)
 * @param {Function] [p.elevenFn]   injeção p/ testes (synthesize)
 * @param {Function} [p.cacheGetFn] injeção p/ testes
 * @param {Function} [p.cachePutFn] injeção p/ testes
 * @returns {Promise<{bytes: number, provider: string}>}
 * @throws {TtsError} erro do primeiro provedor da cadeia
 * @throws {AbortError} cancelamento externo
 */
export async function synthesizeChain({
  text,
  signal,
  timeoutMs,
  onChunk,
  onProvider,
  cache = false,
  ttsConfig = config.tts,
  edgeConfig = config.edgeTts,
  elevenConfig = config.elevenlabs,
  edgeFn = synthesizeEdge,
  elevenFn = synthesize,
  cacheGetFn = cacheGet,
  cachePutFn = cachePut,
} = {}) {
  const chain = buildChain(ttsConfig);
  if (chain.length === 0) {
    throw new TtsError(
      "TTS_NOT_CONFIGURED",
      "Nenhum provedor de voz configurado (TTS_PRIMARY_PROVIDER/TTS_FALLBACK_PROVIDER).",
      0,
      "none"
    );
  }
  if (signal?.aborted) {
    const error = new Error("Aborted");
    error.name = "AbortError";
    throw error;
  }

  const primary = chain[0];

  // 1) Cache (apenas falas fixas marcadas pelo cliente). Leitura sob a
  //    identidade do provedor primário (voz correspondente); nunca lança.
  if (cache) {
    const hit = await cacheGetFn({
      text,
      provider: primary,
      voice: primary === "elevenlabs" ? elevenConfig.voiceId : edgeConfig.voice,
      edgeConfig,
    });
    if (hit?.data?.length) {
      onProvider?.("cache");
      onChunk?.(hit.data);
      return { bytes: hit.data.length, provider: "cache" };
    }
  }

  let firstError = null;

  // 2) Provedores da cadeia: primary → fallback. Máx. 2 tentativas cada.
  for (const provider of chain) {
    const isEdge = provider === "edge";
    const attempts = isEdge ? 2 : 1; // retry controlado apenas no primário
    let lastError = null;

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (signal?.aborted) {
        const error = new Error("Aborted");
        error.name = "AbortError";
        throw error;
      }
      try {
        if (isEdge) {
          onProvider?.("edge");
          // Guarda defensiva: se o provedor devolver os bytes sem emitir
          // onChunk (assinatura pode mudar), o chunk ainda é entregue —
          // mas nunca duas vezes (contador por tentativa).
          let forwarded = 0;
          const forward = (chunk) => {
            forwarded += 1;
            onChunk?.(chunk);
          };
          const result = await edgeFn({
            text,
            signal,
            timeoutMs,
            onChunk: forward,
            edgeConfig,
          });
          if (forwarded === 0 && result?.data?.length) forward(result.data);
          if (cache) {
            await cachePutFn({
              text,
              provider: "edge",
              voice: edgeConfig.voice,
              data: result.data,
              edgeConfig,
            });
          }
          return { bytes: result.bytes ?? result.data?.length ?? 0, provider: "edge" };
        }

        onProvider?.("elevenlabs");
        // Para gravar o cache do fallback é preciso ter os bytes completos:
        // coleta apenas quando `cache=true` (falas fixas, texto pequeno).
        const collected = cache ? [] : null;
        const result = await elevenFn({
          text,
          signal,
          timeoutMs,
          onChunk: (chunk) => {
            if (collected) collected.push(chunk);
            onChunk?.(chunk);
          },
          ttsConfig: elevenConfig,
        });
        if (collected?.length) {
          const merged = Buffer.concat(
            collected.map((c) => (Buffer.isBuffer(c) ? c : Buffer.from(c)))
          );
          await cachePutFn({
            text,
            provider: "elevenlabs",
            voice: elevenConfig.voiceId,
            data: merged,
            edgeConfig,
          });
        }
        return { bytes: result.bytes ?? 0, provider: "elevenlabs" };
      } catch (error) {
        if (isAbort(error)) throw error; // cancelamento: nada de retry/fallback
        lastError = error;
        if (!(error instanceof TtsError)) {
          // Defensivo: qualquer erro inesperado vira falha segura do provedor.
          lastError = new TtsError(
            "TTS_ERROR",
            "Falha inesperada ao gerar áudio.",
            0,
            provider
          );
        }
        if (attempt + 1 < attempts && shouldRetry(lastError)) {
          console.warn(
            `[tts][chain] ${provider} falhou (${lastError.code}) — nova tentativa controlada (1/1)`
          );
          continue; // retry único no mesmo provedor
        }
        break; // sem retry: próximo provedor da cadeia
      }
    }

    if (!firstError) firstError = lastError;
    console.warn(
      `[tts][chain] provedor ${provider} indisponível code=${lastError?.code ?? "?"} — tentando o próximo`
    );
  }

  // 3) Todos falharam: lança o erro do PRIMEIRO provedor (diagnóstico).
  throw (
    firstError ??
    new TtsError("TTS_ERROR", "Falha ao gerar áudio em todos os provedores.", 0, primary)
  );
}
