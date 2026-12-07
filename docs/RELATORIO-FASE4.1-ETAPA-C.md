# Relatório — Fase 4.1 · Etapa C

**Widget meteorológico no frontend (Maracanaú · Pacatuba · Fortaleza)**
**Data:** 06/11/2026 · **Status:** CONCLUÍDA — aguardando avaliação (Fase 4.2 não iniciada)

---

## 1. Auditoria inicial (antes de modificar qualquer arquivo)

### 1.1 Estrutura do frontend
- **Stack:** React 19 + Vite 8 (`client/`), sem test runner próprio — scripts disponíveis: `dev`, `build`, `lint` (oxlint), `preview`.
- **Organização:** `src/App.jsx` (raiz), `src/components/<Nome>/<Nome>.jsx` + `<Nome>.css` (um diretório por componente), `src/hooks/` (lógica reativa), `src/services/api.js` (camada HTTP), `src/styles/global.css` (tokens).
- **`main.jsx` usa `<StrictMode>`** — decisivo para o design do hook (montagem/desmontagem dupla em desenvolvimento).

### 1.2 Componente principal do dashboard
`App.jsx` compõe `CommandCenter` (slot layout: `banner`, `header`, `left`, `core`, `right`, `footer`):
- `SystemHeader` (52px) → `LeftSidebar` (292px, "Information Center") · `JarvisCore` (coluna central, visualização orbital) · `CopilotChat` (420px) → `SystemFooter` (28px).
- Responsivo: sidebar vira gaveta ≤1180px; coluna única ≤760px.

### 1.3 Sistema visual
Tokens em `global.css`: `--bg/--surface/--border`, acentos `--cyan`, `--blue`, `--purple`, `--magenta`, `--warn`, `--ok`, `--danger`; fontes Inter (UI) + JetBrains Mono (números/códigos); cards `.lc` com cantos destacados (ciano superior-esquerdo, roxo inferior-direito); micro-rótulos em caixa alta com `letter-spacing`; `prefers-reduced-motion` desativa animações globalmente; bordas `--radius: 8px`.

### 1.4 Requisições ao backend
`services/api.js` → `request(path, options)` usa `fetch("/api" + path)` com erros tipados `ApiError { code, message}` extraídos de `{ error: { code, message } }`. Vite proxy `/api → http://127.0.0.1:3001`. Padrão de polling existente: `useHealth` (interval + `visibilitychange` + cleanup).

### 1.5 Contrato real de `GET /api/weather` (lido de `routes/weather.js` + `services/weather.js`, confirmado por teste e por chamada HTTP real)
```jsonc
// 200
{
  "source": "open-meteo",
  "fetchedAt": "2026-11-06T21:31:35-03:00",   // última atualização (ISO com offset)
  "timezone": "America/Fortaleza",
  "disclaimer": "Dados de modelo meteorológico do Open-Meteo ...",
  "stale": false,
  "cities": [                                  // ordem canônica: maracanau, pacatuba, fortaleza
    {
      "id": "maracanau", "name": "Maracanaú", "coords": {...}, "grid": {...},
      "current": {
        "time": "2026-11-06T21:15",            // horário do MODELO (não é fetchedAt)
        "temperatureC": 24.3,                  // NUNCA null (garantido pelo serviço)
        "apparentC": 28.8, "humidityPct": 91,   // podem ser null
        "weatherCode": 0, "weatherLabel": "Céu limpo",
        "windKmh": 5, "windDirDeg": 109, "windDirLabel": "L",
        "uvIndex": 0, "precipProbabilityPct": 0
      },
      "hourly": [...], "daily": [...]
    }
  ]
}
// Erros: 400 WEATHER_UNKNOWN_CITY · 429 WEATHER_THROTTLE ·
//        503 WEATHER_DISABLED/TIMEOUT/UPSTREAM/INVALID · 500 WEATHER_ERROR
// corpo: { "error": { "code", "message" } }
```
Proteções do backend: cache TTL 10 min (`WEATHER_TTL_MS=600000`), throttle 60 s, single-flight, stale-if-error (`stale: true`).

### 1.6 Componente meteorológico existente
Única estrutura: **card placeholder "Clima" no `LeftSidebar`** (`status="sem integração"` / "Nenhum serviço de clima configurado."). Nenhum outro componente, hook ou chamada de clima no frontend; nenhuma URL externa em `client/src` (verificado por grep).

