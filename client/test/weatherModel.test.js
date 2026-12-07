import test from "node:test";
import assert from "node:assert/strict";

import {
  NA,
  TIMEZONE,
  WEATHER_CITIES,
  buildWeatherCards,
  fmtClock,
  fmtNumber,
  fmtPercent,
  fmtWind,
  weatherIconKind,
} from "../src/components/WeatherPanel/weatherModel.js";

// ---------------------------------------------------------------------------
// Formatação numérica — nenhum dado inventado; ausente → "Indisponível"
// ---------------------------------------------------------------------------

test("fmtNumber: null/undefined/vazio/inválido → Indisponível", () => {
  assert.equal(fmtNumber(null), NA);
  assert.equal(fmtNumber(undefined), NA);
  assert.equal(fmtNumber(""), NA);
  assert.equal(fmtNumber("abc"), NA);
  assert.equal(fmtNumber(NaN), NA);
});

test("fmtNumber: inteiro sem casa decimal; decimal com vírgula pt-BR", () => {
  assert.equal(fmtNumber(31), "31");
  assert.equal(fmtNumber(0), "0"); // zero é dado válido, não "Indisponível"
  assert.equal(fmtNumber(31.4), "31,4");
  assert.equal(fmtNumber(18.5), "18,5");
  assert.equal(fmtNumber("29"), "29");
});

test("fmtPercent e fmtWind: unidades corretas e ausência sinalizada", () => {
  assert.equal(fmtPercent(74), "74%");
  assert.equal(fmtPercent(74.5), "74,5%");
  assert.equal(fmtPercent(null), NA);

  assert.equal(fmtWind(18.5, "SE"), "18,5 km/h SE");
  assert.equal(fmtWind(12, null), "12 km/h");
  assert.equal(fmtWind(12, ""), "12 km/h");
  assert.equal(fmtWind(null, "N"), NA);
});

// ---------------------------------------------------------------------------
// Horário — fetchedAt exibido em America/Fortaleza (não o horário do modelo)
// ---------------------------------------------------------------------------

test("fmtClock: converte para America/Fortaleza (UTC−03)", () => {
  assert.equal(TIMEZONE, "America/Fortaleza");
  assert.equal(fmtClock("2026-11-06T14:35:00-03:00"), "14:35");
  assert.equal(fmtClock("2026-11-06T17:00:00Z"), "14:00"); // UTC → Fortaleza
  assert.equal(fmtClock("2026-01-01T23:30:00-03:00"), "23:30");
});

test("fmtClock: valor ausente ou inválido → Indisponível", () => {
  assert.equal(fmtClock(null), NA);
  assert.equal(fmtClock(""), NA);
  assert.equal(fmtClock("não é data"), NA);
});

// ---------------------------------------------------------------------------
// Ícones — agrupamento do código WMO (sem rótulo inventado)
// ---------------------------------------------------------------------------

test("weatherIconKind: mapeia os códigos WMO do backend para famílias de ícone", () => {
  assert.equal(weatherIconKind(0), "clear");
  assert.equal(weatherIconKind(1), "clear");
  assert.equal(weatherIconKind(2), "partly");
  assert.equal(weatherIconKind(3), "cloudy");
  assert.equal(weatherIconKind(45), "fog");
  assert.equal(weatherIconKind(48), "fog");
  assert.equal(weatherIconKind(51), "drizzle");
  assert.equal(weatherIconKind(57), "drizzle");
  assert.equal(weatherIconKind(61), "rain");
  assert.equal(weatherIconKind(65), "rain");
  assert.equal(weatherIconKind(80), "rain"); // pancadas de chuva
  assert.equal(weatherIconKind(82), "rain");
  assert.equal(weatherIconKind(71), "snow");
  assert.equal(weatherIconKind(85), "snow");
  assert.equal(weatherIconKind(86), "snow");
  assert.equal(weatherIconKind(95), "storm");
  assert.equal(weatherIconKind(99), "storm");
});

test("weatherIconKind: código ausente ou desconhecido → unknown", () => {
  assert.equal(weatherIconKind(null), "unknown");
  assert.equal(weatherIconKind(undefined), "unknown");
  assert.equal(weatherIconKind(""), "unknown");
  assert.equal(weatherIconKind("abc"), "unknown");
  assert.equal(weatherIconKind(999), "unknown");
});

// ---------------------------------------------------------------------------
// View-model das três cards
// ---------------------------------------------------------------------------

