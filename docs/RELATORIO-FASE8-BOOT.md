# RELATÓRIO — FASE 8 · PROTOCOLO DE INICIALIZAÇÃO DO J.A.R.V.I.S.

> **Status:** FASES A–E concluídas e validadas.
> **Escopo:** evolução do projeto existente (`jarvis/`), sem reescrita.
> **Data da validação:** 2026-11-14

---

## 1. O que foi entregue

Uma sequência de inicialização cinematográfica e funcional em **5 etapas faladas**,
precedida por uma primeira tela mínima onde o usuário autoriza o início.

### Fluxo

```
┌─────────────────────────┐   INICIAR JARVIS   ┌──────────────────────────┐
│  BOOT (1ª tela)         │ ─────────────────▶ │  BRIEFING (overlay)      │
│  · núcleo centralizado  │                    │  ETAPA 1 · saudação      │
│  · botão INICIAR JARVIS │   ☑ Pular animação │  ETAPA 2 · clima         │
│  · checkbox "Pular…"    │ ─────────────────▶ │  ETAPA 3 · agenda        │
└─────────────────────────┘   (direto, sem     │  ETAPA 4 · notícia       │
                              música nem fala) │  ETAPA 5 · encerramento  │
                                               └────────────┬─────────────┘
                                                            │ fade da música
                                               ┌────────────▼─────────────┐
                                               │  FADING → READY          │
                                               │  interface completa      │
                                               └──────────────────────────┘
```

### Máquina de fases (`App.jsx`)

`phase: "boot" | "briefing" | "fading" | "ready"` — com early returns **depois
de todos os hooks**, preservando a ordem de hooks do React.

### As 5 etapas (textos falados)

| Etapa | Conteúdo | Fonte do dado |
|---|---|---|
| 1 · saudação | `GREETING_TEXT` **literal da spec** + início da música | constante |
| 2 · clima | Maracanaú-CE, Fortaleza-CE, Pacatuba-CE: temperatura, condição, prob. de chuva, alertas, aviso de cache desatualizado | `GET /api/weather` (já carregado) |
| 3 · agenda | resumo inteligente do mês: eventos de hoje, próximos, conflitos, resto do mês | `GET /api/agenda/status` + `useAgenda` (já carregado) |
| 4 · notícia | principal notícia de tecnologia **publicada hoje**: título, resumo objetivo, por que importa | `GET /api/news` (já carregado) |
| 5 · encerramento | `CLOSING_TEXT` **literal da spec** → fade-out da música → transição | constante |

---

## 2. Arquivos criados

### Backend

| Arquivo | Responsabilidade |
|---|---|
| `server/src/routes/briefing.js` | `GET/HEAD /api/briefing/music` — serve o áudio local. Exporta `parseRange`. |
| `server/test/briefing.test.js` | **14 testes** da rota + do parser de Range. |

### Frontend — módulos

| Arquivo | Responsabilidade |
|---|---|
| `client/src/services/briefing/briefingModel.js` | Modelo **puro** dos 5 textos: `buildWeatherScript`, `buildAgendaScript`, `selectTechNews`, `buildNewsScript`, `buildScripts`, `cityRainRisk`, `rainAlertCities`, `fortalezaDay`, `truncate`. |
| `client/src/services/briefing/audio.js` | `createMusicController` (fade/duck/fade-out) e `createSpeaker` (TTS sequencial), `fallbackDurationMs`. |
| `client/src/hooks/useBootSequence.js` | Orquestrador: máquina de fases, esperas, cancelamento seguro, anti-clique-duplo. |

### Frontend — UI

| Arquivo | Responsabilidade |
|---|---|
| `client/src/components/BootScreen/BootScreen.{jsx,css}` | 1ª tela: só núcleo + botão + checkbox. |
| `client/src/components/BootOverlay/BootOverlay.{jsx,css}` | Overlay do briefing: legenda `aria-live`, 5 pontos, indicador de música, botão PULAR, Escape. |

### Testes e validação

| Arquivo | Responsabilidade |
|---|---|
| `client/test/briefingModel.test.js` | **32 testes** dos textos e da seleção de notícia. |
| `client/test/briefingAudio.test.js` | **20 testes** dos controladores de áudio. |
| `client/scripts/render-smoke.mjs` | 26 checks de markup de BootScreen/BootOverlay (fora da suíte npm). |
| `client/scripts/app-smoke.mjs` | 10 checks de integração do `App` na fase "boot" (fora da suíte npm). |