---

## 2. Arquivos criados

| Arquivo | Responsabilidade |
|---|---|
| `client/src/hooks/useWeather.js` | Consulta `GET /api/weather`, intervalo de 10 min, refresh manual, guard anti-concorrência, AbortController + sequência para ignorar respostas antigas, cleanup completo (seguro sob StrictMode); chamado **uma única vez em `App`** e compartilhado por prop para faixa + sidebar |
| `client/src/components/WeatherPanel/WeatherPanel.jsx` | Faixa do dashboard (3 cards + estados + ícones WMO em SVG); exporta `WeatherPanelView` (apresentação pura, recebendo o estado via props) e `WeatherGlyph` (reutilizado na sidebar) |
| `client/src/components/WeatherPanel/WeatherPanel.css` | Estilos na identidade visual existente (faixa `--bg-2`, cards `--surface` com cantos ciano/roxo, mono para números, responsivo) |
| `client/src/components/WeatherPanel/weatherModel.js` | Helpers puros: formatação pt-BR, `Indisponível` para nulos, `fmtClock` em America/Fortaleza, agrupamento WMO → ícone, view-model das 3 cards |
| `client/test/weatherModel.test.js` | 14 testes `node --test` (sem dependências novas) |
| `docs/RELATORIO-FASE4.1-ETAPA-C.md` | Este relatório |

**Arquivos temporários criados para validação e DEPOIS REMOVIDOS:** `.smoke-entry.jsx`, `.smoke-payload.json`, `.smoke-dist/`, `.smoke-offline.mjs`, `.smoke-503.mjs` (comandos na Seção 8).

---

## 3. Arquivos modificados (alterações localizadas)

| Arquivo | Alteração |
|---|---|
| `client/src/services/api.js` | +`getWeather({ signal })` — reusa `request()` existente, sem tocar nos demais endpoints |
| `client/src/App.jsx` | +`useWeather()` (fonte única de dados climáticos), slot `weather={<WeatherPanelView {...weather} />}` no `CommandCenter` e `weather={weather}` repassado ao `LeftSidebar` |
| `client/src/components/CommandCenter/CommandCenter.jsx` | +prop opcional `weather`, renderizada entre `banner` e o grid (1 linha + 1 JSX) |
| `client/src/components/LeftSidebar/LeftSidebar.jsx` | Card "Clima" placeholder ("sem integração") → **card vivo** (`WeatherMini`): 3 linhas cidade + ícone + temperatura, status no cabeçalho, horário da atualização, `⟳` manual, estados de loading/erro/stale/nulos |
| `client/src/components/LeftSidebar/LeftSidebar.css` | +bloco `.cw*` (linhas, ícones por condição, botão, badge stale, skeleton) na identidade existente |

**Não alterados:** backend meteorológico (`routes/weather.js`, `services/weather.js`, `weatherIntent.js`), detector de intenção, integração climática do chat (`routes/chat.js`, `prompts.js`), modelos/OpenRouter/Ollama, histórico, memória, banco, autenticação (inexistente), `.env`, todos os `package.json`, dependências. Nenhum commit criado.

---

## 4. Funcionamento do widget

**Posição:** faixa full-width sob o banner, acima do grid — área exclusiva, os três cards sempre visíveis lado a lado sem alterar sidebar, chat ou visualização central.

```
┌ faixa ─────────────────────────────────────────────────────────────────────┐
│ ⛅ CLIMA · CEARÁ  [i disclaimer]      Atualizado às 21:29   [⟳ Atualizar…] │
│ ┌ Maracanaú ┐ ┌ Pacatuba ┐ ┌ Fortaleza ┐                                   │
│ │ 24,3°C ⛅ │ │ 23,7°C 🌧│ │ 27°C  ⛅ │   ← temperatura = maior destaque  │
│ │ Céu limpo │ │ Chuva ... │ │ Céu limpo │                                   │
│ │ SENS/UMID/VENTO (mono)                                        │
│ └───────────┘ └───────────┘ └───────────┘                                   │
└─────────────────────────────────────────────────────────────────────────────┘
```

