# RELATÓRIO — MIGRAÇÃO TTS → EDGE-TTS (PRINCIPAL) + ELEVENLABS (FALLBACK)

> **Status:** concluído e validado em Windows real (§10) — todos os checks passaram.
> **Escopo:** evolução do projeto existente (`jarvis/`), sem reescrita de arquitetura.
> **Data da validação:** 2026-11-15
> **Relatórios anteriores:** `RELATORIO-FASE8-BOOT.md` (Fase 8 + hotfix, intacto).

> **ATUALIZAÇÃO (2026-11-15):** a execução por CLI (`--file`/`--write-media`
> descrita nas seções abaixo) foi substituída pela **síntese progressiva** via
> driver `edgeStream.py` (`Communicate.stream()`, texto por STDIN) — ver
> `RELATORIO-LATENCIA-VOZ.md`. A cadeia cache→edge→elevenlabs, a sonda, os
> erros tipados e todas as garantias desta migração permanecem válidos.

---

## A. Escopo e objetivos

Migrar a voz principal do J.A.R.V.I.S. para **Edge-TTS** (`pt-BR-AntonioNeural`),
estável e sem custo, mantendo o **ElevenLabs como fallback** — tudo a tempo de
uma apresentação escolar em ~3 dias, com:

- Fase 8 (briefing, música, ducking, fade-out, pular, NDJSON do chat) **intocada**;
- prompts, Ollama, OpenRouter e personalidade **inalterados**;
- ElevenLabs **não removida** (código existente segue válido);
- sem dependências pesadas, sem download de áudio com direitos autorais,
  sem segredos em logs;
- falhas de voz **nunca** derrubam o backend nem bloqueiam briefing/chat;
- validação real no Windows obrigatória antes de dar por concluído.

### Ordem de provedores aprovada

```
cache (apenas falas fixas) → Edge-TTS (primário, 1 retry) → ElevenLabs (fallback) → erro tipado
```

---

## B. Auditoria (o que foi verificado antes de editar)

| Verificação | Resultado |
|---|---|
| `py` no ambiente | Python **3.14.0** + **edge-tts 7.3.1** funcionando (o Python 3.13 do projeto está quebrado — por isso `py`, não `python`) |
| Geração real via CLI | MP3 **31 680 B** (`FF F3`) em **2,9 s / 4,5 s** com `pt-BR-AntonioNeural` |
| CLI aceito | `--file` (texto por arquivo), `--write-media`, `--no-progress`, `--version` |
| ElevenLabs | conta responde **401 TTS_CREDITS** → falha rápida, **0 créditos** usados (ideal para testar o caminho de falha) |
| Dependências | sem ffmpeg, playwright ou puppeteer — validação via CDP do Chrome já usado na Fase 8 |
| Chrome | `C:\Program Files\Google\Chrome\Application\chrome.exe` presente |
| RAM (notebook 8 GB)** | decisão: **sem processo Python persistente** (ver §C) |

---

## C. Arquitetura implementada

### C.1 Cadeia de provedores (`services/ttsChain.js` — novo)

- Ordem: `buildChain(config.tts)` = primary → fallback (dedupe, `none` removido).
- **Cache primeiro**, mas **só** quando o cliente marca `cache:true` (literal;
  qualquer outro valor é normalizado para `false` na rota).
- **Edge com 1 retry controlado** — somente em falhas transitórias
  (`TTS_TIMEOUT`, `TTS_UNREACHABLE`, `TTS_INVALID`); erros não transitórios
  (`TTS_NOT_CONFIGURED`, `TTS_TEXT_EMPTY`…) vão direto ao próximo provedor.
  Máximo **2 tentativas** por provedor — nunca retry infinito.
- **ElevenLabs sem retry** (regra da Fase 7 preservada).
- `AbortError` (cliente cancelou) propaga **na hora**, sem retry e sem fallback.
- Todos falharam → lança o erro do **primeiro** provedor da cadeia
  (`TtsError.provider = edge|elevenlabs`), que vira a resposta HTTP segura.
