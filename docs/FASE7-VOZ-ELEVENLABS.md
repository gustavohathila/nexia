# Fase 7 — Resposta por voz (ElevenLabs TTS)

> **Status:** implementada, coberta por testes (backend 26 em `tts.test.js` +
> frontend 24 — 11 segmentador + 13 fila) e **validada com a API real em
> 2026-11-12**: síntese aprovada (HTTP 200, MP3 válido) com voz **premade** no
> plano gratuito. Restrição confirmada: voz de **biblioteca** no plano free →
> HTTP 402 `paid_plan_required` (tratado como `TTS_PLAN`, sem repetição de
> chamadas). Os testes de bateria rodam offline e não consomem créditos.

O J.A.R.V.I.S. passa a poder **narrar as próprias respostas** em voz
masculina grave (pt-BR), começando a falar **antes de o texto terminar** de
chegar. A voz é opcional: desativada por padrão, e o chat textual funciona
exatamente como antes sem nenhuma configuração nova.

---

## 1. Arquitetura

```
Gemini (NDJSON) ──delta──▶ useChat ──push──▶ fila de voz (controller puro)
                                                 │  segmenta o texto
                                                 ▼
                                    POST /api/tts  {text}  ◀── frontend
                                                 │
                                    backend valida + limita concorrência
                                                 │
                                    ElevenLabs /v1/.../stream  (xi-api-key)
                                                 │  bytes de mp3 em streaming
                                                 ▼
                                    object URL ──▶ <audio> (1 por vez)
```

**Decisão de transporte: HTTP por segmento** (auditoria na Fase 7).

| Alternativa | Por que não |
|---|---|
| WebSocket `stream-input` da ElevenLabs | Complexidade alta, ciclo de vida próprio e exigiria repensar a chave; ganho de latência irrelevante para leitura de resposta |
| Base64 dos áudios no NDJSON do chat | Inflaria o stream do Gemini, misturaria áudio com texto e violaria a prioridade de fluidez textual |
| **HTTP `POST /api/tts` por trecho (escolhido)** | Simples, cacheável, cancelável por `AbortSignal`, falha isolada por trecho, zero mudança no protocolo NDJSON |

O endpoint usado é o **oficial de streaming** da ElevenLabs
(`POST /v1/text-to-speech/{voice_id}/stream?output_format=mp3_22050_32`):
o backend faz o **pipe progressivo** dos bytes para o navegador — nada é
gravado em disco nem guardado em memória além do buffer de escrita.

### Camadas

| Arquivo | Papel |
|---|---|
| `server/src/services/tts.js` | Chamada à ElevenLabs: timeout, abort, mapeamento seguro de erros (`TTS_*`), pipe por chunk |
| `server/src/routes/tts.js` | `POST /api/tts`: validação de payload, teto de caracteres, limite de concorrência, resposta `audio/mpeg` |
| `client/src/services/voice/segmenter.js` | Segmentação inteligente (lógica pura) |
| `client/src/services/voice/queue.js` | Fila: 1 áudio por vez, prefetch limitado, cancelamento, liberação de URLs (lógica pura, player injetado) |
| `client/src/services/voice/prefs.js` | Preferência persistente `jarvis:voice` (localStorage) |
| `client/src/hooks/useVoice.js` | Ponte React ↔ controller (snapshot em state, ações estáveis) |
| `client/src/hooks/useChat.js` | Acopla os eventos do stream (`start/delta/done/cancelled/erro`) à fila |
| `client/src/components/Copilot/VoiceBits.jsx` + `voiceLabels.js` | Ondas e rótulos discretos |
| `CopilotChat.jsx` / `MessageItem.jsx` | Toggle global no header + controles por resposta |

---

## 2. Fluxo de uma resposta narrada

1. Usuário envia pergunta → `useChat` chama `voice.start(idDaResposta)`
   (invalida áudio anterior imediatamente).
