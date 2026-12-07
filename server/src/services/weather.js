import { config } from "../config.js";

/**
 * Serviço meteorológico — Fase 4.1, Etapa A (Open-Meteo).
 *
 * Responsabilidades:
 * - Consultar https://api.open-meteo.com/v1/forecast com o `fetch` nativo
 *   (zero dependências novas), usando as 3 cidades autorizadas:
 *   Maracanaú, Pacatuba e Fortaleza (geocoding validado na Etapa 1 —
 *   docs/FASE4.1-PLANEJAMENTO.md, Seção 0).
 * - Normalizar a resposta em um payload estruturado e estável
 *   (contrato com o Gemini e com o frontend).
 * - Cache em memória com TTL, single-flight (sem chamadas duplicadas),
 *   stale-if-error e throttle mínimo entre chamadas upstream.
 *
 * Regras:
 * - Endpoint independente do Gemini: este módulo não toca em prompts,
 *   chat, adaptador OpenRouter ou Ollama.
 * - `current` do Open-Meteo é dados de MODELO meteorológico (passo de
 *   15 min), NÃO observação instantânea de estação — o payload sempre
 *   carrega `disclaimer` e `fetchedAt`.
 * - Falha upstream vira erro tipado (WeatherError), nunca dado inventado.
 * - Coordenadas "pedidas" (`coords`) e coordenadas do grid-cell retornado
 *   pelo modelo (`grid`) são preservadas em separado.
 */

export class WeatherError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
    this.provider = "open-meteo";
  }
}

/**
 * Cidades autorizadas — exclusivamente estas três.
 * IDs/geocoding validados via API oficial de geocoding do Open-Meteo
 * (Etapa 1): todas no Ceará, timezone America/Fortaleza.
 */
export const CITIES = Object.freeze({
  maracanau: Object.freeze({ id: "maracanau", name: "Maracanaú", lat: -3.87667, lon: -38.62556 }),
  pacatuba: Object.freeze({ id: "pacatuba", name: "Pacatuba", lat: -3.98417, lon: -38.62028 }),
  fortaleza: Object.freeze({ id: "fortaleza", name: "Fortaleza", lat: -3.71722, lon: -38.54306 }),
});

/** Ordem canônica: mesma resposta e mesma chave de cache, independente da entrada. */
const CANONICAL_ORDER = ["maracanau", "pacatuba", "fortaleza"];

const TIMEZONE = "America/Fortaleza";
const FORECAST_DAYS = 3; // hoje + 2 dias
const HOURLY_HORIZON = 24; // horizonte entregue ao Gemini: próximas 24h

export const DISCLAIMER =
  "Dados de modelo meteorológico do Open-Meteo (previsão/estimativa), não observação instantânea de estação meteorológica.";

const CURRENT_FIELDS = [
  "temperature_2m",
  "apparent_temperature",
  "relative_humidity_2m",
  "precipitation_probability",
  "weather_code",
  "wind_speed_10m",
  "wind_direction_10m",
  "uv_index",
].join(",");

const HOURLY_FIELDS = ["temperature_2m", "precipitation_probability", "weather_code"].join(",");

const DAILY_FIELDS = [
  "weather_code",
  "temperature_2m_max",
  "temperature_2m_min",
  "precipitation_probability_max",
  "uv_index_max",
].join(",");

/** Códigos WMO → português. Código desconhecido: rótulo explícito, nunca inventado. */
const WMO_LABELS = {
  0: "Céu limpo",
  1: "Predominantemente limpo",
  2: "Parcialmente nublado",
  3: "Encoberto",
  45: "Nevoeiro",
  48: "Nevoeiro com geada",
  51: "Garoa leve",
  53: "Garoa moderada",
  55: "Garoa intensa",
  56: "Garoa congelante leve",
  57: "Garoa congelante intensa",
  61: "Chuva leve",
  63: "Chuva moderada",
  65: "Chuva intensa",
  66: "Chuva congelante leve",
  67: "Chuva congelante intensa",
  71: "Neve leve",
  73: "Neve moderada",
  75: "Neve intensa",
  77: "Grãos de neve",
  80: "Pancadas de chuva leves",
  81: "Pancadas de chuva moderadas",
  82: "Pancadas de chuva violentas",
  85: "Pancadas de neve leves",
  86: "Pancadas de neve intensas",
  95: "Tempestade",
  96: "Tempestade com granizo leve",
  99: "Tempestade com granizo intensa",
};

