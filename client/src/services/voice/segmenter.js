/**
 * Segmentador de respostas para narração (Fase 7).
 *
 * Lógica pura, sem DOM: recebe os `delta` do stream NDJSON e devolve trechos
 * prontos para síntese, respeitando as recomendações oficiais do ElevenLabs
 * (dividir em limites de frase para preservar a prosódia no corte):
 *
 * - NÃO emite por token: só emite em fronteira de frase/ponto-final/nova linha.
 * - Agrupa trechos pequenos até `minChars` (evita fragmentos sem contexto).
 * - Corta em `maxChars` no limite de frase; nunca no meio de uma palavra
 *   (último recurso: corte rígido só em `hardMax`, para texto patológico).
 * - Preserva acentos, pontuação e a ordem original.
 * - Blocos de código (```) e o "resto" final são tratados no flush:
 *   código NUNCA é narrado (o chat textual continua mostrando tudo).
 */

export const SEGMENT_MIN_CHARS = 60;
export const SEGMENT_MAX_CHARS = 240;
export const SEGMENT_HARD_MAX = 480;

const STRONG_END = new Set([".", "!", "?", "…"]);
const WEAK_END = new Set([":", ";"]);
const CLOSERS = new Set([
  '"', "'", "”", "’", ")", "]", "}", "»", "›", "`", "*", "_", "~",
]);

/**
 * Converte markdown "visível" em fala natural:
 * remove marcadores, listas, tabelas e links — mantém texto, pontuação e
 * acentuação intactos. Blocos de código são removidos pelo segmentador.
 */