- Erro inesperado (não `TtsError`) é convertido em falha segura `TTS_ERROR`.
- `onChunk` defensivo: se o provedor devolver bytes sem emitir chunk, a cadeia
  entrega o chunk uma única vez (nunca duplica).

### C.2 Runner Edge (`services/ttsEdge.js` — novo)

- **Execução por processo**: `py|python -m edge_tts` é criado e morto a cada
  síntese — **zero RAM permanente**, isolamento total do Python, sem protocolo
  IPC. Latência (~3–4,5 s) mitigada pelo cache de falas fixas.
- **Texto por ARQUIVO** (`--file` com temp UTF-8), nunca na linha de comando:
  sem escaping de shell no Windows e nenhum conteúdo de conversa em `argv`.
- **Timeout/abort matam a árvore de processos** (`taskkill /PID … /T /F` no
  Windows) — sem Python órfão nem travado.
- **Sonda lazy e memoizada** (`--version` deve sair 0): `EDGE_TTS_PYTHON`
  (se definido é exclusivo) → `py` → `python`. Roda na **1ª síntese**, nunca no
  startup; estado exposto no `/api/health` (`tts.edge.probed/available`).
- **Limpeza garantida**: `finally` remove o temp da geração + varredura de
  sobras `jarvis-tts-*` com >1 h no diretório temporário.
- Saída validada por **cabeçalho MP3** (ID3 ou frame sync `0xFF 0xEx`).
- `setEdgeSpawnImpl()` permite simular processo/timeout/crash nos testes
  (nenhum Python real roda na suíte).

### C.3 Cache de falas essenciais (`services/ttsCache.js` — novo)

- Diretório **fora do código-fonte**: `jarvis/data/tts-cache`
  (config `EDGE_TTS_CACHE_DIR`, **gitignorado** via `data/`).
- **Só** textos marcados `cache:true` pelo cliente — no briefing: saudação,
  encerramento e frases fixas. Agenda/clima/notícias/respostas **nunca**
  (conteúdo dinâmico/pessoal).
- Chave = `sha256("v1|identidade|texto")` — muda voz/provedor → muda a chave;
  o **texto não aparece** no nome do arquivo (privacidade).
- Leitura valida: existe, tamanho > 0, **magic MP3** e **TTL** por mtime
  (30 dias padrão). Arquivo inválido/expirado é removido e vira miss.
- Escrita **atômica** (tmp + rename), **nunca lança** (falha = miss silencioso).
- Teto **LRU** por mtime (200 arquivos padrão) — disco não cresce sem limite.

### C.4 Configuração (`.env` / `config.js`)

```ini
TTS_PRIMARY_PROVIDER=edge
TTS_FALLBACK_PROVIDER=elevenlabs
EDGE_TTS_VOICE=pt-BR-AntonioNeural
# opcionais: EDGE_TTS_TIMEOUT_MS, EDGE_TTS_PYTHON, EDGE_TTS_CACHE_DIR/TTL/MAX_FILES
```

Validação de valores inválidos no startup (`edge|elevenlabs|none`) + aviso se
primary == fallback (cadeia com um único provedor).

### C.5 Rota e health

- `POST /api/tts`: valida payload (whitelist `text` + `cache`), concorrência,
  timeout, e chama a **cadeia**. Header **`X-TTS-Provider`**
  (`edge|elevenlabs|cache`) escrito no **primeiro chunk** — indicador discreto
  da UI. `deps.synthesizeFn` para injeção nos testes.
- **Sem pré-cheque global** da ElevenLabs: cada provedor é validado no momento
  em que é usado (o Edge não exige chave alheia).
- `GET /api/health` → `tts.primary/fallback/chain/edge.{voice,probed,available}`.

### C.6 Frontend (indicador discreto + cache)

- `fetchTtsAudio` → **`{ url, provider }`** (lê `X-TTS-Provider`); flag `cache`
  no corpo só quando pedida.
- Fila de voz: `seg.provider` + `snapshot.provider` (compatível com retorno
  string antigo/fakes).
