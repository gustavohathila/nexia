/**
 * Modelo puro do painel meteorológico — Fase 4.1, Etapa C.
 *
 * Funções sem React e sem DOM, usadas pelo WeatherPanel e cobertas por
 * testes (client/test/weatherModel.test.js). Nenhum dado é inventado:
 * tudo provém exclusivamente do payload de GET /api/weather; campo ausente
 * ou nulo vira "Indisponível".
 */

/** Texto exibido quando um valor não está disponível no payload. */
export const NA = "Indisponível";

/** Fuso exigido pelo enunciado para exibir horários. */
export const TIMEZONE = "America/Fortaleza";

/** As três cidades autorizadas, em ordem canônica (mesma do backend). */
export const WEATHER_CITIES = Object.freeze([
  Object.freeze({ id: "maracanau", name: "Maracanaú" }),
  Object.freeze({ id: "pacatuba", name: "Pacatuba" }),
  Object.freeze({ id: "fortaleza", name: "Fortaleza" }),
]);

function toNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Número → texto pt-BR (mesma convenção do backend em routes/chat.js):
 * inteiro sem casa decimal; não inteiro com 1 casa e vírgula.
 * null/undefined/inválido → "Indisponível".
 */
export function fmtNumber(value, digits = 1) {
  const n = toNumber(value);
  if (n === null) return NA;
  return Number.isInteger(n) ? String(n) : n.toFixed(digits).replace(".", ",");
}

/** Percentual → "74%" ou "Indisponível". */
export function fmtPercent(value) {
  const text = fmtNumber(value);
  return text === NA ? NA : `${text}%`;
}

/** Vento → "18,5 km/h SE" (direção opcional) ou "Indisponível". */
export function fmtWind(speed, dirLabel) {
  const text = fmtNumber(speed);
  if (text === NA) return NA;
  const dir = typeof dirLabel === "string" && dirLabel.trim() ? dirLabel.trim() : "";
  return dir ? `${text} km/h ${dir}` : `${text} km/h`;
}

/**
 * ISO8601 (fornecido pelo backend, com offset) → "HH:MM" em America/Fortaleza.
 * Recebe o horário da ATUALIZAÇÃO (fetchedAt), não o horário de observação
 * do modelo (current.time). Valor ausente/inválido → "Indisponível".
 */
const CLOCK_FMT = new Intl.DateTimeFormat("pt-BR", {
  timeZone: TIMEZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function fmtClock(iso) {
  if (typeof iso !== "string" || iso.trim() === "") return NA;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return NA;
  return CLOCK_FMT.format(date);
}

/** Agrupamento do código WMO → família de ícone (nunca inventa rótulo). */
export function weatherIconKind(code) {
  if (code === null || code === undefined || code === "") return "unknown";
  const n = Number(code);
  if (!Number.isFinite(n)) return "unknown";
  if (n === 0 || n === 1) return "clear";
  if (n === 2) return "partly";
  if (n === 3) return "cloudy";
  if (n === 45 || n === 48) return "fog";
  if (n >= 51 && n <= 57) return "drizzle";
  if ((n >= 61 && n <= 67) || (n >= 80 && n <= 82)) return "rain";
  if ((n >= 71 && n <= 77) || n === 85 || n === 86) return "snow";
  if (n >= 95 && n <= 99) return "storm"; // WMO válido: 95–99
  return "unknown";
}

/**
 * Payload → view-model das três cards (ordem canônica garantida pelo frontend,
 * mesmo que o backend responda menos cidades: ausência vira "Indisponível").
 */
export function buildWeatherCards(payload) {
  const byId = new Map();
  for (const city of payload?.cities ?? []) {
    if (city && typeof city === "object" && city.id) byId.set(city.id, city);
  }

  return WEATHER_CITIES.map((fallback) => {
    const city = byId.get(fallback.id) ?? null;
    const current = city && typeof city.current === "object" && city.current ? city.current : null;
    const description =
      typeof current?.weatherLabel === "string" && current.weatherLabel.trim()
        ? current.weatherLabel
        : NA;

    return {
      id: fallback.id,
      name: typeof city?.name === "string" && city.name.trim() ? city.name : fallback.name,
      temperature: fmtNumber(current?.temperatureC),
      description,
      feelsLike: fmtNumber(current?.apparentC),
      humidity: fmtPercent(current?.humidityPct),
      wind: fmtWind(current?.windKmh, current?.windDirLabel),
      iconKind: weatherIconKind(current?.weatherCode),
    };
  });
}