- **Card:** nome da cidade → temperatura (29px mono, ciano com glow, `°C`) + descrição da condição → linha de métricas (Sensação · Umidade · Vento) com rótulos micro em caixa alta.
- **Ícones:** SVG lineares próprios agrupados por código WMO (clear, partly, cloudy, fog, drizzle, rain, snow, storm, unknown) com cor coerente (sol âmbar, chuva azul, tempestade roxa). Nenhuma biblioteca externa.
- **Cabeçalho:** identificação "CLIMA · CEARÁ", badge `DADOS DESATUALIZADOS` (quando `stale`), `i` com tooltip do `disclaimer` do backend, "Atualizado às HH:MM" (de `fetchedAt`, formatado em `America/Fortaleza`) e botão `⟳` de atualização manual.
- **Estados:**
  1. **Carregamento inicial** → 3 skeleton cards com shimmer (respeita `prefers-reduced-motion`).
  2. **Sucesso** → 3 cards com dados do payload.
  3. **Erro sem dados** → "Não foi possível atualizar o clima." + mensagem do backend + "Tentar novamente" (dashboard e chat intactos).
  4. **Erro com dados prévios** → cards preservados + linha discreta "Falha ao atualizar: … — exibindo os últimos dados disponíveis."
  5. **`stale: true`** → dados visíveis + badge discreto âmbar.
  6. **Refresh manual** → botão desabilitado, ícone girando + "Atualizando…".
- **Nulos:** qualquer campo ausente/null → "Indisponível" (sem `°C` junto quando a temperatura é nula). Nada é inventado — todos os valores vêm do payload.
- **Acessibilidade:** `role="status"/aria-live` com resumo do estado, `aria-label` no título/disclaimer/botões, região `sr-only` descrita.

### 4.1 Card "Clima" no Information Center (abaixo de Agenda)

O placeholder do `LeftSidebar` foi substituído por uma versão compacta **compartilhando o mesmo estado** do widget principal:

```
│ Clima                     [atualizado] │
│ ⛅ Maracanaú                 24,1°C     │
│ 🌤 Pacatuba                  23,5°C     │
│ ⛅ Fortaleza                 26,9°C     │
│ Atualizado às 21:35           [⟳]      │
```

- 3 linhas (ícone da condição + cidade + temperatura em mono ciano), ordem canônica garantida.
- Badge de status no cabeçalho do card: `carregando` → `atualizando…` → `atualizado` / `desatualizado` / `erro`.
- Rodapé: "Atualizado às HH:MM" (`fetchedAt` em `America/Fortaleza`) + botão `⟳` que dispara a **mesma** atualização do widget principal (as duas views se atualizam juntas).
- Estados idênticos em espírito: skeleton de 3 linhas; erro sem dados → mensagem + "Tentar novamente"; erro com dados → aviso discreto preservando as linhas; `stale` → chip "DADOS DESATUALIZADOS"; nulos → "Indisponível".
- **Uma única fonte de dados:** `useWeather()` é chamado uma única vez em `App` e repassado por prop (`weather={weather}`) à faixa e à sidebar — uma única requisição/intervalo, estados sempre sincronizados, sem polling duplicado.

---

## 5. Como os dados são obtidos

```
App ─→ useWeather()  [fonte ÚNICA: estado compartilhado por props]
        ├─→ <WeatherPanelView> (faixa do dashboard)
        ├─→ <LeftSidebar> → <WeatherMini> (Information Center)
        └─→ getWeather({ signal }) em services/api.js
              → fetch("/api/weather")  [proxy Vite → backend :3001]
              → handleWeather → getWeather() do serviço (cache/single-flight/throttle)
              → Open-Meteo
```
- **Zero chamadas diretas ao Open-Meteo no frontend** (grep confirma ausência de URLs `http(s)` em `client/src`).
- Todo o cache e as proteções do backend são respeitados automaticamente (o frontend só conversa com `/api/weather`).
- Ordem e nomes das cidades garantidos pelo frontend (`WEATHER_CITIES`, ordem canônica), com fallback de nome próprio — mas **apenas valores meteorológicos do payload**.

## 6. Estratégia de atualização

