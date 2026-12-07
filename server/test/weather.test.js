import test from "node:test";
import assert from "node:assert/strict";
import { config } from "../src/config.js";
import {
  CITIES,
  WeatherError,
  DISCLAIMER,
  getWeather,
  resolveCities,
  resetWeatherCache,
  wmoLabel,
  windDirLabel,
} from "../src/services/weather.js";
import { handleWeather } from "../src/routes/weather.js";

/**
 * Testes da Fase 4.1, Etapa A — 100% offline.
 * Nenhuma chamada real é feita ao Open-Meteo: todos os cenários usam
 * fetchImpl falso (mesmo padrão de openrouter.test.js).
 */

const FIXED_MS = Date.UTC(2026, 10, 1, 20, 30, 0); // 2026-11-01T17:30:00-03:00

function wc(overrides = {}) {
  return {
    enabled: true,
    url: "https://open-meteo.test/v1/forecast",
    ttlMs: 600000,
    timeoutMs: 200,
    minIntervalMs: 60000,
    ...overrides,
  };
}

function jsonResponse(data, { status = 200 } = {}) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

/** Tempos horários de 48h a partir de 2026-11-01T00:00. */
function hourlyTimes(count = 48) {
  const out = [];
  for (let h = 0; h < count; h++) {
    const day = 1 + Math.floor(h / 24);
    const hour = h % 24;
    out.push(`2026-11-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00`);
  }
  return out;
}

function forecastItem({ temp = 27.5, code = 1, gridLat, gridLon } = {}) {
  const times = hourlyTimes(48);
  return {
    latitude: gridLat ?? -3.76,
    longitude: gridLon ?? -38.53,
    timezone: "America/Fortaleza",
    current: {
      time: "2026-11-01T17:30",
      interval: 900,
      temperature_2m: temp,
      apparent_temperature: temp + 2,
      relative_humidity_2m: 70,
      precipitation_probability: 10,
      weather_code: code,
      wind_speed_10m: 15,
      wind_direction_10m: 90,
      uv_index: 6,
    },
    hourly: {
      time: times,
      temperature_2m: times.map((_, i) => temp + (i % 5)),
      precipitation_probability: times.map((_, i) => i % 20),
      weather_code: times.map(() => code),
    },
    daily: {
      time: ["2026-11-01", "2026-11-02", "2026-11-03"],
      weather_code: [code, 61, 80],
      temperature_2m_max: [31, 32, 30],
      temperature_2m_min: [25, 26, 24],
      precipitation_probability_max: [20, 60, 40],
      uv_index_max: [9, 9, 8],
    },
  };
}

function threeCityList() {
  return [
    forecastItem({ temp: 26.6, gridLat: -3.9, gridLon: -38.59 }),
    forecastItem({ temp: 26.4 }),
    forecastItem({ temp: 27.8, code: 0 }),
  ];
}

function countingFetch(body, counter) {
  return async () => {
    counter.n += 1;
    return jsonResponse(typeof body === "function" ? body() : body);
  };
}

const FORTALEZA = resolveCities("fortaleza");
const ALL = resolveCities(null);

// ---------------------------------------------------------------------------
// resolveCities — aceita exclusivamente as 3 cidades autorizadas
// ---------------------------------------------------------------------------

test("resolveCities: padrão são as 3 cidades autorizadas em ordem canônica", () => {
  const cities = resolveCities(null);
  assert.deepEqual(
    cities.map((c) => c.id),
    ["maracanau", "pacatuba", "fortaleza"]
  );
  assert.deepEqual(cities[0], CITIES.maracanau);
});

test("resolveCities: subconjunto com caixa/acentos/espaços normalizados", () => {
  assert.deepEqual(
    resolveCities(" Fortaleza ").map((c) => c.id),
    ["fortaleza"]
  );
  assert.deepEqual(
    resolveCities("MARACANAÚ,pacatuba").map((c) => c.id),
    ["maracanau", "pacatuba"]
  );
  assert.deepEqual(resolveCities("fortaleza,fortaleza").map((c) => c.id), ["fortaleza"]);
});