## 3. Arquivos modificados

| Arquivo | Mudança |
|---|---|
| `server/src/config.js` | `BRIEFING_MUSIC_FILE` (default `""`) + `briefing.musicFile` em `readEnv`. |
| `server/src/server.js` | Registro da rota `GET/HEAD /api/briefing/music`. |
| `.env.example` | Documentação de `BRIEFING_MUSIC_FILE`. |
| `client/src/App.jsx` | Hook `useBootSequence`, early returns para as 3 fases, invólucro `.app-main`. |
| `client/src/App.css` | `.app-main` com entrada por `opacity` + `translateY`; respeito a `prefers-reduced-motion`. |
| `client/src/hooks/useCoreState.js` | Estados `STANDBY`, `BRIEFING`, `SPEAKING` (nunca devolvidos por `deriveCoreState`). |
| `client/src/components/JarvisCore/JarvisCore.jsx` | Prop `variant="boot"` + `data-variant` + fallback `meta ?? CORE_STATES.IDLE`. |
| `client/src/components/JarvisCore/JarvisCore.css` | Ocultação do chrome no variante boot; `--dur` para os 3 novos estados. |
| `client/src/components/JarvisCore/OrbitalVisualization.jsx` | Entradas `MODE` + `TALKING_STATES` (pulso de fala). |

---

## 4. Integrações reaproveitadas (zero duplicação)

| Recurso | Como foi reaproveitado |
|---|---|
| **TTS (ElevenLabs)** | `createSpeaker` chama `fetchTtsAudio` → `POST /api/tts` → **mesma voz do chat**. Não há segundo sistema de voz nem novo endpoint. |
| **Clima** | `useWeather` já roda na montagem do `App`; o briefing só **espera e lê**. Nenhuma requisição nova. |
| **Agenda** | `useAgenda` + `GET /api/agenda/status` → `stats.conflicts` é lido direto (conflitos detectados pelo backend, sem recálculo no cliente). |
| **Notícias** | `useNews` já roda na montagem; `selectTechNews` apenas **filtra e ordena** o payload existente. |
| **Formatadores** | `fmtNumber` (weatherModel), `eventTimeLabel`, `dayTitle`, `sortChronological`, `todayIso` (agendaModel). |
| **Identidade visual** | `JarvisCore` com `variant="boot"` — mesmo orbe, mesmo CSS, sem novo componente visual. |
| **Padrão de projeto** | Funções puras testáveis com `node --test`; `useRef` + `useEffect` para valores assíncronos (mesmo padrão de `useChat`). |

---

## 5. Resultado dos testes (FASE D)

### Cliente — `npx oxlint src test scripts`

```
(exit 0)  nenhum problema
```

### Cliente — `node --test "test/**/*.test.js"`

```
# tests 160
# pass 160
# fail 0
```

> Base anterior: 108. Novos: **52** (`briefingModel` 32 + `briefingAudio` 20).

### Cliente — `npm run build`

```
✓ built in 531ms
```

> Aviso de chunk >500 kB é **pré-existente** (não introduzido por esta fase).

### Servidor — `npm test`

```
# tests 451
# pass 450
# fail 1
```

> Base anterior: 436/437. Novos: **14**. A única falha é a **pré-existente**
> `test/quality.test.js:77` — ver §8.

### Smoke de renderização e integração

```
node scripts/render-smoke.mjs   → 26/26 checks passaram
node scripts/app-smoke.mjs      → 10/10 checks passaram
```

### Validação HTTP em runtime (servidor real, porta 3098/3099)

| Requisição | Resultado |
|---|---|
| `GET /api/briefing/music` sem config | `404 MUSIC_NOT_CONFIGURED` |
| `GET /api/briefing/music` arquivo inexistente | `404 MUSIC_NOT_FOUND` (sem vazar caminho) |
| `GET` com arquivo configurado | `200`, `audio/mpeg`, `Content-Length` correto |
| `HEAD` | `200`, cabeçalhos corretos, **corpo vazio** |
| `GET Range: bytes=0-99` | `206`, `bytes 0-99/4096`, corpo de 100 bytes |
| `GET Range: bytes=-100` | `206`, `bytes 3996-4095/4096` (sufixo) |
| `GET Range: bytes=99999-…` | `416`, `bytes */4096`, corpo vazio |
| `GET Range: bytes=abc` | `416`, `bytes */4096` |
| `POST` | `405 METHOD_NOT_ALLOWED` |