- Locutor do briefing: opção `cache`, `provider` no resultado, `lastProvider`.
- `useBootSequence`: `say(text, {cache})`; saudação e encerramento com
  `cache:true`; expõe `voiceProvider`/`voiceDown`.
- **Badge no BootOverlay**: `voz · edge-tts` / `voz · elevenlabs` /
  `voz · cache` / **`voz indisponível`** (falha total — a legenda cumpre o
  papel da fala e o briefing **não trava**).
- Sufixo ` · edge-tts|elevenlabs|cache` no `.cvs-label` do chat.

---

## D. Arquivos alterados

### Backend
| Arquivo | Mudança |
|---|---|
| `server/src/config.js` | blocos `tts` + `edgeTts`, leitura e validação das envs |
| `server/src/services/ttsEdge.js` | **novo** — runner por processo |
| `server/src/services/ttsCache.js` | **novo** — cache de falas fixas |
| `server/src/services/ttsChain.js` | **novo** — cadeia cache→edge→elevenlabs |
| `server/src/services/tts.js` | `TtsError` ganha 4º parâmetro `provider` (contrato antigo preservado) |
| `server/src/routes/tts.js` | orquestra a cadeia, `cache` whitelist, `X-TTS-Provider` |
| `server/src/routes/health.js` | expõe cadeia + estado da sonda Edge |

### Frontend
| Arquivo | Mudança |
|---|---|
| `client/src/services/api.js` | `fetchTtsAudio` → `{url, provider}` + flag `cache` |
| `client/src/services/voice/queue.js` | `seg.provider`, `snapshot.provider` |
| `client/src/services/briefing/audio.js` | speaker com `cache`, `provider`, `lastProvider` |
| `client/src/hooks/useBootSequence.js` | `say({cache})`, `voiceProvider`/`voiceDown` |
| `client/src/components/BootOverlay/BootOverlay.jsx` + `.css` | badge `.bo-voice` |
| `client/src/App.jsx` | repassa props do badge |
| `client/src/components/Copilot/voiceLabels.js` | `voiceProviderLabel()` |
| `client/src/components/Copilot/CopilotChat.jsx` + `.css` | sufixo `.cvs-provider` |
| `client/src/hooks/useVoice.js` | `INITIAL_STATE.provider` |

### Infra / testes / docs
| Arquivo | Mudança |
|---|---|
| `jarvis/.env.example` | seção **Voz (migração)** com todas as variáveis comentadas |
| `jarvis/.gitignore` | `data/` (cache fora do versionamento) |
| `client/scripts/verify-tts-edge.mjs` | **novo** — validação real §10 |
| `server/test/ttsChain.test.js` | **novo**, 15 testes |
| `server/test/ttsEdge.test.js` | **novo**, 10 testes |
| `server/test/ttsCache.test.js` | **novo**, 12 testes |
| `server/test/ttsRouteEdge.test.js` | **novo**, 12 testes |
| `server/test/tts.test.js` | só pin da config (`primary=fallback=none→elevenlabs`); asserções originais intactas |
| `client/test/ttsProvider.test.js` | **novo**, 13 testes |

**Não tocados:** prompts/personalidade, Ollama, OpenRouter, NDJSON do chat,
serviço ElevenLabs (exceto o 4º param do `TtsError`), briefing/música da
Fase 8, scripts `verify-briefing-e2e.mjs`/`verify-music.mjs`/`gen-tone.mjs`.

---

## E. Testes

| Suíte | Antes | Depois | Resultado |
|---|---|---|---|
| Servidor (`npm test`) | 451 (450 ✓) | **500** (499 ✓) | única falha = **preexistente** `quality.test.js:77` |
| Cliente (`node --test "test/**/*.test.js"`) | 176 | **189** | **189/189 ✓** |
| Lint (`oxlint`) | limpo | limpo | **✓** |
| Build (`vite build`) | OK | OK | **✓** (warning pré-existente de chunk >500 kB) |