2. Cada `delta` do Gemini vai para o segmentador, que **só emite trechos em
   fronteira de frase**:
   - mínimo **60** e máximo **240** caracteres (teto rígido **480**);
   - fortes (`.!?…` e quebra de linha) emitem ao chegar no mínimo;
   - fracos (`:;`) só emitem quando o trecho já atingiu o máximo;
   - cortes **sempre em espaço** — nunca no meio de uma palavra;
   - blocos ```` ``` ```` de código **nunca** são narrados;
   - markdown (títulos, listas, tabelas, links, ênfase) é convertido em fala
     natural preservando acentos e pontuação.
3. O trecho emitido vai para a fila: **busca limitada a 2 em paralelo**,
   reprodução **1 por vez**, na ordem original, com auto-avanço.
4. No evento `done`, o `flush()` emite o último trecho válido (nunca perde o
   fim da resposta). Em falha do Gemini, o texto parcial **válido** também é
   finalizado — a mensagem de erro técnica **nunca** vai para a voz.
5. Nova mensagem, troca de conversa ou exclusão → `cancelAll()`: para o áudio,
   aborta buscas pendentes e revoga as object URLs (memória).

O texto no chat **não é bloqueado** em nenhum momento: a voz é um caminho
paralelo e independente.

---

## 3. Habilitar / desabilitar

### Backend (`server/.env` — copie de `.env.example`)

```ini
ELEVENLABS_ENABLED=true
ELEVENLABS_API_KEY=sua-chave-aqui          # só no backend, nunca no Git/frontend
ELEVENLABS_VOICE_ID=voice-id-escolhido     # obtido em GET /v1/voices ou no Voice Library
ELEVENLABS_MODEL_ID=eleven_flash_v2_5      # padrão
```

- **Chave:** gere em <https://elevenlabs.io> (API Keys). Fica **exclusivamente**
  no backend: não aparece em respostas, eventos NDJSON, logs nem no `.env.example`.
- **Voice ID:** **não invente** — liste as vozes com a chave
  (`GET https://api.elevenlabs.io/v1/voices`) ou escolha no Voice Library e
  copie o ID real. O `.env.example` só traz o formato, sem valores.
- Sem chave/voice o servidor **não aborta**: `POST /api/tts` responde
  `503 TTS_NOT_CONFIGURED` e o chat textual segue normal.
- `GET /api/health` passa a expor `tts: { enabled, configured, model }`
  (presença de configuração, **sem segredos**).

### Frontend

- Toggle global **"Resposta por voz"** (🔊/🔇) no cabeçalho do Copilot —
  persistido em `localStorage` na chave `jarvis:voice`.
- Desativar **interrompe na hora** o áudio em reprodução, cancela a fila e
  impede novas buscas; reativar não retoma nada automaticamente.

### Controles

| Onde | Controles |
|---|---|
| Header | 🔊/🔇 (toggle global), chip "Ativar áudio" quando o navegador bloqueia autoplay |
| Por resposta | ■ interromper · ⏸ pausar · ▶ continuar/reproduzir |
| Indicadores | gerando áudio / reproduzindo / pausado / áudio pronto / erro no áudio / voz desativada + ondas animadas (respeitam `prefers-reduced-motion`) |

---

## 4. Limites e segurança

- **Plano gratuito:** a ElevenLabs cobra por caractere gerado. O backend limita
  cada trecho a `ELEVENLABS_MAX_CHARS` (**2000** por padrão — muito abaixo do
  limite de 40.000 caracteres do `eleven_flash_v2_5`) e no máximo
  `ELEVENLABS_MAX_CONCURRENT` (**2**) sínteses simultâneas. A fila do frontend
  tem teto de **40** trechos pendentes (excedentes são descartados, o texto
  segue intacto). Quando os créditos acabam, o erro `TTS_CREDITS` aparece de
  forma discreta e **nada dispara retry automático**.
- **Erros seguros:** 401/403 → `TTS_AUTH`, 429 → `TTS_RATE_LIMIT`, quota →
  `TTS_CREDITS`, **402 → `TTS_PLAN` (restrição de plano, ex.: voz de
  biblioteca no plano gratuito) ou `TTS_CREDITS` (saldo)**, timeout →
  `TTS_TIMEOUT` (504), conexão → `TTS_UNREACHABLE`,
  resposta vazia/422 → `TTS_INVALID`. Mensagens redigidas — nenhuma credencial
  vaza em log ou resposta.