### Cobertura dos 13 cenários obrigatórios

| # | Cenário | Como foi validado |
|---|---|---|
| 1 | Inicialização normal | `app-smoke.mjs` (fase boot) + `render-smoke.mjs` (overlay) + testes de `buildScripts` |
| 2 | Checkbox marcado | `useBootSequence.start(true)` → `halt()` + `phase:"ready"` direto; sem música/fala |
| 3 | Música indisponível | **rota 404** em runtime + testes `createMusicController` (`start()` → `false`, protocolo segue) |
| 4 | TTS indisponível | testes `createSpeaker`: fetch que falha, URL vazia, `NotAllowedError` → `ok:false` + `fallbackDurationMs` mantém a legenda |
| 5 | API de clima fora | `buildWeatherScript(null)` → frase honesta; `awaitData` aceita `phase === "error"` e segue |
| 6 | Agenda vazia | `buildAgendaScript` vazio → "Sua agenda está tranquila no momento" |
| 7 | Agenda indisponível | `phase === "error"` → `awaitData` resolve e a etapa usa `events`/`upcoming` vazios |
| 8 | Sem notícia atual | `selectTechNews` descarta dias anteriores → `buildNewsScript(null)` → frase honesta |
| 9 | Erro de notícia | `buildNewsScript(null, {error})` → "Não consegui acessar as notícias agora" |
| 10 | Interrupção do usuário | botão PULAR / **Escape** → `skipNow()` → `halt()` aborta TTS, cancela timers, fade da música |
| 11 | Cliques repetidos em INICIAR | `startedRef` síncrono: segundo clique é ignorado **antes** de qualquer efeito |
| 12 | Encerramento correto de música/fala | `fadeOutAndStop` + `speaker.cancel()` (agora **resolve a promise**) + `halt()` na desmontagem — testado |
| 13 | Abertura correta da UI | early return `"ready"` → `.app-main` com animação de entrada; `app-smoke.mjs` confirma que nada da UI vaza nas fases anteriores |

---

## 6. Configuração da música (obrigatória para ouvir a faixa)

A música é **opcional por design**: sem configuração o protocolo roda
**normalmente, sem música, sem erro e sem tentativa de download**.

1. Coloque um arquivo de áudio **fornecido por você** em uma pasta local
   (ex.: `C:\Users\voce\Music\back-in-black.mp3`).
2. No `server/.env`, adicione:

   ```env
   BRIEFING_MUSIC_FILE=C:\Users\voce\Music\back-in-black.mp3
   ```

3. Reinicie o backend.

Formatos aceitos (MIME detectado por extensão): `.mp3` `.ogg` `.oga` `.opus`
`.wav` `.m4a` `.mp4` `.aac` `.flac` `.webm`. Extensão desconhecida →
`application/octet-stream` (o áudio toca do mesmo modo).

**Regras de segurança:** o caminho vem **exclusivamente** do `.env` do servidor;
o cliente nunca envia caminho, diretório nem nome — não há como fazer
path-traversal. Nenhum download automático, nenhum serviço de terceiros, nenhuma
chave de API nova.

---

## 7. Limitações e decisões conscientes

- **Música ausente não é sinalizada na tela.** O indicador "BACK IN BLACK —
  AC/DC" só aparece quando `start()` resolve `true`. Sem arquivo, o briefing
  segue em silêncio sem aviso — decisão da spec (degradação silenciosa).
- **O indicador mostra o nome fixo da faixa**, não o arquivo configurado: o
  cliente não conhece o caminho (por segurança) e a rota não expõe metadados.
- **Textos são determinísticos** (templates puros, escolha do usuário): zero
  latência, testáveis com `node --test`, e **impossível inventar dado**.
  Contra-partida: a fala não se adapta ao contexto livremente.