export function wmoLabel(code) {
  if (code === null || code === undefined || code === "") return null;
  const n = Number(code);
  if (!Number.isFinite(n)) return null;
  return WMO_LABELS[n] ?? `Código WMO ${n}`;
}

/** Graus → ponto cardeal pt-BR (8 pontos: N, NE, L, SE, S, SO, O, NO). */
const WIND_DIRS = ["N", "NE", "L", "SE", "S", "SO", "O", "NO"];

export function windDirLabel(deg) {
  if (deg === null || deg === undefined || deg === "") return null;
  const n = Number(deg);
  if (!Number.isFinite(n)) return null;
  const index = Math.round((((n % 360) + 360) % 360) / 45) % 8;
  return WIND_DIRS[index];
}

/** Número finite ou null (nunca `undefined` no payload; `null` não vira 0). */
function num(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Timestamp → ISO8601 no horário de Fortaleza ("2026-11-01T17:30:00-03:00"). */
const FORTALEZA_FMT = new Intl.DateTimeFormat("sv-SE", {
  timeZone: TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** Exportado na Fase 4.2 para reuso pelo serviço de notícias (mesmo fuso). */
export function fortalezaIso(ms) {
  const parts = FORTALEZA_FMT.formatToParts(new Date(ms));
  const get = (type) => parts.find((p) => p.type === type)?.value ?? "00";
  // America/Fortaleza = UTC−03 o ano todo (Brasil sem DST desde 2019).
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}-03:00`;
}

/** Chave de entrada insensível a caixa/acentos/espaços ("Maracanaú" → "maracanau"). */
function normalizeCityKey(raw) {
  return String(raw)
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, "");
}

/**
 * Valida e resolve o parâmetro `cities`.
 * - `null`/`undefined`/vazio → as 3 cidades autorizadas.
 * - Lista separada por vírgulas → apenas as 3 autorizadas, deduplicadas,
 *   em ordem canônica. Qualquer cidade fora da lista → WEATHER_UNKNOWN_CITY.
 */
export function resolveCities(param) {
  if (param === null || param === undefined) {
    return CANONICAL_ORDER.map((id) => CITIES[id]);
  }
  const raw = String(param);
  if (raw.trim() === "") {
    return CANONICAL_ORDER.map((id) => CITIES[id]);
  }
  const tokens = raw.split(",").map((t) => t.trim()).filter(Boolean);
  const keys = [];
  for (const token of tokens) {
    const key = normalizeCityKey(token);
    if (!key) continue;
    if (!(key in CITIES)) {
      throw new WeatherError(
        "WEATHER_UNKNOWN_CITY",
        `Cidade não suportada: ${token}. Use apenas Maracanaú, Pacatuba ou Fortaleza.`
      );
    }
    if (!keys.includes(key)) keys.push(key);
  }
  if (keys.length === 0) {
    throw new WeatherError("WEATHER_UNKNOWN_CITY", "Nenhuma cidade válida informada.");
  }
  return CANONICAL_ORDER.filter((id) => keys.includes(id)).map((id) => CITIES[id]);
}

function buildForecastUrl(cities, weatherConfig) {
  const params = new URLSearchParams();
  params.set("latitude", cities.map((c) => c.lat).join(","));
  params.set("longitude", cities.map((c) => c.lon).join(","));
  params.set("current", CURRENT_FIELDS);
  params.set("hourly", HOURLY_FIELDS);
  params.set("daily", DAILY_FIELDS);
  params.set("forecast_days", String(FORECAST_DAYS));
  params.set("timezone", TIMEZONE);
  params.set("temperature_unit", "celsius");
  params.set("wind_speed_unit", "kmh");
  params.set("precipitation_unit", "mm");
  return `${weatherConfig.url}?${params.toString()}`;
}

/** GET ao Open-Meteo com timeout (AbortController) e erros tipados. */
async function requestForecast(cities, { fetchImpl, weatherConfig }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), weatherConfig.timeoutMs);
  let data;
  try {
    const response = await fetchImpl(buildForecastUrl(cities, weatherConfig), {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response || !response.ok) {
      const status = response?.status ?? 0;
      let reason = "";
      try {
        const body = await response?.json();
        reason =
          typeof body?.reason === "string"
            ? body.reason
            : typeof body?.error === "string"
              ? body.error
              : "";
      } catch {
        /* corpo sem JSON — segue sem reason */
      }
      throw new WeatherError(
        "WEATHER_UPSTREAM",
        `Open-Meteo respondeu com erro ${status || "desconhecido"}${reason ? `: ${reason}` : "."}`,
        status
      );
    }
    try {
      data = await response.json();
    } catch {
      throw new WeatherError("WEATHER_INVALID", "Open-Meteo retornou JSON inválido.");
    }
  } catch (error) {
    if (error instanceof WeatherError) throw error;
    if (controller.signal.aborted) {
      throw new WeatherError("WEATHER_TIMEOUT", "Tempo esgotado ao consultar o Open-Meteo.");
    }
    throw new WeatherError("WEATHER_UPSTREAM", "Não foi possível conectar ao Open-Meteo.");
  } finally {
    clearTimeout(timer);
  }
  // Erro do próprio Open-Meteo devolvido com HTTP 200 (comportamento documentado).
  if (data && typeof data === "object" && !Array.isArray(data) && data.error) {
    const reason = typeof data.reason === "string" ? data.reason : "";
    throw new WeatherError("WEATHER_UPSTREAM", `Open-Meteo retornou erro${reason ? `: ${reason}` : "."}`);
  }
  return data;
}

function normalizeCityData(city, item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    throw new WeatherError("WEATHER_INVALID", "Resposta do Open-Meteo em formato inesperado.");
  }
  const current = item.current;
  if (!current || typeof current !== "object") {
    throw new WeatherError("WEATHER_INVALID", `Dados atuais ausentes para ${city.name}.`);
  }
  const temperatureC = num(current.temperature_2m);
  if (temperatureC === null) {
    throw new WeatherError("WEATHER_INVALID", `Temperatura ausente ou inválida para ${city.name}.`);
  }

  const hourly = item.hourly;
  if (!hourly || !Array.isArray(hourly.time)) {
    throw new WeatherError("WEATHER_INVALID", `Previsão horária ausente para ${city.name}.`);
  }
  const daily = item.daily;
  if (!daily || !Array.isArray(daily.time)) {
    throw new WeatherError("WEATHER_INVALID", `Previsão diária ausente para ${city.name}.`);
  }

  // Horizonte: a partir da hora atual ("2026-11-01T17:30" → "2026-11-01T17").
  const currentHourKey = typeof current.time === "string" ? current.time.slice(0, 13) : "";
  let startIdx = currentHourKey
    ? hourly.time.findIndex((t) => typeof t === "string" && t.slice(0, 13) === currentHourKey)
    : -1;
  if (startIdx < 0) startIdx = 0;

  const hourlyOut = [];
  const endIdx = Math.min(startIdx + HOURLY_HORIZON, hourly.time.length);
  for (let i = startIdx; i < endIdx; i++) {
    const code = num(hourly.weather_code?.[i]);
    hourlyOut.push({
      time: hourly.time[i],
      temperatureC: num(hourly.temperature_2m?.[i]),
      precipProbabilityPct: num(hourly.precipitation_probability?.[i]),
      weatherCode: code,
      weatherLabel: code === null ? null : wmoLabel(code),
    });
  }

  const dailyOut = [];
  for (let i = 0; i < daily.time.length; i++) {
    const code = num(daily.weather_code?.[i]);
    dailyOut.push({
      date: daily.time[i],
      temperatureMinC: num(daily.temperature_2m_min?.[i]),
      temperatureMaxC: num(daily.temperature_2m_max?.[i]),
      precipProbabilityMaxPct: num(daily.precipitation_probability_max?.[i]),
      uvIndexMax: num(daily.uv_index_max?.[i]),
      weatherCode: code,
      weatherLabel: code === null ? null : wmoLabel(code),
    });
  }

  const currentCode = num(current.weather_code);
  const windDeg = num(current.wind_direction_10m);
  const gridLat = num(item.latitude);
  const gridLon = num(item.longitude);

  return {
    id: city.id,
    name: city.name,
    // Coordenadas pedidas (geocoding validado) vs. coordenadas do grid retornadas.
    coords: { lat: city.lat, lon: city.lon },
    grid: gridLat !== null && gridLon !== null ? { lat: gridLat, lon: gridLon } : null,
    current: {
      time: typeof current.time === "string" ? current.time : null,
      temperatureC,
      apparentC: num(current.apparent_temperature),
      humidityPct: num(current.relative_humidity_2m),
      precipProbabilityPct: num(current.precipitation_probability),
      weatherCode: currentCode,
      weatherLabel: currentCode === null ? null : wmoLabel(currentCode),
      windKmh: num(current.wind_speed_10m),
      windDirDeg: windDeg,
      windDirLabel: windDirLabel(windDeg),
      uvIndex: num(current.uv_index),
    },
    hourly: hourlyOut,
    daily: dailyOut,
  };
}

/**
 * Um local por coordenada: objeto único (1 cidade) ou lista (multi-cidade).
 * A forma do JSON muda conforme o nº de coordenadas — tratar os dois casos.
 */
async function fetchCities(cities, deps) {
  const data = await requestForecast(cities, deps);
  const items = Array.isArray(data) ? data : [data];
  if (items.length !== cities.length) {
    throw new WeatherError(
      "WEATHER_INVALID",
      `Open-Meteo retornou ${items.length} local(is) para ${cities.length} solicitado(s).`
    );
  }
  return cities.map((city, i) => normalizeCityData(city, items[i]));
}

function buildPayload(citiesData, nowMs) {
  return {
    source: "open-meteo",
    fetchedAt: fortalezaIso(nowMs),
    timezone: TIMEZONE,
    disclaimer: DISCLAIMER,
    stale: false,
    cities: citiesData,
  };
}

// ---------------------------------------------------------------------------
// Cache em memória: TTL + single-flight + stale-if-error + throttle.
// ---------------------------------------------------------------------------

const cache = new Map(); // key (ids ordenados) → { payload, fetchedAt }
const inFlight = new Map(); // key → Promise em andamento (single-flight)
let lastUpstreamAttemptAt = -Infinity; // throttle global por processo

/** Uso exclusivo de testes: zera cache, voos e throttle. */
export function resetWeatherCache() {
  cache.clear();
  inFlight.clear();
  lastUpstreamAttemptAt = -Infinity;
}

/**
 * Consulta principal.
 * - HIT no cache (TTL válido) → retorno imediato, sem chamada upstream.
 * - Voo em andamento para a mesma chave → aguarda a MESMA promise (1 fetch).
 * - Throttle ativo (60 s) → serve cache expirado como `stale`; sem cache →
 *   WEATHER_THROTTLE (não repete chamada em rajada).
 * - Falha upstream com cache expirado → serve `stale: true` (stale-if-error);
 *   sem cache → propaga o WeatherError.
 */
export async function getWeather({
  cities,
  fetchImpl = globalThis.fetch,
  now = Date.now(),
  weatherConfig = config.weather,
} = {}) {
  if (!weatherConfig.enabled) {
    throw new WeatherError("WEATHER_DISABLED", "Serviço meteorológico desativado.");
  }

  const list = Array.isArray(cities) && cities.length > 0 ? cities : resolveCities(null);
  for (const city of list) {
    if (!city || !(city.id in CITIES)) {
      throw new WeatherError("WEATHER_UNKNOWN_CITY", "Cidade não autorizada.");
    }
  }
  const key = list.map((c) => c.id).sort().join(",");

  const entry = cache.get(key);
  if (entry && now - entry.fetchedAt < weatherConfig.ttlMs) {
    return { ...entry.payload, stale: false };
  }

  const pending = inFlight.get(key);
  if (pending) return pending;

  if (now - lastUpstreamAttemptAt < weatherConfig.minIntervalMs) {
    if (entry) return { ...entry.payload, stale: true };
    throw new WeatherError(
      "WEATHER_THROTTLE",
      "Consulta meteorológica repetida: aguarde o intervalo mínimo entre chamadas."
    );
  }

  const flight = (async () => {
    lastUpstreamAttemptAt = now;
    try {
      const citiesData = await fetchCities(list, { fetchImpl, weatherConfig });
      const payload = buildPayload(citiesData, now);
      cache.set(key, { payload, fetchedAt: now });
      return { ...payload, stale: false };
    } catch (error) {
      // Stale-if-error: há dado anterior (mesmo expirado)? Serve com aviso.
      if (entry) return { ...entry.payload, stale: true };
      throw error;
    }
  })();

  inFlight.set(key, flight);
  try {
    return await flight;
  } finally {
    inFlight.delete(key);
  }
}
