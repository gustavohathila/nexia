import { fetchBriefingTranslate } from "../api.js";
import { buildNewsScript } from "./briefingModel.js";

/**
 * Tradução da notícia do briefing — Correção 3 (etapa 4 em pt-BR).
 *
 * O RSS traz título/resumo em inglês; a fala do J.A.R.V.I.S. é em
 * português. Este módulo garante que o texto que chega ao TTS esteja
 * traduzido ANTES de ser falado:
 *
 * - `translateNewsItem` chama POST /api/briefing/translate (OpenRouter no
 *   backend, sem nova dependência) e devolve {title, summary} em pt-BR, ou
 *   `null` em QUALQUER falha — nunca lança, nunca deixa o briefing na mão;
 * - `newsSpeechScript` monta a fala final: com tradução → notícia em
 *   português; sem tradução → frase curta honesta em pt-BR (o inglês
 *   original NUNCA é lido em voz alta); com erro de consulta → a frase
 *   oficial de indisponibilidade.
 *
 * Nomes próprios/marcas/fontes (ex.: "Ars Technica") e números/fatos são
 * preservados pela tradução (exigido no backend) e trafegam intactos aqui.
 */

/** Reserva falada quando a tradução falha (pt-BR, curta, honesta). */
export const NEWS_TRANSLATION_FALLBACK =
  "Não consegui preparar a notícia em português agora, senhor. Prefiro dizer isso a lhe ler texto em inglês.";

/**
 * Traduz UM item de notícia (en → pt-BR).
 *
 * @param {object|null} item item selecionado para a etapa 4
 * @param {object} [options]
 * @param {AbortSignal} [options.signal] cancelamento (skip/desmontagem)
 * @param {Function} [options.request] injeção para testes
 * @returns {Promise<{title: string, summary: string}|null>} null = falhou
 */
export async function translateNewsItem(item, options = {}) {
  const { signal, request = fetchBriefingTranslate } = options ?? {};
  if (!item || typeof item.title !== "string" || item.title.trim() === "") return null;
  try {
    const out = await request(
      {
        title: item.title,
        summary: typeof item.summary === "string" ? item.summary : "",
        source: typeof item.source === "string" ? item.source : null,
      },
      { signal }
    );
    if (!out || typeof out.title !== "string" || out.title.trim() === "") return null;
    return {
      title: out.title.trim(),
      summary: typeof out.summary === "string" ? out.summary.trim() : "",
    };
  } catch {
    // Falha (rede, provedor, aborto) → null: o chamador usa a reserva pt-BR.
    return null;
  }
}

/**
 * Texto final da etapa 4 — o ÚLTIMO ponto antes do TTS.
 *
 * @param {object} input
 * @param {{item: object|null, isToday: boolean}|null} input.picked seleção
 * @param {string|null} [input.error]   erro da consulta de notícias
 * @param {{title: string, summary: string}|null} [input.translation]
 *   tradução pronta; null quando falhou (ou não havia notícia a traduzir)
 * @returns {string}
 */
export function newsSpeechScript(input = {}) {
  const { picked = null, error = null, translation = null } = input ?? {};
  if (error) return buildNewsScript(null, { error });
  const item = picked?.item ?? null;
  if (!item) return buildNewsScript(null, { isToday: picked?.isToday ?? false });
  // Sem tradução → NUNCA o inglês original: frase curta em pt-BR.
  if (!translation) return NEWS_TRANSLATION_FALLBACK;
  return buildNewsScript(
    { ...item, title: translation.title, summary: translation.summary },
    { isToday: picked?.isToday ?? true }
  );
}