- **`selectTechNews` exige `publishedAt` no mesmo dia** em `America/Fortaleza`.
  Notícia da véspera é descartada em vez de ser apresentada como atual.
- **Não há teste automatizado de DOM real** (playwright/jsdom não estão no
  projeto — não foi adicionada dependência nova). Os cenários de UI foram
  cobertos por renderização SSR com checks de markup (`scripts/*.mjs`).
- **Interação real com navegador não foi exercitada** neste ambiente (não há
  display). Áudio, autoplay e Escape dependem de verificação manual — ver §8.
- `fadeOutAndStop` usa `setTimeout` simples (não registrado em `timersRef`);
  na desmontagem o `music.stop()` imediato cobre o caso.

---

## 8. Itens pendentes

1. **Falha PRÉ-EXISTENTE em `server/test/quality.test.js:77`** — *não é desta fase*.
   O teste espera `/J\.A\.R\.V\.I\.S\./` no prompt, mas `server/src/prompts.js`
   diz "Você é o JARVIS". **Não alterei o prompt** (identidade do sistema é
   decisão de produto, e a falha já existia no baseline 436/437). Correção
   sugerida: ajustar o regex do teste para aceitar as duas grafias.

2. **Verificação manual em navegador** (13 cenários em execução real):
   - som da música e ducking durante a fala;
   - autoplay liberado pelo clique (política do navegador);
   - Escape/PULAR em pleno andamento;
   - `prefers-reduced-motion` aplicado;
   - desempenho na máquina-alvo (i5-1235U, 8 GB, Intel UHD, Win10).

3. **Instância do backend em `127.0.0.1:3001` estava desatualizada** durante a
   validação (não tinha a rota nova). As validações HTTP foram feitas em
   instâncias limpas (portas 3098/3099). Para usar a rota, **reinicie o
   servidor em 3001**.

---

## 9. Comandos de verificação

```bash
# Cliente
cd client
npx oxlint src test scripts
node --test "test/**/*.test.js"
npm run build
node scripts/render-smoke.mjs
node scripts/app-smoke.mjs

# Servidor
cd server
npm test
npm start          # depois: GET /api/briefing/music
```

---

# HOTFIX — FASE 8: MÚSICA E NOTÍCIAS DO BRIEFING

Validação em execução real encontrou dois problemas: (1) a música *Back in
Black* não toca mesmo com `BRIEFING_MUSIC_FILE` configurado; (2) o briefing
não apresenta notícia de tecnologia. Auditoria direcionada feita **antes** de
qualquer alteração; correções mínimas, sem reescrever a Fase 8, sem mudar
arquitetura, sem tocar no TTS e sem dados simulados.

## H1. Causa raiz — música não toca