function makePayload() {
  return {
    source: "open-meteo",
    fetchedAt: "2026-11-06T14:35:00-03:00",
    timezone: "America/Fortaleza",
    disclaimer: "Dados de modelo meteorológico do Open-Meteo.",
    stale: false,
    cities: [
      {
        id: "maracanau",
        name: "Maracanaú",
        current: {
          time: "2026-11-06T14:15",
          temperatureC: 31.4,
          apparentC: 36.2,
          humidityPct: 74,
          weatherCode: 2,
          weatherLabel: "Parcialmente nublado",
          windKmh: 18.5,
          windDirLabel: "SE",
        },
      },
      {
        id: "pacatuba",
        name: "Pacatuba",
        current: {
          time: "2026-11-06T14:15",
          temperatureC: 29,
          apparentC: 33,
          humidityPct: 80,
          weatherCode: 61,
          weatherLabel: "Chuva leve",
          windKmh: 12,
          windDirLabel: "NE",
        },
      },
      {
        id: "fortaleza",
        name: "Fortaleza",
        current: {
          time: "2026-11-06T14:15",
          temperatureC: 32,
          apparentC: 37.5,
          humidityPct: 71,
          weatherCode: 0,
          weatherLabel: "Céu limpo",
          windKmh: 21,
          windDirLabel: "L",
        },
      },
    ],
  };
}

test("buildWeatherCards: payload completo → 3 cards na ordem canônica", () => {
  const cards = buildWeatherCards(makePayload());
  assert.equal(cards.length, 3);
  assert.deepEqual(
    cards.map((c) => c.id),
    ["maracanau", "pacatuba", "fortaleza"]
  );
  assert.deepEqual(
    cards.map((c) => c.name),
    ["Maracanaú", "Pacatuba", "Fortaleza"]
  );

  const [maracanau, pacatuba, fortaleza] = cards;
  assert.equal(maracanau.temperature, "31,4");
  assert.equal(maracanau.description, "Parcialmente nublado");
  assert.equal(maracanau.feelsLike, "36,2");
  assert.equal(maracanau.humidity, "74%");
  assert.equal(maracanau.wind, "18,5 km/h SE");
  assert.equal(maracanau.iconKind, "partly");

  assert.equal(pacatuba.temperature, "29");
  assert.equal(pacatuba.iconKind, "rain");

  assert.equal(fortaleza.temperature, "32");
  assert.equal(fortaleza.humidity, "71%");
  assert.equal(fortaleza.iconKind, "clear");
});

test("buildWeatherCards: mantém ordem canônica mesmo com cidades fora de ordem", () => {
  const payload = makePayload();
  payload.cities.reverse(); // fortaleza, pacatuba, maracanau
  const cards = buildWeatherCards(payload);
  assert.deepEqual(
    cards.map((c) => c.id),
    ["maracanau", "pacatuba", "fortaleza"]
  );
  assert.equal(cards[2].name, "Fortaleza");
  assert.equal(cards[2].temperature, "32");
});

test("buildWeatherCards: campos nulos viram Indisponível (nada é inventado)", () => {
  const payload = makePayload();
  payload.cities[0].current.apparentC = null;
  payload.cities[0].current.humidityPct = null;
  payload.cities[0].current.windKmh = null;
  payload.cities[0].current.windDirLabel = null;
  payload.cities[0].current.weatherLabel = null;
  payload.cities[0].current.weatherCode = null;

  const [maracanau] = buildWeatherCards(payload);
  assert.equal(maracanau.temperature, "31,4"); // temperatura segue vindo
  assert.equal(maracanau.feelsLike, NA);
  assert.equal(maracanau.humidity, NA);
  assert.equal(maracanau.wind, NA);
  assert.equal(maracanau.description, NA);
  assert.equal(maracanau.iconKind, "unknown");
});

test("buildWeatherCards: cidade ausente no payload → card com Indisponível e nome de fallback", () => {
  const payload = makePayload();
  payload.cities = payload.cities.filter((c) => c.id !== "pacatuba");
  const cards = buildWeatherCards(payload);
  assert.equal(cards.length, 3);
  assert.equal(cards[1].id, "pacatuba");
  assert.equal(cards[1].name, "Pacatuba");
  assert.equal(cards[1].temperature, NA);
  assert.equal(cards[1].description, NA);
});

test("buildWeatherCards: payload nulo → três cards só com Indisponível", () => {
  const cards = buildWeatherCards(null);
  assert.equal(cards.length, 3);
  for (const card of cards) {
    assert.equal(card.temperature, NA);
    assert.equal(card.feelsLike, NA);
    assert.equal(card.humidity, NA);
    assert.equal(card.wind, NA);
    assert.equal(card.description, NA);
    assert.equal(card.iconKind, "unknown");
  }
  assert.deepEqual(
    cards.map((c) => c.name),
    ["Maracanaú", "Pacatuba", "Fortaleza"]
  );
});

test("buildWeatherCards: city sem objeto current → Indisponível (sem crash)", () => {
  const payload = { cities: [{ id: "maracanau", name: "Maracanaú", current: null }] };
  const cards = buildWeatherCards(payload);
  assert.equal(cards[0].temperature, NA);
  assert.equal(cards[0].name, "Maracanaú");
});

test("WEATHER_CITIES: as três cidades autorizadas, em ordem canônica", () => {
  assert.deepEqual(
    WEATHER_CITIES.map((c) => c.id),
    ["maracanau", "pacatuba", "fortaleza"]
  );
  assert.deepEqual(
    WEATHER_CITIES.map((c) => c.name),
    ["Maracanaú", "Pacatuba", "Fortaleza"]
  );
});