test("resolveCities: cidade fora da lista → WEATHER_UNKNOWN_CITY", () => {
  assert.throws(
    () => resolveCities("rio"),
    (err) => err instanceof WeatherError && err.code === "WEATHER_UNKNOWN_CITY"
  );
  assert.throws(
    () => resolveCities("fortaleza,sao paulo"),
    (err) => err.code === "WEATHER_UNKNOWN_CITY"
  );
  assert.throws(
    () => resolveCities(","),
    (err) => err.code === "WEATHER_UNKNOWN_CITY"
  );
});

// ---------------------------------------------------------------------------
// Rótulos: WMO e direção do vento
// ---------------------------------------------------------------------------

test("wmoLabel: códigos conhecidos traduzidos; desconhecido explícito; nulo preservado", () => {
  assert.equal(wmoLabel(0), "Céu limpo");
  assert.equal(wmoLabel(51), "Garoa leve");
  assert.equal(wmoLabel(61), "Chuva leve");
  assert.equal(wmoLabel(95), "Tempestade");
  assert.equal(wmoLabel(42), "Código WMO 42"); // nunca inventa descrição
  assert.equal(wmoLabel(null), null);
  assert.equal(wmoLabel(undefined), null);
  assert.equal(wmoLabel("abc"), null);
});

test("windDirLabel: graus → cardeal pt-BR; inválido → null", () => {
  assert.equal(windDirLabel(0), "N");
  assert.equal(windDirLabel(45), "NE");
  assert.equal(windDirLabel(90), "L");
  assert.equal(windDirLabel(135), "SE");
  assert.equal(windDirLabel(180), "S");
  assert.equal(windDirLabel(225), "SO");
  assert.equal(windDirLabel(270), "O");
  assert.equal(windDirLabel(315), "NO");
  assert.equal(windDirLabel(360), "N");
  assert.equal(windDirLabel(359), "N");
  assert.equal(windDirLabel(null), null);
  assert.equal(windDirLabel("x"), null);
});

// ---------------------------------------------------------------------------
// Normalização do payload (contrato)
// ---------------------------------------------------------------------------

test("serviço: sucesso multi-cidade com contrato completo (coords vs grid)", async () => {
  resetWeatherCache();
  const counter = { n: 0 };
  const payload = await getWeather({
    cities: ALL,
    weatherConfig: wc(),
    now: FIXED_MS,
    fetchImpl: countingFetch(threeCityList(), counter),
  });

  assert.equal(counter.n, 1);
  assert.equal(payload.source, "open-meteo");
  assert.equal(payload.timezone, "America/Fortaleza");
  assert.equal(payload.stale, false);
  assert.equal(payload.fetchedAt, "2026-11-01T17:30:00-03:00");
  assert.equal(payload.disclaimer, DISCLAIMER);
  assert.match(payload.disclaimer, /modelo meteorológico/i);
  assert.equal(payload.cities.length, 3);

  const maracanau = payload.cities[0];
  assert.equal(maracanau.id, "maracanau");
  assert.equal(maracanau.name, "Maracanaú");
  // Coordenadas pedidas preservadas; grid (retornado) em separado.
  assert.deepEqual(maracanau.coords, { lat: -3.87667, lon: -38.62556 });
  assert.deepEqual(maracanau.grid, { lat: -3.9, lon: -38.59 });

  const fort = payload.cities[2];
  assert.equal(fort.current.temperatureC, 27.8);
  assert.equal(fort.current.apparentC, 29.8);
  assert.equal(fort.current.humidityPct, 70);
  assert.equal(fort.current.precipProbabilityPct, 10);
  assert.equal(fort.current.weatherCode, 0);
  assert.equal(fort.current.weatherLabel, "Céu limpo");
  assert.equal(fort.current.windKmh, 15);
  assert.equal(fort.current.windDirDeg, 90);
  assert.equal(fort.current.windDirLabel, "L");
  assert.equal(fort.current.uvIndex, 6);

  // Horizonte horário: da hora atual (17:00) por 24 pontos.
  assert.equal(fort.hourly.length, 24);
  assert.equal(fort.hourly[0].time, "2026-11-01T17:00");
  assert.equal(fort.hourly[23].time, "2026-11-02T16:00");

  // Diário: hoje + 2 dias.
  assert.equal(fort.daily.length, 3);
  assert.equal(fort.daily[0].date, "2026-11-01");
  assert.equal(fort.daily[1].temperatureMaxC, 32);
  assert.equal(fort.daily[1].temperatureMinC, 26);
  assert.equal(fort.daily[1].weatherLabel, "Chuva leve");
  assert.equal(fort.daily[2].uvIndexMax, 8);
});

