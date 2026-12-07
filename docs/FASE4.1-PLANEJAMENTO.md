# J.A.R.V.I.S. — Fase 4.1 · Etapa 1

## Auditoria e planejamento da integração meteorológica (Open-Meteo)

**Data:** 2026-11-01 · **Status:** PLANEJAMENTO (nenhuma funcionalidade implementada)

Esta é a **única alteração** desta etapa: a criação deste documento. Nenhum
código foi modificado, nenhuma dependência instalada, nenhum commit criado.

---

## 0. Validações executadas (somente leitura)

Antes de planejar, foram feitas chamadas **GET públicas e somente-leitura** à
API oficial do Open-Meteo para não escolher coordenadas nem formatos no chute:

1. **Geocoding validado** (`geocoding-api.open-meteo.com/v1/search`):

| Cidade | ID geocoding | Latitude | Longitude | admin1 | Timezone | População |
|---|---|---|---|---|---|---|
| Maracanaú | 3395473 | -3.87667 | -38.62556 | Ceará | America/Fortaleza | 251.613 |
| Pacatuba | 3393400 | -3.98417 | -38.62028 | Ceará | America/Fortaleza | 81.524 |
| Fortaleza | 3399415 | -3.71722 | -38.54306 | Ceará | America/Fortaleza | 2.400.000 |

