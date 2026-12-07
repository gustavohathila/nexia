import { config } from "../config.js";
import { sendJson } from "./health.js";
import { TtsError } from "../services/tts.js";
import { synthesizeChain } from "../services/ttsChain.js";

/**
 * POST /api/tts — voz (Fase 7 + migração Edge-TTS).
 *
 * Recebe UM trecho de texto da resposta e devolve os bytes do áudio
 * (audio/mpeg) em streaming. A chave do ElevenLabs nunca aparece aqui:
 * a rota só orquestra validação + chamada à cadeia de provedores
 * (services/ttsChain.js — cache → Edge → ElevenLabs).
 *
 * Proteções (inalteradas da Fase 7):
 * - payload com teto de bytes e de caracteres (config.elevenlabs.maxChars);
 * - no máximo `maxConcurrent` sínteses simultâneas (429 TTS_BUSY);
 * - timeout por requisição ( AbortController próprio + sinal externo );
 * - falha do TTS responde erro seguro e NUNCA afeta a rota /api/chat.
 *
 * Adições da migração:
 * - `cache:true` no corpo (whitelist) libera o cache de falas fixas;
 * - header `X-TTS-Provider` (edge|elevenlabs|cache) no primeiro chunk —
 *   o frontend exibe qual mecanismo está ativo;
 * - `deps.synthesizeFn` permite injetar a síntese nos testes.
 */

// Teto bruto do corpo: texto máx. × expansão possível de escape JSON + folga.
const bodyLimit = () => Math.max(16_000, config.elevenlabs.maxChars * 8);

let activeTts = 0;

/** Códigos TTS_* → HTTP da nossa API (mensagens seguras, sem segredos). */
function statusFor(code) {
  if (code === "TTS_DISABLED" || code === "TTS_NOT_CONFIGURED") return 503;
  if (code === "TTS_TEXT_EMPTY" || code === "TTS_TEXT_TOO_LONG" || code === "INVALID_JSON" || code === "INVALID_BODY") return 400;
  if (code === "TTS_BUSY" || code === "TTS_RATE_LIMIT") return 429;
  if (code === "TTS_TIMEOUT") return 504;
  // auth, voice_not_found, créditos/plano (402), inalcável, HTTP ou
  // resposta inválida do provedor — todos tratados como falha do upstream.
  return 502;
}

/**
 * Valida o payload: apenas `text` e `cache` são lidos (whitelist).
 * `cache` só vale como `true` literal — qualquer outro valor é ignorado
 * (nunca cacheia dados dinâmicos por engano).
 */
function validateTtsPayload(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, code: "INVALID_BODY", message: "Corpo da requisição inválido." };
  }
  const { text } = body;
  if (typeof text !== "string" || text.trim().length === 0) {
    return { ok: false, code: "TTS_TEXT_EMPTY", message: "Texto vazio para síntese de voz." };
  }
  const clean = text.trim();
  if (clean.length > config.elevenlabs.maxChars) {
    return {
      ok: false,
      code: "TTS_TEXT_TOO_LONG",
      message: `Texto muito longo para voz: máximo de ${config.elevenlabs.maxChars} caracteres.`,
    };
  }
  return { ok: true, value: { text: clean, cache: body.cache === true } };
}

export async function handleTts(req, res, deps = {}) {
  const synthesizeFn = deps.synthesizeFn ?? synthesizeChain;
  let raw = "";
  let tooLarge = false;
  const limit = bodyLimit();

  req.on("data", (chunk) => {
    raw += chunk;
    if (raw.length > limit) {
      tooLarge = true;
      req.destroy();
    }
  });

  let body;
  try {
    await new Promise((resolve, reject) => {
      req.on("end", resolve);
      req.on("error", reject);
    });
    if (tooLarge) {
      sendJson(res, 413, {
        error: { code: "PAYLOAD_TOO_LARGE", message: "Requisição muito grande." },
      });
      return;
    }
    body = JSON.parse(raw || "{}");
  } catch {
    sendJson(res, 400, {
      error: { code: "INVALID_JSON", message: "JSON inválido no corpo da requisição." },
    });
    return;
  }

  const validation = validateTtsPayload(body);
  if (!validation.ok) {
    sendJson(res, statusFor(validation.code), {
      error: { code: validation.code, message: validation.message },
    });
    return;
  }

  // Sem pré-cheque global de configuração: a cadeia valida CADA provedor no
  // momento em que o usa (o Edge não exige chave da ElevenLabs). Com o
  // primary=elevenlabs, o próprio synthesize() lança TTS_DISABLED/
  // TTS_NOT_CONFIGURED antes de tocar a API — mesmo resultado da Fase 7.

  if (activeTts >= config.elevenlabs.maxConcurrent) {
    sendJson(res, 429, {
      error: { code: "TTS_BUSY", message: "Geração de áudio ocupada. Tente em instantes." },
    });
    return;
  }

  activeTts += 1;
  const abort = new AbortController();
  const onClientClose = () => {
    if (!res.writableFinished) abort.abort();
  };
  res.on("close", onClientClose);

  const startedAt = Date.now();
  const text = validation.value.text;
  let started = false;
  let provider = null; // anunciado pela cadeia ANTES do primeiro chunk

  try {
    await synthesizeFn({
      text,
      cache: validation.value.cache,
      signal: abort.signal,
      onProvider: (name) => {
        provider = name;
      },
      onChunk: (chunk) => {
        if (res.writableEnded || res.destroyed) return;
        if (!started) {
          started = true;
          res.writeHead(200, {
            "Content-Type": "audio/mpeg",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "X-TTS-Provider": provider ?? "unknown",
          });
        }
        res.write(chunk);
      },
    });
    if (started) {
      res.end();
      console.log(
        `[tts] ok provider=${provider ?? "?"} chars=${text.length} duracaoMs=${Date.now() - startedAt}`
      );
    } else {
      // Defensivo: a cadeia só resolve sem chunks se a resposta for vazia.
      sendJson(res, 502, {
        error: { code: "TTS_INVALID", message: "O provedor retornou áudio vazio." },
      });
    }
  } catch (error) {
    if (error?.name === "AbortError") {
      // Cliente cancelou (nova mensagem/fechou a aba): só descartamos.
      // Nenhum dado é enviado e o slot de concorrência é liberado no finally.
      if (!started && !res.writableEnded && !res.destroyed) res.destroy();
      console.log(`[tts] cancelado duracaoMs=${Date.now() - startedAt}`);
    } else {
      const code = error instanceof TtsError ? error.code : "TTS_ERROR";
      const message =
        error instanceof TtsError ? error.message : "Falha inesperada ao gerar áudio.";
      if (started) {
        // Áudio já em andamento: não dá para trocar por JSON — só cortar.
        // O frontend trata a queda como falha do segmento e segue a fila.
        res.destroy();
      } else {
        sendJson(res, statusFor(code), { error: { code, message } });
      }
      // Nunca registrar segredos: apenas código, provedor e contagem.
      const who = error instanceof TtsError ? error.provider : "desconhecido";
      console.warn(`[tts] erro code=${code} provider=${who} chars=${text.length}`);
    }
  } finally {
    activeTts -= 1;
    res.off("close", onClientClose);
  }
}