### Cenários cobertos (13 novos no cliente + 49 no servidor)

**Cliente (`ttsProvider.test.js` — 13/13):** contrato `{url,provider}`;
provider elevenlabs/cache no header; header ausente vira "desconhecido"
(sem quebrar); `cache:true` no corpo **só** quando pedido; erro do backend vira
`ApiError` com o code original; speaker repassa `cache:true`; speaker sem cache
envia `false`; speaker aceita string (contrato antigo); falha total devolve
`{ok:false, reason}` (briefing não trava); fila espelha provider no snapshot;
fila aceita retorno string antigo; fallback elevenlabs no snapshot; rótulos do
indicador (4 estados).

**Servidor:**
- `ttsChain.test.js` (15): edge é primário; ElevenLabs intocada quando Edge
  funciona; fallback com 1 retry; erro não-transitório sem retry; retry limitado
  a 1 (nunca infinito); cache hit sem tocar provedores; falha total lança erro
  do **primeiro** provedor; aborto sem retry/fallback; cadeia vazia →
  `TTS_NOT_CONFIGURED`; gravação do cache na identidade certa; `cache:false`
  nunca lê/grava; gravação via fallback; `TTS_TIMEOUT` tipado; erro torto
  convertido em falha segura; `buildChain` (ordem/dedupe/none/caixa).
- `ttsEdge.test.js` (10): sonda indisponível; sonda memoizada (1 probe/N
  sínteses); sucesso entrega chunk e limpa temp; exit≠0 → `TTS_UNREACHABLE`
  (stderr truncado); arquivo não-MP3 → `TTS_INVALID`; timeout mata e limpa;
  aborto → `AbortError`; texto vazio sem spawn; varredura de sobras; tmp
  inacessível tolerado.
- `ttsCache.test.js` (12): chave estável/sensível a voz+provedor/sem texto;
  roundtrip; miss; voz diferente não reaproveita; corrompido descartado; TTL
  expirado removido; vazio = miss; put recusa não-MP3; get/put nunca lançam;
  teto LRU; gravação atômica sem `.tmp`.
- `ttsRouteEdge.test.js` (12): header `X-TTS-Provider` edge/elevenlabs/cache;
  flag `cache` na cadeia; valores tortos normalizados; falha total → 502/503/504
  controlado; erro inesperado vira resposta segura (detalhe oculto); requisição
  seguinte funciona (sem estado envenenado); voz falhando **não afeta** o NDJSON
  do chat; validações valem com `primary=edge`; concorrência 429.

---

## F. Validação real no Windows (§10) — **TODOS OS CHECKS PASSARAM**

Script: `node scripts/verify-tts-edge.mjs [porta]` (backend via `npm start`).
Saída completa reproduzível — resumo dos resultados:

### Geração e cadeia
| Check | Resultado |
|---|---|
| health com cadeia `["edge","elevenlabs"]` | ✓ |
| voz `pt-BR-AntonioNeural` | ✓ |
| **Geração real** (1ª síntese) | 200 em **14,2 s** (com sonda) / **2,9 s** depois |
| MP3 válido | **33 408 B**, magic `fff3` ✓ |
| `X-TTS-Provider: edge` | ✓ |
| Sonda lazy após 1ª síntese (`probed/available`) | ✓ |
| **3 frases consecutivas** | 200/edge — 6,1 s / 7,6 s / 7,3 s |

### Cache
| Check | Resultado |
|---|---|
| miss gera via edge | 7 449 ms |
| **hit serve do disco** (`X-TTS-Provider: cache`) | **19 ms** (386× mais rápido) |
| arquivos `.mp3` em `jarvis/data/tts-cache` | ✓ |

### Chrome real
| Check | Resultado |
|---|---|
| **Reprodução** de blob do Edge (`ended`, duração 3,98 s) | ✓ |
| **Briefing completo** (5 etapas, legendas reais da spec) | **122 s**, sem travar |
| **Badge do mecanismo** | `voz · edge-tts` (1ª rodada) e `voz · cache` (2ª rodada) ✓ |
| Botão PULAR disponível | ✓ |