test("serviço: resposta objeto único (1 cidade) também é aceita", async () => {
  resetWeatherCache();
  const counter = { n: 0 };
  const payload = await getWeather({
    cities: FORTALEZA,
    weatherConfig: wc(),
    now: FIXED_MS,
    fetchImpl: countingFetch(forecastItem({ temp: 28 }), counter),
  });
  assert.equal(counter.n, 1);
  assert.equal(payload.cities.length, 1);
  assert.equal(payload.cities[0].id, "fortaleza");
  assert.equal(payload.cities[0].current.temperatureC, 28);
});

test("serviço: número de locais divergente → WEATHER_INVALID", async () => {
  resetWeatherCache();
  await assert.rejects(
    () =>
      getWeather({
        cities: ALL,
        weatherConfig: wc(),
        now: FIXED_MS,
        fetchImpl: async () => jsonResponse([forecastItem(), forecastItem()]), // 2 ≠ 3
      }),
    (err) => err instanceof WeatherError && err.code === "WEATHER_INVALID"
  );
});

test("serviço: `current` ausente → WEATHER_INVALID (sem crash)", async () => {
  resetWeatherCache();
  const bad = forecastItem();
  delete bad.current;
  await assert.rejects(
    () =>
      getWeather({
        cities: FORTALEZA,
        weatherConfig: wc(),
        now: FIXED_MS,
        fetchImpl: async () => jsonResponse(bad),
      }),
    (err) => err.code === "WEATHER_INVALID"
  );
});

test("serviço: temperatura ausente → WEATHER_INVALID (sem crash)", async () => {
  resetWeatherCache();
  const bad = forecastItem();
  delete bad.current.temperature_2m;
  await assert.rejects(
    () =>
      getWeather({
        cities: FORTALEZA,
        weatherConfig: wc(),
        now: FIXED_MS,
        fetchImpl: async () => jsonResponse(bad),
      }),
    (err) => err.code === "WEATHER_INVALID"
  );
});

test("serviço: campos opcionais ausentes viram null (nunca undefined)", async () => {
  resetWeatherCache();
  const item = forecastItem();
  delete item.current.uv_index;
  delete item.current.relative_humidity_2m;
  delete item.current.wind_direction_10m;
  const payload = await getWeather({
    cities: FORTALEZA,
    weatherConfig: wc(),
    now: FIXED_MS,
    fetchImpl: async () => jsonResponse(item),
  });
  const cur = payload.cities[0].current;
  assert.equal(cur.uvIndex, null);
  assert.equal(cur.humidityPct, null);
  assert.equal(cur.windDirDeg, null);
  assert.equal(cur.windDirLabel, null);
  assert.equal(cur.temperatureC, 27.5); // obrigatório permanece
});

// ---------------------------------------------------------------------------
// Erros upstream
// ---------------------------------------------------------------------------

test("serviço: HTTP 500 → WEATHER_UPSTREAM", async () => {
  resetWeatherCache();
  await assert.rejects(
    () =>
      getWeather({
        cities: ALL,
        weatherConfig: wc(),
        now: FIXED_MS,
        fetchImpl: async () => jsonResponse({ error: true, reason: "boom" }, { status: 500 }),
      }),
    (err) => err instanceof WeatherError && err.code === "WEATHER_UPSTREAM" && err.status === 500
  );
});