export function toSpeechText(text) {
  let out = String(text ?? "");
  // Escapes markdown (\* vira *)
  out = out.replace(/\\([\\`*_[\]{}()#+\-.!|>])/g, "$1");
  // Imagens e links: fica só o texto visível
  out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  out = out.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  // Código inline: `código` → código
  out = out.replace(/`([^`]+)`/g, "$1");
  // Marcadores de lista no início de linha (antes de remover * e _)
  out = out.replace(/^[ \t]{0,3}[-+*][ \t]+/gm, "");
  out = out.replace(/^[ \t]{0,3}\d{1,3}[.)][ \t]+/gm, "");
  // Títulos, citações e regras horizontais
  out = out.replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "");
  out = out.replace(/^[ \t]{0,3}>[ \t]?/gm, "");
  out = out.replace(/^[ \t]{0,3}([-*_])[ \t]*(?:\1[ \t]*){2,}$/gm, "");
  // Tabelas: remove as barras, mantém as células
  out = out.replace(/\|/g, " ");
  // Ênfase/riscado: só os marcadores
  out = out.replace(/\*\*|__|~~|\*|_/g, "");
  // Colapsa espaços horizontais (nova linha preservada)
  out = out.replace(/[ \t]{2,}/g, " ");
  return out;
}

/** Último recurso: onde cortar um trecho que estourou `max` (nunca no meio de palavra se houver espaço razoável). */
function splitLong(text, max, minChars) {
  const idx = text.lastIndexOf(" ", max);
  if (idx >= minChars) return idx;
  return Math.min(max, text.length);
}

/**
 * Procura a primeira fronteira de emissão em `text`.
 * Retorna o índice FINAL do trecho (exclusive) ou -1.
 * - forte (`.!?…` ou quebra de linha): emite quando o trecho ≥ minChars;
 * - fraca (`:;`): só quando o trecho já atingiu maxChars.
 */
function findBoundary(text, minChars, maxChars) {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (ch === "\n") {
      const len = text.slice(0, i + 1).trim().length;
      if (len >= minChars) return i + 1;
      continue;
    }

    if (!STRONG_END.has(ch) && !WEAK_END.has(ch)) continue;

    let j = i;
    while (j < text.length && (STRONG_END.has(text[j]) || WEAK_END.has(text[j]))) j += 1;
    while (j < text.length && CLOSERS.has(text[j])) j += 1;
    // Precisa de espaço depois (evita "3.5" e gírias); no fim do buffer,
    // espera o próximo delta para decidir.
    if (j >= text.length || !/\s/.test(text[j])) continue;

    const len = text.slice(0, j).trim().length;
    const strong = STRONG_END.has(ch);
    if (strong && len >= minChars) return j;
    if (!strong && len >= maxChars) return j;
  }
  return -1;
}

/**
 * Cria um segmentador para UMA resposta.
 * Uso: `push(delta)` durante o stream e `flush()` no evento `done`.
 *
 * @param {{minChars?: number, maxChars?: number, hardMax?: number}} [options]
 */
export function createSegmenter({
  minChars = SEGMENT_MIN_CHARS,
  maxChars = SEGMENT_MAX_CHARS,
  hardMax = SEGMENT_HARD_MAX,
} = {}) {
  let raw = ""; // entrada bruta ainda não processada
  let spoken = ""; // texto aguardando fronteira de frase
  let inFence = false; // dentro de bloco ``` (não narra)
  let openingPending = false; // marcador de abertura ainda sem quebra de linha

  /** Move `raw` para `spoken`, descartando blocos de código. */
  function processRaw(final) {
    for (;;) {
      if (inFence) {
        const nl = raw.indexOf("\n");
        if (nl === -1) {
          // Linha incompleta dentro do bloco: segura (ou descarta no final).
          if (final) raw = "";
          return;
        }
        const line = raw.slice(0, nl);
        raw = raw.slice(nl + 1);
        if (line.trimStart().startsWith("```")) {
          if (openingPending) {
            // Era a linha de ABERTURA segurada entre chunks: segue no bloco.
            openingPending = false;
          } else {
            inFence = false; // fechamento
          }
        }
        continue; // linha de conteúdo do código: descartada
      }

      const fence = raw.indexOf("```");
      if (fence !== -1) {
        const lineStart = raw.lastIndexOf("\n", fence) + 1;
        spoken += raw.slice(0, lineStart);
        const lineEnd = raw.indexOf("\n", fence);
        if (lineEnd === -1) {
          // Marcador de abertura ainda sem "\n": segura até o próximo chunk.
          raw = raw.slice(fence);
          inFence = true;
          openingPending = true;
          return;
        }
        raw = raw.slice(lineEnd + 1); // consome a linha ```lang
        inFence = true;
        continue;
      }
      spoken += raw;
      raw = "";
      return;
    }
  }

  /** Emite tudo o que já puder ser emitido nas regras atuais. */
  function drain() {
    const out = [];
    let guard = 0;
    while (spoken && guard < 1000) {
      guard += 1;
      const p = findBoundary(spoken, minChars, maxChars);

      if (p === -1) {
        // Sem fronteira: último recurso apenas passando de hardMax.
        if (spoken.trim().length < hardMax) break;
        const cut = splitLong(spoken, maxChars, minChars);
        const piece = toSpeechText(spoken.slice(0, cut)).trim();
        if (piece) out.push(piece);
        spoken = spoken.slice(cut);
        continue;
      }

      let segment = spoken.slice(0, p);
      const rest = spoken.slice(p);

      if (segment.trim().length > maxChars) {
        // Frase longa: corta no limite, sempre em espaço (nunca em palavra).
        const cut = splitLong(segment, maxChars, minChars);
        const piece = toSpeechText(segment.slice(0, cut)).trim();
        if (piece) out.push(piece);
        spoken = segment.slice(cut) + rest;
        continue;
      }

      const text = toSpeechText(segment).trim();
      if (text) out.push(text);
      spoken = rest;
    }
    return out;
  }

  return {
    /**
     * Alimenta com um fragmento do stream.
     * @param {string} chunk trecho recebido no evento `delta`
     * @returns {string[]} trechos prontos para síntese (pode ser vazio)
     */
    push(chunk) {
      if (typeof chunk !== "string" || chunk.length === 0) return [];
      raw += chunk;
      processRaw(false);
      return drain();
    },

    /**
     * Finaliza a resposta (evento `done`): emite o último trecho válido,
     * descarta bloco de código aberto e nunca descarta texto pendente.
     * @returns {string[]} trechos finais
     */
    flush() {
      processRaw(true);
      const out = drain();
      // Resto sem pontuação final: emite respeitando maxChars.
      let guard = 0;
      while (spoken && guard < 1000) {
        guard += 1;
        const len = spoken.trim().length;
        if (len <= maxChars) {
          const text = toSpeechText(spoken).trim();
          if (text) out.push(text);
          break;
        }
        const cut = splitLong(spoken, maxChars, minChars);
        const text = toSpeechText(spoken.slice(0, cut)).trim();
        if (text) out.push(text);
        spoken = spoken.slice(cut);
      }
      raw = "";
      spoken = "";
      inFence = false;
      openingPending = false;
      return out;
    },

    /** Texto ainda não emitido (diagnóstico/testes). */
    pending() {
      return raw + spoken;
    },
  };
}