### Fallback / erro (instâncias auxiliares na porta 3099)
| Cenário | Resultado |
|---|---|
| **Edge falha** (síntese indisponível) → 1 retry → ElevenLabs tentado → erro | **502 `TTS_UNREACHABLE`** ✓ |
| Log comprovando retry controlado `1/1` e avanço para o próximo provedor | ✓ |
| Backend **continuou de pé** + requisição seguinte controlada | ✓ |
| **Sem interpretador Python** → 503 `TTS_NOT_CONFIGURED` (falha explícita, sem silêncio) | ✓ |
| ElevenLabs | só alcançada em falha do Edge → **401 → 0 créditos** |

### Recursos
| Check | Resultado |
|---|---|
| **Nenhum processo Python** persistente/orfanizado após ~10 sínteses | **0** ✓ |
| RAM do backend | **34 → 33,3 MB** (sem crescimento) ✓ |

**Pendência do usuário (pré-existente):** `BRIEFING_MUSIC_FILE` sem arquivo —
a música/ducking/fade **não** foram exercitados nesta rodada. Com o mp3
configurado, rode `scripts/verify-briefing-e2e.mjs` (já cobre esses checks).

---

## G. Riscos, limitações e falhas pré-existentes

1. **Falha preexistente (não tratada, por regra):** `server/test/quality.test.js:77`
   espera `"J.A.R.V.I.S."` com pontos e o prompt atual diz `"JARVIS"` — já
   existia antes desta migração (450/451 → 499/500, mesma única falha).
2. **Warning pré-existente** de chunk >500 kB no build (não introduzido aqui).
3. **Dependência de rede:** o Edge-TTS usa o serviço público da Microsoft —
   offline real é coberto pelos testes de unidade (código de falha idêntico ao
   validado no bloco G) e o fallback/erro foi exercitado em Windows real.
4. **Latência fria:** 1ª síntese paga a sonda do Python (~2–4 s). Mitigado
   pelas falas fixas em cache (greeting/closing ~6–19 ms no 2º uso).
5. **Música da Fase 8** continua sem arquivo (ação do usuário) — fora do
   escopo desta migração.
6. **Créditos ElevenLabs:** usados apenas em teste de falha, com resposta 401
   (0 créditos). Nenhuma chave aparece em logs/relatórios.

---

## H. Operação

### Subir
```powershell
# backend (porta 3001)
cd jarvis\server ; npm start
# frontend
cd jarvis\client ; npm run dev
```

### Configuração (`.env` — copiar de `.env.example`)
```ini
TTS_PRIMARY_PROVIDER=edge
TTS_FALLBACK_PROVIDER=elevenlabs
EDGE_TTS_VOICE=pt-BR-AntonioNeural
# EDGE_TTS_PYTHON=py            # opcional; vazio = auto (py → python)
# EDGE_TTS_TIMEOUT_MS=20000
# EDGE_TTS_CACHE_DIR=...        # padrão: jarvis/data/tts-cache
```
Pré-requisito único: `py -m edge_tts --version` responder OK
(aqui: Python 3.14 + edge-tts 7.3.1 — **o Python 3.13 do projeto está quebrado,
não usá-lo**).

### Comandos de qualidade
```powershell
cd jarvis\server ; npm test                 # 500 testes (499 ✓ + 1 preexistente)
cd jarvis\client ; node --test "test/**/*.test.js"   # 189/189
cd jarvis\client ; npm run lint             # oxlint limpo
cd jarvis\client ; npm run build            # build OK
cd jarvis\client ; node scripts/verify-tts-edge.mjs   # §10 (backend na 3001)
```

### Comportamento em falha
- Edge fora → **1 retry** → ElevenLabs → erro tipado (502/503/504) — backend
  sempre de pé, chat NDJSON intacto, briefing segue com legenda cronometrada e
  badge `voz indisponível`.
- Nenhum crédito ElevenLabs é consumido no caminho normal (Edge responde).
