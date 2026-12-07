import { config } from "../config.js";
import { sendJson } from "./health.js";
import { getWeather, resolveCities, WeatherError } from "../services/weather.js";

/**
 * GET /api/weather — Fase 4.1, Etapa A.
 *
 * Endpoint meteorológico INDEPENDENTE do Gemini: não altera prompts, chat,
 * adaptador OpenRouter nem Ollama. Aceita somente Maracanaú, Pacatuba e
 * Fortaleza (`?cities=` opcional, padrão = as 3).
 *
 * Mapa de status:
 * - 200 → payload estruturado (source, fetchedAt, stale, disclaimer, cities)
 * - 400 → WEATHER_UNKNOWN_CITY (cidade fora da lista autorizada)
 * - 429 → WEATHER_THROTTLE (chamadas repetidas em rajada)
 * - 503 → WEATHER_DISABLED / WEATHER_TIMEOUT / WEATHER_UPSTREAM / WEATHER_INVALID
 * - 500 → erro inesperado (nunca vaza detalhe interno)
 */
export async function handleWeather(req, res, url, deps = {}) {
  if (!config.weather.enabled) {
    sendJson(res, 503, {
      error: { code: "WEATHER_DISABLED", message: "Serviço meteorológico desativado." },
    });
    return;
  }

  let cities;
  try {
    cities = resolveCities(url.searchParams.get("cities"));
  } catch (error) {
    if (error instanceof WeatherError) {
      sendJson(res, 400, { error: { code: error.code, message: error.message } });
      return;
    }
    throw error;
  }

  try {
    const payload = await getWeather({ cities, ...deps });
    sendJson(res, 200, payload);
  } catch (error) {
    if (error instanceof WeatherError) {
      const status = error.code === "WEATHER_THROTTLE" ? 429 : 503;
      sendJson(res, status, { error: { code: error.code, message: error.message } });
      return;
    }
    console.error("[weather] erro inesperado:", error?.message);
    sendJson(res, 500, {
      error: { code: "WEATHER_ERROR", message: "Erro inesperado ao consultar o clima." },
    });
  }
}