| Mecanismo | Comportamento |
|---|---|
| Montagem | 1ª consulta (adiada em 1 tick para evitar `setState` síncrono no effect — regra `oxlint react/set-state-in-effect`) |
| Automática | `setInterval(load, 10 min)` — **alinhado ao TTL do cache** (`WEATHER_TTL_MS=600000`); janela típica = HIT de cache, sem chamada upstream em rajada |
| Manual | Botão `⟳` → mesma função `load`; clique durante voo é ignorado (botão desabilitado); dentro do TTL responde do cache instantaneamente |
| Aba em segundo plano | `visibilitychange` → só consulta se a última tentativa já tem 10 min (evita requisições desnecessárias) |
| Anti-concorrência | `inFlightRef` bloqueia requisições simultâneas (intervalo, visibilidade e manual compartilham o mesmo guard) |
| Respostas antigas | `AbortController` na desmontagem + número de sequência (`seqRef`) descarta qualquer resposta que não seja a mais recente |
| Desmontagem | Limpa `setTimeout`, `setInterval`, `visibilitychange` e aborta a requisição em voo (testado sob StrictMode, onde o boot é cancelado e só 1 fetch acontece) |

## 7. Tratamento de erros e dados desatualizados

- Erros do backend chegam como `ApiError { code, message }` → exibidos textualmente no estado de erro (mensagem pt-BR do backend, ex.: `WEATHER_TIMEOUT`), **sem inventar dado**.
- Simulações executadas: backend parado → `BACKEND_UNREACHABLE`; stub 503 → `WEATHER_UPSTREAM` com a mensagem original preservada.
- **`stale: true`:** cards mantidos + badge "DADOS DESATUALIZADOS" com tooltip explicando cache servido.
- **Horários:** "Atualizado às HH:MM" usa **`fetchedAt`** (última atualização), formatado em `America/Fortaleza`, com tooltip explicitando que não é a hora da observação; `current.time` (horário do modelo) **não** é exibido para não confundir.
- **Disclaimer de modelo:** texto integral do backend no tooltip do `i`.

---

## 8. Testes executados e resultados

| # | Comando / verificação | Resultado |
|---|---|---|
| 1 | `server: npm test` (bateria completa) | **125/125 aprovados, 0 falhas** |
| 2 | `client: node --test "test/**/*.test.js"` (novos, `weatherModel.test.js`) | **14/14 aprovados, 0 falhas** |
| 3 | `client: npm run lint` (oxlint) | **0 erros, 0 avisos** |
| 4 | `client: npm run build` (vite build) | **✓ built** (sintaxe/imports válidos) |
| 5 | Smoke SSR temporário (removido depois): faixa + sidebar + App completo em **17 cenários** via `react-dom/server` + `vite build --ssr` | **17/17 aprovados** — faixa: skeleton, sucesso com **payload real do backend** (temperaturas formatadas, ordem canônica, `Atualizado às HH:MM`, tooltip do disclaimer), stale, erro com/sem dados, nulos → "Indisponível" (sem `null/undefined/NaN`), temperatura nula sem `°C`, refresh com spinner, 9 ícones. **Sidebar:** sucesso (3 cidades + `°C` + badge `atualizado`), skeleton + `carregando`, erro + retry, stale + chip, refresh com `Atualizando…`, nulos, erro com dados prévios, ordem canônica, **sem o antigo texto "Nenhum serviço de clima configurado"**. **App completo:** faixa e sidebar em loading sincronizados ("carregando") |
| 6 | Endpoint real por HTTP (servidor subiu, consultou, desceu): `GET /api/weather` | **200** — `stale=false`, `tz=America/Fortaleza`, `cities=maracanau,pacatuba,fortaleza`, temperaturas presentes, `fetchedAt` correto |
| 7 | `GET /api/weather?cities=Sao Paulo` | **400** (código de cidade inválida, contrato preservado) |
| 8 | Indisponibilidade no cliente (backend parado, conexão recusada) | `ApiError code=BACKEND_UNREACHABLE` + mensagem amigável ✓ |
| 9 | Erro 503 do backend no cliente (stub `WEATHER_UPSTREAM`) | code/mensagem **preservados** para exibição no widget ✓ |
| 10 | Instruções de validação manual (Seção 10) | preparadas — execução no navegador depende do avaliador |

Nenhuma chamada real ao **Gemini** foi feita (restrição atendida). A única chamada externa feita foi ao **Open-Meteo via backend** (permitida para validar o contrato), e os testes do backend usam fixtures com fetch falso.

## 9. Confirmações obrigatórias