test("serviço: HTTP 400 com {error, reason} → WEATHER_UPSTREAM com o reason", async () => {
  resetWeatherCache();
  await assert.rejects(
    () =>
      getWeather({
        cities: ALL,
        weatherConfig: wc(),
        now: FIXED_MS,
        fetchImpl: async () =>
          jsonResponse({ error: true, reason: "Latitude es inválida" }, { status: 400 }),
      }),
    (err) => err.code === "WEATHER_UPSTREAM" && /Latitude es inválida/.test(err.message)
  );
});

test("serviço: timeout → WEATHER_TIMEOUT (AbortController)", async () => {
  resetWeatherCache();
  const never = (_url, opts) =>
    new Promise((_resolve, reject) => {
      opts.signal.addEventListener("abort", () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        reject(err);
      });
    });
  await assert.rejects(
    () => getWeather({ cities: ALL, weatherConfig: wc({ timeoutMs: 40 }), now: FIXED_MS, fetchImpl: never }),
    (err) => err instanceof WeatherError && err.code === "WEATHER_TIMEOUT"
  );
});

test("serviço: falha de conexão → WEATHER_UPSTREAM", async () => {
  resetWeatherCache();
  await assert.rejects(
    () =>
      getWeather({
        cities: ALL,
        weatherConfig: wc(),
        now: FIXED_MS,
        fetchImpl: async () => {
          throw new TypeError("fetch failed");
        },
      }),
    (err) => err.code === "WEATHER_UPSTREAM" && /conectar/.test(err.message)
  );
});

test("serviço: JSON inválido na resposta → WEATHER_INVALID", async () => {
  resetWeatherCache();
  await assert.rejects(
    () =>
      getWeather({
        cities: ALL,
        weatherConfig: wc(),
        now: FIXED_MS,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => {
            throw new SyntaxError("Unexpected token < in JSON");
          },
        }),
      }),
    (err) => err.code === "WEATHER_INVALID"
  );
});

test("serviço: desativado → WEATHER_DISABLED (sem chamada)", async () => {
  resetWeatherCache();
  const counter = { n: 0 };
  await assert.rejects(
    () =>
      getWeather({
        cities: ALL,
        weatherConfig: wc({ enabled: false }),
        now: FIXED_MS,
        fetchImpl: countingFetch(threeCityList(), counter),
      }),
    (err) => err.code === "WEATHER_DISABLED"
  );
  assert.equal(counter.n, 0);
});

// ---------------------------------------------------------------------------
// Cache, TTL, single-flight, stale-if-error, throttle
// ---------------------------------------------------------------------------

test("cache: HIT não chama o upstream e mantém fetchedAt", async () => {
  resetWeatherCache();
  const counter = { n: 0 };
  const fetchImpl = countingFetch(threeCityList, counter);
  const first = await getWeather({ cities: ALL, weatherConfig: wc(), now: FIXED_MS, fetchImpl });
  const second = await getWeather({ cities: ALL, weatherConfig: wc(), now: FIXED_MS + 1000, fetchImpl });
  assert.equal(counter.n, 1);
  assert.equal(first.stale, false);
  assert.equal(second.stale, false);
  assert.equal(second.fetchedAt, first.fetchedAt);
  assert.deepEqual(second.cities, first.cities);
});

test("cache: TTL expirado dispara nova consulta", async () => {
  resetWeatherCache();
  const counter = { n: 0 };
  const configTtl = wc({ ttlMs: 1000, minIntervalMs: 0 });
  const fetchImpl = countingFetch(threeCityList, counter);
  await getWeather({ cities: ALL, weatherConfig: configTtl, now: 0, fetchImpl });
  await getWeather({ cities: ALL, weatherConfig: configTtl, now: 999, fetchImpl });
  assert.equal(counter.n, 1); // ainda fresco em 999ms
  await getWeather({ cities: ALL, weatherConfig: configTtl, now: 1000, fetchImpl });
  assert.equal(counter.n, 2); // expirado em 1000ms
});