- **Bloqueio de conta (402/créditos):** ao receber 402, o backend abre um
  cooldown de 10 min — novas sínteses falham rápido **sem nova requisição à
  API** (evita tentativas repetidas a cada trecho da fila). A fila do frontend
  descarta os pendentes da resposta na hora; a recuperação é automática (sucesso
  limpa o bloqueio, ou expira o cooldown / reinício do backend). A resposta
  textual nunca é afetada.
- **Isolamento:** falha do TTS **nunca** derruba o Gemini (rota independente,
  testada); áudio não é persistido; nada de áudio do usuário (só TTS, sem STT);
  validação de payload (JSON, tipo, tamanho), timeout de 20 s por requisição e
  cancelamento automático quando o cliente desconecta.
- **Desempenho (8 GB):** sem modelos locais, sem Whisper, sem Base64 no stream;
  a fila roda fora do React (só o snapshot vira state); um único elemento
  `<audio>` é reutilizado; prioridade sempre = fluidez do texto.

---

## 5. Testes

```powershell
cd server && npm test                 # 418 testes (26 em tts.test.js)
cd client && node --test "test/**/*.test.js"   # 108 testes (11 segmenter + 13 queue)
npm run lint                          # oxlint, zero warnings
npm run build                         # vite build aprovado
```

- **Backend (26):** configuração ausente/desativada, 401/403/429/quota,
  **402 `paid_plan_required` → `TTS_PLAN` e 402 de saldo → `TTS_CREDITS`**,
  **bloqueio de conta (falha rápida sem nova chamada à API, expiração do
  cooldown e limpeza por sucesso)**, timeout 504 sem retry, conexão,
  resposta vazia/422, texto vazio/longo,
  JSON inválido, concorrência (`TTS_BUSY`), cancelamento + liberação de slot
  e a garantia de que **falha de voz não afeta o Gemini** (também com 402).
- **Segmentação (11):** fragmentos, fronteira de frase, corte sem quebrar
  palavras, acentos, ordem, flush final, resposta sem pontuação, markdown/código
  não narrados, cancelamento, respostas independentes e listas.
- **Fila (13):** desativada, autoplay, persistência (inclusive storage
  quebrado), pausar/continuar/interromper, desativar em reprodução, nova
  resposta cancela a anterior, teto da fila, falha sem travar, flush no
  `finish`, duas respostas sem mistura e **erro de conta descarta os
  pendentes sem novas buscas**.

Tudo roda **offline com mocks** — nenhum crédito real é consumido.

---

## 6. Limitações

- **Integração real validada em 2026-11-12:** síntese real aprovada pelo
  backend (`POST /api/tts` → HTTP 200, `audio/mpeg`, MP3 válido) em três
  chamadas consecutivas, com voz premade no plano gratuito. A chave atual
  (`sk_…`) é válida; o HTTP 402 original era `paid_plan_required` — a conta
  free não pode usar vozes de **biblioteca** via API (a voz original
  `fjYrCoyeYNBCYTQF6ax2` foi substituída por `VR6AewLTigWG4xSOukaG`,
  verificada). A reprodução no navegador continua dependendo do autoplay
  (validação manual no navegador).
- Reprodução depende do **autoplay do navegador**: o chip "Ativar áudio"
  aparece quando o navegador exige um gesto do usuário.
- `previous_text`/`next_text` (costura de prosódia entre trechos) **não** é
  usado — cada trecho é sintetizado isolado; há uma pequena pausa natural
  entre frases.
- O plano gratuito tem orçamento diário de caracteres; respostas muito longas
  podem esgotar créditos rápido (o teto de 2000 chars/trecho mitiga, não elimina).
- Voz é TTS puro: não há reconhecimento de fala (STT) nem microfone.

## 7. Melhorias futuras

1. Enviar `previous_text`/`next_text` para fluidez contínua entre trechos
   (economizar créditos: só quando a latência permitir).
2. Retomar automaticamente a fila após `TTS_RATE_LIMIT`/`TTS_CREDITS` com
   backoff simples (hoje: erro discreto, sem retry — decisão deliberada).
3. Ajuste de velocidade/pitch por resposta e escolha de vozes alternativas.
4. Métricas de latência TTS (time-to-first-audio) no evento `done`.
5. WebM/Opus além de MP3 quando o plano/endpoint permitir (menor peso).