- ✅ **Backend meteorológico não alterado:** nenhum arquivo em `server/` foi tocado nesta etapa (`routes/weather.js`, `services/weather.js`, `weatherIntent.js`, `config.js` intactos — os `M` no `git status` são pré-existentes das Etapas A/B, sem novo diff). Os 31 testes da Etapa A + 29 da Etapa B continuam verdes dentro dos 125.
- ✅ **Chat, histórico, memória e modelos intactos:** `routes/chat.js`, `prompts.js`, `router.js`, adaptador OpenRouter, Ollama, histórico de conversas, memória e banco não receberam nenhuma alteração (125/125 testes, incluindo os de chat da Etapa B, aprovados).
- ✅ **`.env`, `package.json` e dependências não alterados:** nenhum pacote instalado; nenhuma script adicionada (os testes do cliente rodam com `node --test` direto).
- ✅ **Nenhum novo endpoint criado** — apenas consumo de `GET /api/weather` existente.
- ✅ **Nenhum commit realizado.**

---

## 10. Como executar e validar manualmente

```bash
npm run dev:server     # terminal 1 (backend :3001)
npm run dev:client     # terminal 2 (vite :5173)
```
1. Abra `http://127.0.0.1:5173` → a faixa "CLIMA · CEARÁ" aparece sob o header com os 3 cards (Maracanaú, Pacatuba, Fortaleza) **e** o card "Clima" do Information Center (abaixo de Agenda) mostra as mesmas três cidades em forma compacta.
2. Compare temperaturas: `curl http://127.0.0.1:3001/api/weather` (ou aba Network do navegador) — valores idênticos aos exibidos nos dois locais.
3. **Automática:** em `Network`, **uma** requisição `/api/weather` a cada 10 min (fonte única de estado; geralmente HIT de cache no backend).
4. **Manual:** clique no `⟳` da faixa **ou** do card da sidebar → girando + "Atualizando…" nos dois lugares, botões desabilitados durante a operação (estado compartilhado).
5. **Indisponibilidade:** pare o backend e clique em `⟳` → linha de falha mantendo os dados (ou painel de erro + "Tentar novamente" se recarregar a página) → dashboard e chat seguem normais.
6. **Nulos:** cubra um campo no payload (ou veja o teste 6 da Seção 8) → "Indisponível".
7. **Stale:** com o backend sem rede após expirar o TTL → badge "DADOS DESATUALIZADOS" mantendo os cards.
8. **Responsivo:** reduza a janela para <760px → cards em scroll horizontal com snap; gaveta da sidebar continua funcionando.
9. **Chat:** envie mensagem normal (sem palavra climática) → responde sem nenhum impacto; teste backend de chat cobre a injeção meteorológica.

## 11. Limitações encontradas

1. **Sem browser automatizado no ambiente** — render final, relógio de 10 min, cleanup de listeners e interações de clique foram validados por SSR (17 cenários), testes unitários (14) e revisão de código; a confirmação visual interativa depende da Seção 10.
2. **`WEATHER_THROTTLE` (429):** dois cliques manuais com cache expirado em menos de 60 s mostram a mensagem do backend — comportamento de proteção, não bug; nenhum dado é inventado.
3. **Card "Clima" da sidebar** agora exibe dados ao vivo do mesmo estado do widget principal (feedback avaliado na correção desta Etapa): uma única consulta/intervalo alimenta os dois. Se no futuro houver mais consumidores do clima, o próximo passo natural seria um pequeno store compartilhado com `useSyncExternalStore` — hoje não é necessário (fonte única em `App`).
4. **Tooltips** usam `title` nativo (sem biblioteca de UI, conforme restrição).
5. **Mobile:** a faixa rolável horizontalmente não tem controle de teclado dedicado (limitação menor de acessibilidade; os dados são texto e o conteúdo das 3 cards está no DOM).
6. **Dados são de modelo meteorológico** (disclaimer do backend preservado em tooltip; `fetchedAt` ≠ horário da estação).
7. **Tempo de resposta do widget:** primeira carga depende do backend (+ até 5 s de timeout upstream); erro é degradado, sem spinner eterno.

## 12. O que NÃO foi implementado (escopo respeitado)

- Fase 4.2 e quaisquer funcionalidades adicionais.
- Nenhuma alteração em backend, prompts, detector de intenção, chat, histórico, memória, modelos, `.env` ou dependências.
- Nenhum redraw do dashboard, nenhuma nova identidade visual, nenhum Three.js/canvas/biblioteca de animação (os SVGs de ícone são inline e leves).
- Nenhum commit.

---

**Fim do relatório — Etapa C concluída. Aguardando avaliação e autorização. Fase 4.2 não foi iniciada.**
