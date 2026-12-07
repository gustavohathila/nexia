# J.A.R.V.I.S. — Fase 4.1 · Relatório da Etapa A

## Integração meteorológica Open-Meteo: serviço, cache e endpoint

**Data:** 2026-11-01 · **Status:** ETAPA A CONCLUÍDA (82/82 testes verdes)

Escopo autorizado (conforme `docs/FASE4.1-PLANEJAMENTO.md`): serviço + cache +
endpoint `GET /api/weather` + testes offline + documentação. **Nenhuma
integração com Gemini, prompt, chat, frontend, Ollama ou adaptador OpenRouter
foi alterada.**

---

## 1. Resultado dos testes

```
tests 82 | pass 82 | fail 0 | duration ~448 ms
```

- **51 testes anteriores** (Fases 2/3/3.1/3.1.1) — **continuam verdes, sem
  nenhuma alteração**.
- **31 testes novos** em `server/test/weather.test.js` — 100% offline, com
  `fetchImpl` falso (nenhuma chamada real ao Open-Meteo na bateria).

Cobertura dos novos testes:

| Área | Cenários |
|---|---|
| `resolveCities` | padrão 3 cidades, caixa/acentos/espaços, duplicatas, cidade fora da lista → `WEATHER_UNKNOWN_CITY` |
| Rótulos | WMO traduzido + desconhecido explícito (`Código WMO 42`) + nulo; vento graus→cardeal (8 pontos) + inválido |
| Normalização | contrato completo (coords vs grid, current, hourly 24h da hora atual, daily 3 dias), objeto único, nº divergente, `current` ausente, temperatura ausente, campos opcionais → `null` |
| Erros upstream | HTTP 500, HTTP 400 com `reason`, timeout (AbortController), falha de conexão, JSON inválido, desativado |
| Cache | HIT sem fetch, TTL expirado refetch, chave própria por subconjunto |
| Concorrência | single-flight (2 chamadas = 1 fetch), stale-if-error, throttle sem cache (429/`WEATHER_THROTTLE` sem fetch), throttle com cache expirado (serve stale) |
| Rota | 200 padrão (3 cidades), 200 subconjunto, 400 inválida (sem fetch), 400 lista mista, 503 upstream, 429 rajada, 503 desativado |

## 2. Validação com servidor real (sem chamar o Open-Meteo)

Instância temporária do backend (nova porta 3999, **seu backend na 3001 não foi
tocado**; processo temporário encerrado ao final):

| Endpoint | Resultado |
|---|---|
| `GET /api/health` | **200** — `provider: openrouter`, `model: google/gemini-2.5-flash` (único modelo ativo preservado) |
| `GET /api/models` | **200** — lista inalterada |
| `GET /api/rota-que-nao-existe` | **404** — `NOT_FOUND` preservado |
| `GET /api/weather?cities=rio` | **400** — `WEATHER_UNKNOWN_CITY` (validação ANTES de qualquer fetch) |

## 3. Arquivos criados e modificados

| Arquivo | Ação | Conteúdo |
|---|---|---|
| `server/src/services/weather.js` | **criado** | Cidades autorizadas (geocoding validado), fetch com timeout, normalização, WMO→pt-BR, cardeais do vento, `WeatherError`, cache TTL + single-flight + stale-if-error + throttle |
| `server/src/routes/weather.js` | **criado** | `handleWeather` — GET `/api/weather` (400/429/503/503 tipados), reutiliza `sendJson` |
| `server/test/weather.test.js` | **criado** | 31 testes offline (serviço + rota) |
| `server/src/config.js` | **modificado** | Bloco `weather` (enabled, url, ttlMs=600000, timeoutMs=5000, minIntervalMs=60000) + validação `WEATHER_URL` https |
| `server/src/server.js` | **modificado** | Import + registro de `GET /api/weather` (mesmo padrão das rotas existentes) |
| `docs/FASE4.1-PLANEJAMENTO.md` | existente | Etapa 1 (planejamento), inalterado |
| `docs/RELATORIO-FASE4.1-ETAPA-A.md` | **criado** | Este relatório |

**Não alterados:** `prompts.js`, `chat.js`, `openrouter.js`, `router.js`,
`ollama.js`, `constraints.js`, `generation.js`, `validate.js`, `loadEnv.js`,
frontend (`client/`), testes anteriores, `.env`, histórico/memória.

## 4. Contrato do endpoint

```
GET /api/weather                    → as 3 cidades
GET /api/weather?cities=fortaleza   → subconjunto (somente as 3 autorizadas)
```

Resposta 200:

```jsonc
{
  "source": "open-meteo",
  "fetchedAt": "2026-11-01T17:30:00-03:00",   // última atualização (America/Fortaleza)
  "timezone": "America/Fortaleza",
  "disclaimer": "Dados de modelo meteorológico do Open-Meteo (previsão/estimativa), não observação instantânea de estação meteorológica.",
  "stale": false,                              // true = servido do cache expirado
  "cities": [{
    "id": "fortaleza", "name": "Fortaleza",
    "coords": { "lat": -3.71722, "lon": -38.54306 },  // pedidas (geocoding validado)
    "grid":   { "lat": -3.76098, "lon": -38.52966 },  // retornadas pelo modelo
    "current": { "temperatureC": 27.8, "apparentC": 30.9, "humidityPct": 71,
                 "precipProbabilityPct": 0, "weatherCode": 0, "weatherLabel": "Céu limpo",
                 "windKmh": 13.7, "windDirDeg": 81, "windDirLabel": "L", "uvIndex": 0,
                 "time": "2026-11-01T17:30" },
    "hourly": [ /* 24h a partir da hora atual: time, temperatureC, precipProbabilityPct, weatherCode, weatherLabel */ ],
    "daily":  [ /* hoje + 2 dias: date, temperatureMinC, temperatureMaxC, precipProbabilityMaxPct, uvIndexMax, weatherCode, weatherLabel */ ]
  }]
}
```

Erros: `400 WEATHER_UNKNOWN_CITY` · `429 WEATHER_THROTTLE` ·
`503 WEATHER_DISABLED | WEATHER_TIMEOUT | WEATHER_UPSTREAM | WEATHER_INVALID` ·
`500 WEATHER_ERROR` (genérico, sem vazar detalhe).

## 5. Comportamento do cache (validado por teste)

- **TTL 10 min** por chave de conjunto de cidades; HIT retorna sem fetch.
- **Single-flight:** requisições simultâneas compartilham a mesma promise (1 fetch).
- **Stale-if-error:** falha upstream com dado expirado serve `{ stale: true }`
  com `fetchedAt` original; sem dado, propaga o erro tipado.
- **Throttle 60 s** por processo: em rajada sem cache → `WEATHER_THROTTLE` sem
  tocar o upstream; com cache expirado → serve stale.
- **Unidades:** °C, km/h, mm, horários em `America/Fortaleza` (fixos na URL).
- **Disclaimer** sempre presente: dados de modelo (15 min), não estação.

## 6. Limitações registradas

1. **Sem validação ao vivo do 200:** a chamada real ao Open-Meteo com cidades
   válidas foi propositalmente **omitida** (autorização da Etapa A proíbe).
   O contrato foi validado na Etapa 1 com chamadas reais de leitura e aqui com
   fixtures fiéis. → **Teste de integração real pendente de autorização.**
2. `current` é modelo meteorológico de passo 15-min (não estação) — disclaimer
   obrigatório no payload (R7 do planejamento).
3. Coordenada do grid ≠ coordenada pedida (comportamento documentado) —
   preservadas em `coords`/`grid` separados (R6).
4. Cache em memória: zera ao reiniciar o servidor (por design, sem persistência).
5. `forecast_days=3` e horizonte horário de 24h fixos no serviço (constantes
   `FORECAST_DAYS`/`HOURLY_HORIZON`); não há UI de administração (TTL puro).
6. Detecção de intenção meteorológica no chat **não existe nesta etapa**
   (Etapa B, exige autorização; inclui o ajuste do bloco ACCURACY — R1).

## 7. Configuração (opcional — sem `.env` obrigatório)

| Variável | Padrão | Descrição |
|---|---|---|
| `WEATHER_ENABLED` | `true` | Ativa/desativa o serviço (desativado → 503) |
| `WEATHER_URL` | `https://api.open-meteo.com/v1/forecast` | Endpoint (deve ser https) |
| `WEATHER_TTL_MS` | `600000` | TTL do cache (10 min) |
| `WEATHER_TIMEOUT_MS` | `5000` | Timeout do fetch |
| `WEATHER_MIN_INTERVAL_MS` | `60000` | Throttle entre chamadas upstream |

Nenhuma chave é necessária (API pública). Nenhum `.env` foi alterado.

## 8. Conformidade com as restrições da Etapa A

- ✅ Somente Maracanaú, Pacatuba e Fortaleza (validação estrita, 400 caso contrário)
- ✅ `coords` (pedidas) e `grid` (retornadas) preservadas
- ✅ `fetchedAt`, `stale`, `source` e `disclaimer` no payload
- ✅ Modelo ≠ estação sinalizado
- ✅ Somente `fetch` nativo; zero dependências novas (`package.json` intocado)
- ✅ Zero chamadas reais na bateria de testes
- ✅ Endpoint independente do Gemini
- ✅ Gemini 2.5 Flash único modelo ativo; NDJSON, histórico, memória, endpoints
  antigos e frontend intactos
- ✅ Nenhum commit criado

---

**Aguardando autorização para o teste de integração real (chamada ao
Open-Meteo via endpoint) e, em seguida, para a Etapa B (integração com o
Gemini + ajuste do bloco ACCURACY — autorização específica).**
