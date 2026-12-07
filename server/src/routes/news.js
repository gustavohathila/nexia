import { config } from "../config.js";
import { sendJson } from "./health.js";
import { getNews, normalizeParams, NewsError } from "../services/news.js";
import { getArticle, ArticleError } from "../services/article.js";

/**
 * GET /api/news — Fase 4.2, Etapa A.
 *
 * Endpoint de notícias INDEPENDENTE do Gemini: não altera prompts, chat,
 * adaptador OpenRouter nem Ollama. Fontes = lista fixa de feeds públicos
 * (DEFAULT_FEEDS ou NEWS_FEEDS), nunca controlada por query string.
 *
 * Parâmetros (§4 do plano): category (all|tech|ai|dev|security, padrão all),
 * q (1–100 chars, busca accent-insensitive), limit (1–50, padrão 20),
 * fresh (0|1, padrão 0 — ignora TTL mas respeita throttle por fonte).
 *
 * Mapa de status:
 * - 200 → payload (sucesso parcial possível: fontes caídas em sources[])
 * - 400 → NEWS_BAD_PARAM (category/limit/q/fresh inválidos)
 * - 429 → NEWS_THROTTLE (chamadas repetidas em rajada sem cache)
 * - 503 → NEWS_DISABLED / NEWS_TIMEOUT / NEWS_UPSTREAM / NEWS_INVALID
 * - 500 → erro inesperado (nunca vaza detalhe interno)
 */
export async function handleNews(req, res, url, deps = {}) {
  const newsConfig = deps.newsConfig ?? config.news;
  if (!newsConfig.enabled) {
    sendJson(res, 503, {
      error: { code: "NEWS_DISABLED", message: "Serviço de notícias desativado." },
    });
    return;
  }

  try {
    const params = normalizeParams({
      category: url.searchParams.get("category"),
      q: url.searchParams.get("q"),
      limit: url.searchParams.get("limit"),
      fresh: url.searchParams.get("fresh"),
    });
    const payload = await getNews({ ...params, ...deps });
    sendJson(res, 200, payload);
  } catch (error) {
    if (error instanceof NewsError) {
      const status =
        error.code === "NEWS_BAD_PARAM" ? 400 : error.code === "NEWS_THROTTLE" ? 429 : 503;
      sendJson(res, status, { error: { code: error.code, message: error.message } });
      return;
    }
    console.error("[news] erro inesperado:", error?.message);
    sendJson(res, 500, {
      error: { code: "NEWS_ERROR", message: "Erro inesperado ao consultar as notícias." },
    });
  }
}

/**
 * GET /api/news/article?url=… — leitura de matérias (expansão da Fase 4.2).
 *
 * Monta a página de leitura de UMA notícia dentro do J.A.R.V.I.S.:
 * Tier 1 (corpo do feed) → Tier 2 (página pública) → fallback de metadados.
 * A URL é validada rigorosamente (somente http(s) público; anti-SSRF).
 *
 * Mapa de status:
 * - 200 → payload { article: { title, blocks, contentStatus, … } }
 * - 400 → ARTICLE_BAD_URL (sintaxe/protocolo inválidos)
 * - 403 → ARTICLE_BLOCKED (host interno, porta não padrão, credenciais)
 * - 429 → ARTICLE_THROTTLE (rajada de leituras novas)
 * - 503 → ARTICLE_DISABLED / ARTICLE_TIMEOUT / ARTICLE_UPSTREAM /
 *          ARTICLE_REDIRECT / ARTICLE_EXTRACT
 * - 500 → erro inesperado (nunca vaza detalhe interno)
 */
export async function handleArticle(req, res, url, deps = {}) {
  const newsConfig = deps.newsConfig ?? config.news;
  if (!newsConfig.enabled) {
    sendJson(res, 503, {
      error: { code: "ARTICLE_DISABLED", message: "Serviço de notícias desativado." },
    });
    return;
  }

  try {
    const payload = await getArticle({ url: url.searchParams.get("url"), ...deps });
    sendJson(res, 200, payload);
  } catch (error) {
    if (error instanceof ArticleError) {
      sendJson(res, error.status || 503, {
        error: { code: error.code, message: error.message },
      });
      return;
    }
    console.error("[article] erro inesperado:", error?.message);
    sendJson(res, 500, {
      error: { code: "ARTICLE_ERROR", message: "Erro inesperado ao carregar a matéria." },
    });
  }
}