**A causa é configuração/ambiente, não código.** O `.env` aponta para
`C:/Users/fonse/Music/back-in-black.mp3`, mas **o arquivo não existe** — a
pasta `C:\Users\fonse\Music\` contém apenas `desktop.ini`, e busca em todo o
perfil não encontrou nenhum `.mp3/.wav/.ogg` em local algum.

Evidências coletadas (auditoria, sem nenhuma alteração):

| Verificação | Resultado |
|---|---|
| `loadEnv.js` carrega `server/.env` | Sim (prioridade `server/.env` > raiz) |
| `readEnv()` lê `BRIEFING_MUSIC_FILE` | Sim — `config.briefing.musicFile` = o caminho configurado |
| Rota registrada na porta 3001 | Sim — responde JSON (não 404 de rota inexistente) |
| `GET/HEAD /api/briefing/music` (3001) | **404 `MUSIC_NOT_FOUND`** (≠ `MUSIC_NOT_CONFIGURED` → prova que o `.env` FOI lido) |
| URL do frontend | `/api/briefing/music` via proxy Vite `/api` → 3001 (dev e produção) |
| Arquivo no disco | **Inexistente** em todo o perfil do usuário |

Ou seja: toda a cadeia (env → config → rota → URL → cliente) funciona; o
servidor não encontra o arquivo porque ele nunca foi colocado na máquina.
Como o protocolo degrada silenciosamente por design (spec), o usuário via
"não toca" sem nenhum diagnóstico — por isso foram adicionados logs.

## H2. Causa raiz — notícias ausentes

**Bug de acesso ao payload no orquestrador.** `useBootSequence` lia
`newsData.items`, mas o hook `useNews` devolve `{ data, phase, error }` — os
itens estão em **`data.items`**. Resultado: `selectTechNews(undefined, hoje)`
→ `null` → a ETAPA 4 sempre falava *"Não encontrei nenhuma notícia de
tecnologia publicada hoje"* mesmo com 20 notícias válidas.

Falsos suspeitos descartados com o payload **real** de `GET /api/news`:

- Campo de data: **`publishedAt` existe em 20/20 itens** (não há
  `published_at`/`pubDate`/etc. — o payload só tem `publishedAt`).
- Timezone: todos os 20 itens caem em `2026-11-14` em `America/Fortaleza`
  (verificado com `fortalezaDay`) — sem problema de conversão UTC.
- Notícias sem data: nenhuma no payload real (mas agora são descartadas com
  segurança, nunca inventadas).

## H3. Arquivos modificados

**Frontend (correção + diagnóstico):**

- `client/src/hooks/useBootSequence.js` — ETAPA 4 usa `newsItemsFrom()` +
  `selectBriefingNews()` (com `isToday`); diagnósticos `bootLog` /
  `logNewsDiagnostics` (ativos só com `localStorage["jarvis:bootDebug"]="1"`
  ou `?bootDebug=1`); `onDiagnostic` ligado ao controlador de música.
- `client/src/services/briefing/briefingModel.js` — novas funções puras
  `newsItemsFrom` (lê as duas formas de payload), `selectBriefingNews`
  (prefere hoje; senão a mais recente **com data declarada**),
  `publishedLabel`; `buildNewsScript(..., {isToday})` declara a data real
  quando a notícia não é de hoje (nunca passa notícia antiga como de hoje).
- `client/src/services/briefing/audio.js` — `onDiagnostic` opcional em
  `createMusicController` (contrato booleano de `start()` **inalterado**);
  motivos de falha (autoplay/abort/formato) e código `MEDIA_ERR_*`.

**Backend (só diagnóstico):**

- `server/src/routes/briefing.js` — `resolveMusicFile` loga configuração
  ausente / arquivo inexistente (**apenas o basename**, sem caminho completo);
  `logOutcome` registra o **primeiro** resultado por processo e **todo** erro
  (evita spam dos Range). Nenhuma mudança de comportamento HTTP.

**Testes de regressão (novos; nenhum teste antigo alterado):**

- `client/test/briefingModel.test.js` — 44 testes (12 novos): leitura da
  forma real do hook, fallback honesto com `isToday:false` + data declarada,
  itens sem data descartados, entradas inválidas, compat com payload cru.
- `client/scripts/verify-music.mjs` — validação HTTP + navegador real.
- `client/scripts/verify-briefing-e2e.mjs` — E2E do briefing em Chrome real
  via CDP.
- `client/scripts/gen-tone.mjs` — gera WAV real de teste (sem dependência).

## H4. Testes executados e resultados

### Testes automatizados (suíte)

| Suíte | Resultado |
|---|---|
| Cliente `node --test "test/**/*.test.js"` | **176/176** (160 originais preservados + 16 novos) |
| Cliente `npx oxlint src test scripts` | **limpo** (exit 0) |
| Cliente `npm run build` | **OK** (`built in 636ms`) |
| Servidor `npm test` | **450/451** — única falha é a pré-existente `quality.test.js:77` (prompt "JARVIS" vs regex `J.A.R.V.I.S.`), **não alterada** |

### Testes em navegador REAL (não são parte da suíte)

**1. Reprodução da música — `node scripts/verify-music.mjs 3097`: 21/21 ✅**

- HTTP: GET 200, HEAD 200, `Content-Type: audio/wav`, `Content-Length`
  confere com o corpo, `Accept-Ranges: bytes`, Range → 206 com
  `Content-Range` coerente, Range inválido → 416, corpo RIFF/WAVE válido.
- **Chrome real**: metadados decodificados (`dur=3s`), `play()` resolveu,
  **`currentTime` avançou (0,229s)**, sem erro de mídia, volume ajustável
  (ducking possível). *(Obs.: no Chrome headless o relógio do áudio só começa
  a mover após ~1,6s e `--mute-audio` piora — o teste faz polling.)*

**2. Briefing completo — `node scripts/verify-briefing-e2e.mjs 3097`: 21/21 ✅**

Executado contra instância de teste (porta 3097) com um WAV real apontado
por `BRIEFING_MUSIC_FILE`, em Chrome headless com CDP (o elemento de música
de `createMusicController` fica **fora do DOM**; o teste intercepta
`window.Audio` antes do app carregar):

- 1ª tela: só núcleo + `INICIAR JARVIS` + checkbox "Pular animação" (sem
  chat/sidebar/cabeçalho).
- Clique → **música requisitou** `/api/briefing/music` (capturado via CDP:
  resposta **206 `audio/wav`**), indicador "BACK IN BLACK — AC/DC" exibido.
- **Música tocou de verdade**: `currentTime` atingiu **pico de 2,88s**,
  `loop=true`, sem erro de mídia.
- **Ducking observado**: volume caiu para **0,1** durante as falas.
- **Fade-out**: ao final da ETAPA 5, estado `t=0s paused=true` (como
  projetado).
- 5 etapas percorridas; **ETAPA 4 anunciou notícia real**: *"Senhor, uma
  notícia merece sua atenção hoje no setor de tecnologia: Tesla is inviting
  some people to buy a Cybercab…"* — **não** caiu no "Não encontrei nenhuma
  notícia".
- Saudação e encerramento **literais da spec**; interface principal aberta;
  overlay removido.

**3. Rota de música na porta 3001 (após reiniciar o backend com o código
novo):**

- `GET`/`HEAD` → **404 `MUSIC_NOT_FOUND`** (esperado: arquivo não existe).
- Log diagnóstico no servidor: `[briefing][musica] arquivo inexistente (nome:
  back-in-black.mp3) — briefing segue sem música.` + `GET -> 404`.

## H5. O que NÃO foi alterado

- Arquitetura, textos literais, máquinas de fase, TTS, integrações.
- Nenhum teste antigo modificado; nenhum dado simulado; nenhuma segunda
  integração de notícias; nenhum download de áudio.
- `createMusicController.start()` continua devolvendo `boolean`.
- Chaves/tokens nunca aparecem nos logs (só basename de arquivo e contagens).

## H6. Pendências que exigem validação manual

1. **COLOCAR o arquivo de música real.** `back-in-black.mp3` **não existe em
   lugar nenhum desta máquina** — é preciso baixar/colocar o arquivo você
   mesmo (não é papel do projeto baixar mídia) e conferir o caminho em
   `server/.env` → `BRIEFING_MUSIC_FILE`. Enquanto isso, a rota responde 404
   e o briefing segue sem música (por design). Depois: reiniciar o backend.
2. **Som audível na máquina-alvo** (i5-1235U): o E2E prova decode e
   reprodução no Chrome, mas não substitui ouvir a faixa e o ducking na
   caixa de som real.
3. **TTS / ElevenLabs**: durante a validação, o serviço começou a responder
   `401 TTS_CREDITS` (créditos da conta esgotados — as últimas falas do
   briefing caíram em legenda). **Não é efeito do hotfix** (o TTS não foi
   modificado), mas a voz falada precisa ser revalidada após recarga de
   créditos.
4. Itens já listados no §8 seguem pendentes (Escape/PULAR,
   `prefers-reduced-motion`, falha pré-existente do `quality.test.js:77`).

## H7. Como reproduzir a validação

```bash
# 1) gerar um WAV real de teste
cd client && node scripts/gen-tone.mjs

# 2) subir backend apontando para ele (ou usar .env com um mp3 real)
cd ../server && $env:BRIEFING_MUSIC_FILE="C:/Users/fonse/AppData/Local/Temp/jarvis-tone-test.wav"; node src/server.js

# 3) validações em navegador real
cd ../client && npm run build
node scripts/verify-music.mjs 3097          # HTTP + Chrome: 21/21
node scripts/verify-briefing-e2e.mjs 3097   # briefing completo: 21/21
```

Diagnóstico em uso normal: `localStorage["jarvis:bootDebug"] = "1"` (ou
`?bootDebug=1`) libera os logs de música e notícias no console do navegador.