As três cidades confirmadas no Ceará/Brasil, todas em `America/Fortaleza`.
**Observação:** a resposta do forecast retorna a coordenada real do *grid-cell*
exemplo: Fortaleza pedida `-3.71722/-38.54306` → retornou `-3.76098/-38.52966`
(a centena de km — comportamento documentado: "coordinate might be a few
kilometres away"). É esperado e deve ser registrado na resposta final.

2. **Formato do forecast validado** (`api.open-meteo.com/v1/forecast`):
   - `current` com temperatura, sensação, umidade, prob. precipitação,
     weather_code, vento (vel+direção) e UV — **todos os campos pedidos
     existem e voltaram preenchidos** (HTTP 200).
   - `hourly` (72 pontos p/ 3 dias) e `daily` (mín/máx, weather_code,
     prob. precipitação máxima, UV máx) funcionando com
     `timezone=America/Fortaleza`, unidades `celsius`/`kmh`/`mm` (que já são
     os padrões da API).
3. **Consulta multi-cidade em 1 requisição validada:** coordenadas separadas
   por vírgula retornam **JSON em forma de lista** (3 estruturas). Isso permite
   buscar as 3 cidades com **um único HTTP** — base do cache.

Conforme a documentação oficial, `current` é **dados de modelo meteorológico
(15 minutais)**, **não** observação instantânea de estação — distinção que
deve aparecer nas respostas ao usuário (Seção 4 do plano da fase).

---

## 1. Arquitetura meteorológica recomendada

**Serviço meteorológico independente + endpoint próprio + cache em memória
com TTL + injeção determinística de contexto para o Gemini.**

Princípios derivados da auditoria:

- **Zero novas dependências** — o backend hoje não tem campo `dependencies` no
  `package.json` (filosofia "micro-carregador .env: zero dependências"). O
  Open-Meteo é HTTP JSON puro: `fetch` nativo do Node 20+ é suficiente.
- **Padrão já existente reutilizado:** o projeto já resolve problemas "dado
  externo + prompt" com **blocos determinísticos injetados pelo backend**
  (`constraints.js` → `buildConstraintBlock` → system prompt). A integração
  meteorológica deve seguir exatamente esse desenho na primeira etapa.
- **Cache em memória (não em disco):** dados de clima mudam devagar; o projeto
  não tem sistema de persistência para serviços e não deve ganhar um só para
  isso.
- **Não acoplar ao fluxo de chat:** o Gemini só recebe dados meteorológicos
  quando a pergunta exigir — nunca em toda mensagem.

### Decisão de arquitetura (comparação registrada)

| Opção | Descrição | Prós | Contras | Veredito |
|---|---|---|---|---|
| **A. Injeção determinística** (recomendada p/ etapa inicial) | Detector de intenção meteorológica + bloco estruturado injetado no system prompt (padrão `constraints.js`) | Não toca no adaptador OpenRouter; 1 requisição ao LLM (custo/latência iguais aos de hoje); teste unitário puro; risco mínimo | Detecção é heurística (palavras-chave/cidades); menos "agêntica" | **Adotar primeiro** |
| **B. Function calling (tools)** | Gemini devolve `tool_call`; backend executa e reenvia | Detecção precisa; caminho padrão da indústria | Exige **loop de tools no adaptador** (mudança grande em `openrouter.js`), regra extra de streaming, reenvio = 2ª chamada paga, alteração de prompt | **Avaliar depois** como evolução, com autorização |

A opção A satisfaz todas as perguntas de exemplo ("Como está o clima em
Maracanaú?", "Qual das três cidades está mais quente?", "Vai chover hoje em
Pacatuba?", "Como estará o tempo amanhã em Fortaleza?", "Compare a previsão
das três cidades") porque os dados completos das 3 cidades entram no contexto
de forma estruturada — o Gemini compara/responde **sobre dados reais recebidos**,
nunca sobre memória do modelo.

---

## 2. Arquivos existentes que serão envolvidos

| Arquivo | Responsabilidade atual | Como será envolvido |
|---|---|---|
| `server/src/server.js` | Cria o `http.createServer` e **registra rotas manualmente** (`/api/health`, `/api/models`, `/api/chat`) + fallback 404 para `/api/*` + estático | **Registro do novo `GET /api/weather`** (adição mínima, mesmo padrão das existentes) |
| `server/src/config.js` | `readEnv()` + `DEFAULTS` + `validateConfig()`; exporta `config` | Novo bloco `weather` (TTL, timeout, enabled) com padrões seguros — sem exigir `.env` novo |
| `server/src/routes/health.js` | `handleHealth`, `handleModels` e o helper `sendJson(res, status, payload)` | Reutilizar `sendJson` no novo endpoint (sem duplicar código) |
| `server/src/routes/chat.js` | Fluxo do chat: validação → plano → stream NDJSON; mapa `ERROR_MESSAGES`; injeção do `constraintBlock` | **Ponto de integração da injeção meteorológica** (etapa futura com autorização): detectar intenção → montar bloco |
| `server/src/prompts.js` | `buildSystemPrompt(constraintBlock)` — blocos IDENTITY/ACCURACY/CONTRaints/STYLE/HISTORY | Receber o bloco meteorológico pelo **mesmo parâmetro já existente** (`constraintBlock` ou novo parâmetro aditivo). ⚠️ A linha "Você não tem internet nem acesso a arquivos" (bloco ACCURACY) **entrará em conflito** quando a injeção existir — ver Risco R1 (exige autorização para ajuste pontual) |
| `server/src/services/constraints.js` | Funções **puras**, sem I/O — referência de estilo para o novo serviço | Modelo de organização/nomenclatura (não será alterado) |
| `server/src/services/providers/openrouter.js` | Adaptador de streaming (Fase 3.1: captura `usage`) | **Não alterado** na etapa A (injeção de contexto é no payload de mensagens, montado em `chat.js`) |
| `server/src/middleware/cors.js` | CORS por origem allowlist, `GET, POST, OPTIONS` | Já cobre `GET` — sem mudança |
| `server/test/*.test.js` (4 arquivos, 51 testes) | `node:test` offline (fetchImpl/deps injetados) | **Intocados**; novos testes vão em arquivo novo |
| `client/src/services/api.js` | `request()` genérico + `streamChat()` NDJSON | Futuras chamadas de frontend (opcional) usariam `request("/weather")` — sem mudança agora |

**Não serão alterados nesta fase:** `ollama.js`, `router.js`, `generation.js`,
`validate.js`, `loadEnv.js`, histórico/memória, `eval/`, `.env` do usuário.

## 3. Novos arquivos que poderão ser necessários

| Arquivo | Conteúdo | Obrigatório? |
|---|---|---|
| `server/src/services/weather.js` | Serviço meteorológico: cidades, `fetch` com timeout, normalização, códigos WMO→pt-BR, erros próprios (`WeatherError`) | **Sim** |
| `server/src/services/weatherCache.js` (ou seção dentro de `weather.js`) | Cache em memória TTL + single-flight (dedupe) | **Sim** (pode nascer no mesmo arquivo) |
| `server/src/routes/weather.js` | `handleWeather(req, res)` — GET com `?cities=`, usa `sendJson` | **Sim** |
| `server/src/services/weatherIntent.js` (etapa com autorização) | Detector puro de intenção meteorológica na mensagem do usuário | Etapa 4 |
| `server/test/weather.test.js` | Testes do serviço (fetchImpl injetado, cache, WMO, erros) | **Sim** |
| `server/test/weatherRoute.test.js` (ou no mesmo) | Teste do endpoint com serviço mockado | **Sim** |
| `docs/FASE4.1.md` | Relatório de implementação (etapa final) | Sim (etapa final) |

## 4. Fluxo completo da consulta meteorológica

### 4.1 Endpoint direto (etapa inicial — sem Gemini)

```
Frontend/qualquer cliente
  │  GET /api/weather[?cities=maracanau,pacatuba,fortaleza]
  ▼
server.js ──► routes/weather.js (handleWeather)
  ▼
weather.js: getWeather(cidades)
  ├─ cache HIT (TTL válido)? ──► retorna cache {…, source:"cache", fetchedAt}
  ├─ single-flight em andamento? ──► aguarda a mesma promise (sem 2ª chamada)
  └─ MISS/EXPIRADO ──► fetch Open-Meteo (1 requisição multi-cidade)
        │  timeout 5000 ms (AbortController)
        │  params: current + hourly + daily + timezone=America/Fortaleza
        │          temperature_unit=celsius & wind_speed_unit=kmh & precipitation_unit=mm
        ▼
      normalização → payload estruturado (por cidade)
        ▼
      grava no cache (TTL 10 min) → retorna { data, fetchedAt, source:"open-meteo", stale:false }
  ▼
sendJson(res, 200 | 503, payload)
```

### 4.2 Payload estruturado (contrato com o Gemini e o frontend)

```jsonc
{
  "source": "open-meteo",
  "fetchedAt": "2026-11-01T17:30:00-03:00",   // última atualização dos dados
  "timezone": "America/Fortaleza",
  "disclaimer": "Dados de modelo meteorológico (Open-Meteo), não observação de estação em tempo real.",
  "cities": [
    {
      "id": "fortaleza",
      "name": "Fortaleza",
      "coords": { "lat": -3.71722, "lon": -38.54306 },   // pedidas
      "grid":   { "lat": -3.76098, "lon": -38.52966 },   // retornado pelo modelo
      "current": {
        "time": "2026-11-01T17:30",
        "temperatureC": 27.8, "apparentC": 30.9,
        "humidityPct": 71, "precipProbabilityPct": 0,
        "weatherCode": 0, "weatherLabel": "Céu limpo",
        "windKmh": 13.7, "windDirDeg": 81, "windDirLabel": "L",
        "uvIndex": 0
      },
      "hourly": [ /* próximas 24h: hora, temp, probChuva, condição */ ],
      "daily":  [ /* hoje + próximos dias: data, min, max, condição, probMax */ ]
    }
    // … demais cidades
  ]
}
```

Regras de conteúdo:
- Códigos **WMO** (0…99) traduzidos para pt-BR por mapa estático no backend
  (ex.: 51 → "Garoa leve"); fallback: `"Código WMO 51"` se desconhecido
  (nunca inventar descrição).
- Direção do vento em graus → rótulo cardeal pt-BR (N, NE, L, SE, S, SO, O, NO).
- Unidades já garantidas pela API: °C, km/h, mm (explícitas no request).
- Horários em `America/Fortaleza` (a API já converte com `timezone=`).

### 4.3 Fluxo com o Gemini (etapa futura — só com autorização)

```
mensagem do usuário (chat.js)
  ▼
weatherIntent.detect(text) ── não é clima? ──► fluxo atual intacto (zero custo extra)
  ▼ é clima
weather.getWeather(cidades relevantes)  ← cache (quase sempre HIT, 0 chamadas externas)
  ▼
monta bloco determinístico (padrão constraints.js):
  "[dados meteorológicos recebidos do backend em {fetchedAt} — fonte Open-Meteo…
   Fortaleza agora: 27,8 °C (sensação 30,9 °C)… ]"
  ▼
system prompt + bloco meteorológico + histórico ──► 1 única chamada ao Gemini
  ▼
resposta do Gemini APENAS sobre os dados do bloco
```

Custoso por design: **nenhuma chamada ao Open-Meteo sem intenção de clima** e
**nenhuma chamada extra ao Gemini** (mantém TTFT e custo atuais).

## 5. Estratégia de cache e atualização

| Aspecto | Decisão | Justificativa |
|---|---|---|
| Onde | **Memória do processo** (Map) | Simples; projeto não tem persistência para serviços; dados pequenos |
| TTL | **10 minutos** (configurável `WEATHER_TTL_MS`) | Condições atuais mudam devagar; forecast atualiza a cada 1–3 h; 10 min equilibra frescor × chamadas |
| Granularidade | **1 entrada por conjunto de cidades consultadas** (normalizar a chave: cidades ordenadas) | Evita explosão de chaves; a consulta padrão é sempre as 3 |
| Single-flight | **Sim** — promises em andamento compartilhadas | Prevenção de chamadas duplicadas (ex.: 2 mensagens simultâneas) |
| Atualização | **Lazy (sob demanda)**: expira → próxima consulta renova | Sem `setInterval` de fundo (não há por que gastar rede quando ninguém pergunta). **Alternativa registrada:** refresh periódico a cada 10 min — só se demonstrar necessidade |
| Stale-if-error | **Sim**: se o upstream falhar e houver cache expirado, servir como `{ stale: true }` com aviso | Disponibilidade > frescor num assistente local |
| Invalidação | TTL puro; sem manual (sem UI de admin nesta fase) | Escopo mínimo |
| Limites | Máx. **1 entrada × ~50 KB** (3 cidades × hourly 72 + daily 16) → ~150 KB pior caso | Negligível em 8 GB de RAM |
| Throttle próprio | Mín. **1 chamada upstream / 60 s** por processo (além do TTL) | Corta rajadas de erro/retry; Open-Meteo é gratuito mas não deve ser abusado |

## 6. Estratégia de integração com Gemini

1. **Etapa A (esta fase de implementação):** endpoint independente
   `GET /api/weather` + serviço + cache. **Zero toque no prompt e no adaptador.**
2. **Etapa B (requer autorização explícita):** detector de intenção
   (`weatherIntent.js`, funções puras testáveis) + injeção de bloco no
   `buildSystemPrompt` via caminho já existente (`chat.js`), no padrão
   `constraints.js`.
3. **Ajuste de prompt mínimo e explícito (R1):** o bloco ACCURACY afirma
   "Você não tem internet". Com dados injetados pelo backend, a formulação
   correta é: *"O backend pode fornecer dados meteorológicos atualizados do
   Open-Meteo quando o clima for o tema; use-os como fonte e indique a hora da
   atualização. Para tudo mais, mantém-se a regra de não ter internet."*
   → **Somente com autorização** (regra: não alterar prompt sem autorização).
4. **Regras de veracidade obrigatórias no bloco:** hora da última atualização
   (`fetchedAt`), fonte (Open-Meteo) e aviso de que é **modelo, não estação**.
   O Gemini não pode apresentar previsão como medição em tempo real.
5. **Nunca em toda mensagem:** o detector é barato (regex/normalização), mas o
   bloco só entra quando a pergunta é sobre clima — preservando custo e TTFT.
6. **Futuro (não planejado agora):** function calling (Opção B) caso o
   detector heurístico demonstre lacunas — ex.: perguntas sem palavras-chave
   óbvias.

## 7. Estratégia de testes

Padrão existente: `node:test` + `assert/strict`, **100% offline**, injeção de
dependências (`fetchImpl`, `deps`) — replicado do `openrouter.test.js`.

| Arquivo | Cenários previstos |
|---|---|
| `weather.test.js` | (1) fetchImpl fake → payload normalizado correto; (2) WMO completo mapeado + fallback de código desconhecido; (3) direção do vento → cardeal; (4) timeout → `WEATHER_TIMEOUT` (AbortController); (5) HTTP 400/5xx → `WEATHER_UPSTREAM`; (6) JSON inválido/campos ausentes → erro sem crash; (7) **cache HIT não chama fetch** (contador); (8) TTL expirado refetch; (9) single-flight: 2 chamadas simultâneas = 1 fetch; (10) stale-if-error; (11) resposta em lista (multi) vs objeto (single) |
| `weatherIntent.test.js` (etapa B) | positivos: "clima", "tempo", "vai chover", nomes das 3 cidades, "mais quente", "comparar previsão"; negativos: "hora", "estudo", "quente" fora de contexto climático; casos-limite |
| Rota | `GET /api/weather` 200 com serviço mockado; 404 preservado para outras rotas `/api/*`; 503 quando serviço falha sem cache |
| Regressão | **Suíte atual 51/51 deve continuar verde** — nenhum teste existente alterado |

Critério de qualidade: sem rede nos testes (mesma garantia da Fase 3.1).

## 8. Riscos técnicos identificados

| ID | Risco | Impacto | Mitigação |
|---|---|---|---|
| **R1** | **Conflito com o prompt**: ACCURACY diz "você não tem internet" — dados injetados podem gerar contradição ou o modelo descartar os dados | Respostas erradas/hecáticas sobre clima | Ajuste pontual autorizado do bloco (Seção 6.3); frase do bloco diz "dados fornecidos pelo backend" |
| **R2** | Detecção de intenção errada (falso positivo → injeta clima sem pedir; falso negativo → modelo não responde com dados) | Experiência/veracidade | Testes amplos (Seção 7); errar para o lado "não injetar"; Opção B como evolução |
| **R3** | Indisponibilidade/limite do Open-Meteo (fora do nosso controle) | Endpoint 503 | Timeout + stale-if-error + erro explícito (padrão do projeto: falha vira erro claro, nunca dado inventado) |
| **R4** | Resposta do upstream malformada (campo ausente, tipo errado) | Crash ou dado errado | Validação leve por campo (`Number.isFinite`), fallbacks explícitos, nunca `undefined` no payload |
| **R5** | Lista vs objeto no JSON multi-cidade (mudança de forma conforme nº de coords) | Parser quebrado | Tratar os dois formatos (validado na auditoria) + teste específico |
| **R6** | Coordenada do grid ≠ coordenada pedida (documentado) | Confusão de "onde está" | Payload com `coords` (pedidas) e `grid` (do modelo); documentado |
| **R7** | "Condições atuais" são de **modelo 15-min**, não estação | Apresentar como medição real | `disclaimer` obrigatório no payload + regra no bloco do Gemini |
| **R8** | Cache servindo dado velho sem o usuário perceber | Desatualização | Sempre expor `fetchedAt` + flag `stale` |
| **R9** | Registro de rota tocar `server.js` (arquivo central) | Regressão de rotas | Adição no mesmo padrão das 3 existentes + teste 404 preservado |
| **R10** | Memória do cache em processo único mal dimensionada | RAM | ~150 KB pior caso (Seção 5); TTL descarta |
| **R11** | Chamadas duplicadas em rajada (mensagens simultâneas) | Desperdício/upstream | Single-flight + throttle 60 s |
| **R12** | Prompt principal alterado sem autorização | Violação de regra da fase | Etapa B/R1 travadas por autorização explícita |

## 9. Estimativa de complexidade

| Bloco | Complexidade | Esforço aprox. | Linhas aprox. |
|---|---|---|---|
| Serviço `weather.js` (fetch, timeout, normalização, WMO, erros) | **Média** | 1,5–2 h | 250–350 |
| Cache (TTL + single-flight + stale-if-error) | **Média-baixa** | 45–60 min | 80–120 |
| Rota `GET /api/weather` + registro em `server.js` + config | **Baixa** | 30–45 min | 60–90 |
| Testes do serviço/rota (offline) | **Média** | 1,5 h | 250–350 |
| Detector de intenção + injeção no chat (etapa B — autorizada) | **Média** | 1–1,5 h | 100–150 |
| Ajuste pontual do prompt (R1 — autorizado) | **Baixa** | 15 min | ~10 |
| Documentação final `FASE4.1.md` | **Baixa** | 45 min | — |
| **Total Etapa A (sem Gemini)** | — | **~4–5 h** | ~700 |
| **Total Etapa A+B** | — | **~6–7 h** | ~900 |

Classificação geral: **MÉDIA** — nenhuma parte é experimental; todos os
padrões (fetch+timeout, erros tipados, injeção de bloco, testes offline) já
existem no projeto e serão replicados. **Nenhum risco de mudança de
arquitetura.**

## 10. Plano de implementação por etapas

> ⚠️ Cada etapa espera autorização para a sua faixa (regra da fase: nada é
> implementado sem autorização).

**Etapa A — Serviço + endpoint (não toca em prompt/adaptador)**
1. `config.js`: bloco `weather` com padrões (`enabled`, `ttlMs=600000`,
   `timeoutMs=5000`, `minIntervalMs=60000`) — sem exigir `.env` novo.
2. `services/weather.js`: cidades fixas (IDs/geocoding validados na Seção 0),
   `fetchWeather()` com `AbortController`, normalização, mapa WMO→pt-BR,
   cardeal do vento, `WeatherError` com códigos (`WEATHER_TIMEOUT`,
   `WEATHER_UPSTREAM`, `WEATHER_INVALID`).
3. Cache: TTL + single-flight + stale-if-error + throttle 60 s.
4. `routes/weather.js` + registro em `server.js` (`GET /api/weather`,
   `?cities=` opcional, default = as 3).
5. Testes: `weather.test.js` (cenários da Seção 7) — offline.
6. **Gate:** suíte completa verde (51 atuais + novos) → validação manual com
   1 chamada real ao endpoint.

**Etapa B — Integração com o Gemini (REQUER AUTORIZAÇÃO)**
7. `services/weatherIntent.js` (função pura) + testes.
8. `chat.js`: se intenção de clima → buscar dados (cache) → montar bloco
   determinístico → repassar ao `buildSystemPrompt`.
9. Ajuste pontual do bloco ACCURACY (R1) — **autorização explícita**.
10. Testes de intenção + regressão da suíte.

**Etapa C — Validação e documentação**
11. Bateria manual de perguntas reais (os 5 exemplos da fase) comparando
    resposta vs payload.
12. `docs/FASE4.1.md` com métricas reais (latência do endpoint, tamanho do
    cache, nº de chamadas upstream evitadas).
13. Verificação final: modelo único inalterado, NDJSON intacto, endpoints
    antigos funcionando, 51/51 + novos verdes, zero dependências novas.

---

## Resumo do diagnóstico (Etapa 1)

- **Arquitetura adequada e de baixo risco:** o projeto já tem todos os
  padrões necessários (fetch com timeout, erros tipados, injeção de bloco
  determinístico no prompt, testes offline com injeção de dependências).
- **API validada na prática:** geocoding das 3 cidades confirmado no Ceará,
  formato `current/hourly/daily` testado, consulta multi-cidade em 1 requisição
  confirmada, unidades °C/km/h/mm e `America/Fortaleza` funcionando.
- **Zero dependências novas** necessárias (fetch nativo).
- **Pontos que exigirão autorização:** injeção de contexto no chat, ajuste do
  bloco ACCURACY do prompt (R1) e qualquer chamada de teste real ao endpoint.
- **Risco principal:** não é técnico, é de regra — não alterar o prompt sem
  autorização (etapa B condicionada).

**Aguardando autorização para a Etapa A (serviço + endpoint + testes).**