test("cache: subconjunto de cidades tem chave própria", async () => {
  resetWeatherCache();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    // 1ª chamada = as 3 cidades; 2ª = só Fortaleza (resposta de 1 local).
    return jsonResponse(calls === 1 ? threeCityList() : [forecastItem()]);
  };
  const configTtl = wc({ minIntervalMs: 0 });
  await getWeather({ cities: ALL, weatherConfig: configTtl, now: FIXED_MS, fetchImpl });
  await getWeather({ cities: FORTALEZA, weatherConfig: configTtl, now: FIXED_MS, fetchImpl });
  assert.equal(calls, 2); // chaves distintas → consultas distintas
});

test("single-flight: 2 chamadas simultâneas = 1 fetch", async () => {
  resetWeatherCache();
  let calls = 0;
  const fetchImpl = () => {
    calls += 1;
    return new Promise((resolve) => setTimeout(() => resolve(jsonResponse(threeCityList())), 25));
  };
  const [a, b] = await Promise.all([
    getWeather({ cities: ALL, weatherConfig: wc(), now: FIXED_MS, fetchImpl }),
    getWeather({ cities: ALL, weatherConfig: wc(), now: FIXED_MS, fetchImpl }),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(a, b);
  assert.equal(a.stale, false);
});

test("stale-if-error: falha upstream com cache expirado serve dado antigo com aviso", async () => {
  resetWeatherCache();
  const counter = { n: 0 };
  const configTtl = wc({ ttlMs: 1000, minIntervalMs: 0 });
  const first = await getWeather({
    cities: ALL,
    weatherConfig: configTtl,
    now: 0,
    fetchImpl: countingFetch(threeCityList, counter),
  });
  assert.equal(first.stale, false);

  const second = await getWeather({
    cities: ALL,
    weatherConfig: configTtl,
    now: 5000, // TTL venceu
    fetchImpl: async () => {
      counter.n += 1;
      throw new WeatherError("WEATHER_UPSTREAM", "indisponível");
    },
  });
  assert.equal(counter.n, 2); // tentativa ocorreu
  assert.equal(second.stale, true); // sinalizado ao consumidor
  assert.equal(second.fetchedAt, first.fetchedAt); // hora original preservada
  assert.equal(second.cities.length, 3);
});

test("throttle: sem cache, nova chamada dentro da janela → WEATHER_THROTTLE sem fetch", async () => {
  resetWeatherCache();
  const counter = { n: 0 };
  const configTtl = wc({ minIntervalMs: 60000 });
  await assert.rejects(
    () =>
      getWeather({
        cities: ALL,
        weatherConfig: configTtl,
        now: 100000,
        fetchImpl: async () => {
          counter.n += 1;
          throw new TypeError("down");
        },
      }),
    (err) => err.code === "WEATHER_UPSTREAM"
  );
  await assert.rejects(
    () =>
      getWeather({
        cities: ALL,
        weatherConfig: configTtl,
        now: 101000, // 1s depois, dentro da janela de 60s
        fetchImpl: countingFetch(threeCityList, counter),
      }),
    (err) => err.code === "WEATHER_THROTTLE"
  );
  assert.equal(counter.n, 1); // segunda NÃO tocou o upstream
});

test("throttle: com cache expirado na janela → serve stale sem nova chamada", async () => {
  resetWeatherCache();
  const counter = { n: 0 };
  const configTtl = wc({ ttlMs: 1000, minIntervalMs: 60000 });
  await getWeather({
    cities: ALL,
    weatherConfig: configTtl,
    now: 0,
    fetchImpl: countingFetch(threeCityList, counter),
  });
  const res = await getWeather({
    cities: ALL,
    weatherConfig: configTtl,
    now: 1500, // TTL venceu, mas throttle ainda ativo
    fetchImpl: countingFetch(threeCityList, counter),
  });
  assert.equal(counter.n, 1); // nenhuma nova chamada
  assert.equal(res.stale, true);
  assert.equal(res.cities.length, 3);
});

// ---------------------------------------------------------------------------
// Rota GET /api/weather
// ---------------------------------------------------------------------------

function fakeRes() {
  return {
    statusCode: null,
    headers: null,
    body: null,
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
      return this;
    },
    end(body) {
      this.body = body;
    },
  };
}

async function callRoute(search, deps = {}) {
  const res = fakeRes();
  const url = new URL(`http://127.0.0.1:3001/api/weather${search}`);
  await handleWeather({}, res, url, deps);
  return {
    status: res.statusCode,
    payload: res.body ? JSON.parse(res.body) : null,
  };
}

test("rota: GET /api/weather padrão → 200 com as 3 cidades", async () => {
  resetWeatherCache();
  const counter = { n: 0 };
  const { status, payload } = await callRoute("", {
    fetchImpl: countingFetch(threeCityList, counter),
    weatherConfig: wc(),
    now: FIXED_MS,
  });
  assert.equal(status, 200);
  assert.equal(counter.n, 1);
  assert.equal(payload.source, "open-meteo");
  assert.equal(payload.stale, false);
  assert.match(payload.fetchedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-03:00$/);
  assert.equal(payload.disclaimer, DISCLAIMER);
  assert.equal(payload.cities.length, 3);
  assert.deepEqual(
    payload.cities.map((c) => c.id),
    ["maracanau", "pacatuba", "fortaleza"]
  );
});

test("rota: ?cities=fortaleza → 200 somente com Fortaleza", async () => {
  resetWeatherCache();
  const counter = { n: 0 };
  const { status, payload } = await callRoute("?cities=fortaleza", {
    fetchImpl: countingFetch(forecastItem({ temp: 29 }), counter),
    weatherConfig: wc(),
    now: FIXED_MS,
  });
  assert.equal(status, 200);
  assert.equal(counter.n, 1);
  assert.equal(payload.cities.length, 1);
  assert.equal(payload.cities[0].id, "fortaleza");
});

test("rota: cidade não autorizada → 400 WEATHER_UNKNOWN_CITY sem fetch", async () => {
  resetWeatherCache();
  const counter = { n: 0 };
  const { status, payload } = await callRoute("?cities=rio", {
    fetchImpl: countingFetch(threeCityList, counter),
    weatherConfig: wc(),
    now: FIXED_MS,
  });
  assert.equal(status, 400);
  assert.equal(payload.error.code, "WEATHER_UNKNOWN_CITY");
  assert.equal(counter.n, 0);
});

test("rota: lista mista com cidade inválida → 400 sem fetch", async () => {
  resetWeatherCache();
  const counter = { n: 0 };
  const { status, payload } = await callRoute("?cities=fortaleza,sao paulo", {
    fetchImpl: countingFetch(threeCityList, counter),
    weatherConfig: wc(),
    now: FIXED_MS,
  });
  assert.equal(status, 400);
  assert.equal(payload.error.code, "WEATHER_UNKNOWN_CITY");
  assert.equal(counter.n, 0);
});

test("rota: falha upstream sem cache → 503 com código tipado", async () => {
  resetWeatherCache();
  const { status, payload } = await callRoute("", {
    fetchImpl: async () => jsonResponse({ error: true, reason: "manutenção" }, { status: 503 }),
    weatherConfig: wc(),
    now: FIXED_MS,
  });
  assert.equal(status, 503);
  assert.equal(payload.error.code, "WEATHER_UPSTREAM");
  assert.match(payload.error.message, /manutenção/);
});

test("rota: chamada repetida em rajada → 429 WEATHER_THROTTLE", async () => {
  resetWeatherCache();
  const configTtl = wc({ minIntervalMs: 60000 });
  const deps = {
    fetchImpl: async () => {
      throw new TypeError("down");
    },
    weatherConfig: configTtl,
    now: FIXED_MS,
  };
  const first = await callRoute("", deps);
  assert.equal(first.status, 503);
  const second = await callRoute("", deps);
  assert.equal(second.status, 429);
  assert.equal(second.payload.error.code, "WEATHER_THROTTLE");
});

test("rota: serviço desativado → 503 WEATHER_DISABLED", async () => {
  resetWeatherCache();
  const original = config.weather.enabled;
  config.weather.enabled = false;
  try {
    const { status, payload } = await callRoute("", {
      fetchImpl: async () => jsonResponse(threeCityList()),
    });
    assert.equal(status, 503);
    assert.equal(payload.error.code, "WEATHER_DISABLED");
  } finally {
    config.weather.enabled = original;
  }
});
