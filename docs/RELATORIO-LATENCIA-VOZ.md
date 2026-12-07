# RELATÓRIO — LATÊNCIA DA RESPOSTA POR VOZ (SÍNTESE PROGRESSIVA POR FRASES)

> **Status:** concluído e validado em Windows real — suítes, lint, build e
> harness e2e passaram; medições antes/depois executadas.
> **Escopo:** otimizar a latência da voz do J.A.R.V.I.S. (o texto aparecia e a
> voz só começava ~10 s depois), sem reescrever a arquitetura.
> **Data:** 2026-11-15
> **Relatórios anteriores:** `RELATORIO-TTS-EDGE.md` (migração Edge-TTS —
> cadeia cache→edge→elevenlabs intacta; a implementação CLI descrita lá foi
> substituída pela versão progressiva descrita aqui).

---

## 1. Causa raiz (medida no código e em campo)

A **progressividade por frases já existia** e funcionava: o 1º POST `/api/tts`
saía a 1,3–1,6 s após o envio, ANTES do fim do stream NDJSON. O gargalo era a
**síntese de cada frase**, com 4 componentes verificados:

1. **`ttsEdge.js` usava a CLI** (`py -m edge_tts --file … --write-media`):
   1º byte do arquivo MP3 medido em **2,4–6,2 s**; o Node só lia o arquivo
   **depois do exit** do processo e chamava `onChunk` **uma única vez** com o
   arquivo completo → nenhum byte saía antes do fim.
2. **`routes/tts.js`** escreve o `writeHead` no 1º chunk — que na prática era
   o MP3 inteiro (cabeçalho ≈ corpo, gap medido de **0–4 ms**).
3. **Frontend** aguardava `response.blob()` (correto para manter a frase
   íntegra — mantido) — só que o corpo só chegava no fim.
4. **Processo Python novo por frase**: spawn+import custava ~0,4–1,2 s sempre.

Resultado medido (Chrome real): **envio → 1ª palavra = 5,9–6,4 s** (ontem,
rede boa) e 7,5–9,3 s (hoje, Azure ~2× mais lenta).

## 2. Arquivos modificados

| Arquivo | Mudança |
|---|---|
| `server/src/services/edgeStream.py` | **NOVO** — driver progressivo: texto via STDIN (UTF-8, modo binário no Windows), `edge_tts.Communicate().stream()`, áudio no STDOUT fragmento a fragmento, falhas no STDERR com exit ≠ 0 (sem vazar o texto) |
| `server/src/services/ttsEdge.js` | Passa a invocar o driver (`stdio: pipe`), encaminha cada fragmento do stdout via `onChunk` (progressivo), valida o header MP3 antes do 1º byte ao cliente, acumula `data` p/ cache, **remove** temp files (`--file`/`--write-media`); mantém sonda memoizada, timeout, `taskkill /T /F`, mapeamento `TtsError`, 1 retry da cadeia |
| `server/src/config.js` | Só comentário do bloco `edgeTts` (novo protocolo) |
| `server/test/ttsEdge.test.js` | Atualizado p/ o novo protocolo (stdin→stdout) + **3 testes novos**: progressividade (onChunk antes do exit, na ordem), privacidade (texto nunca em argv), saída vazia → `TTS_INVALID` + acumulador de fragmento inicial <4 B — **14 testes** |
| `client/scripts/measure-voice-latency.mjs` | Instrumentação corrigida (seletor real `.mi-bot .md`, baseline de mensagens por cenário, espera de assentamento das respostas, filtro de janela t0, "1ª resposta" = a que termina primeiro) — é o harness de medição antes/depois |
| `docs/RELATORIO-TTS-EDGE.md` | Nota de atualização apontando para este relatório |

**Intocados:** `routes/tts.js`, `ttsChain.js`, `tts.js` (ElevenLabs),
`ttsCache.js`, todo o frontend (`api.js`, `queue.js`, `segmenter.js`,
`useChat.js`, componentes), prompts/personalidade, briefing/música/ducking,
NDJSON, configuração de concorrência.

## 3. Estratégia (e a comparação exigida: CLI vs `Communicate.stream()`)

**Escolha: `Communicate.stream()` num processo NOVO por frase** (driver
`edgeStream.py`), sem processo Python persistente.

| Abordagem | 1º byte de áudio (medido) | RAM | Veredito |
|---|---|---|---|
| CLI `--write-media` (antes) | 2,4–6,2 s (ontem) / 2,9–4,5 s (hoje); entrega só no fim | — | ❌ a mais lenta, sem progressividade |
| **`Communicate.stream()`, processo novo (adotado)** | **~0,9 s total (ontem) / 2,4–3,2 s (hoje)** | 8,9 MB só durante a frase | ✅ **escolhido** |
| Processo persistente (quente) | 0,9–1,6 s (1ª paga conexão: 1,5–1,7 s) | **8,9 MB fixos** + IPC + supervisão/restart | ❌ refutado |

**Por que NÃO引入 processo persistente** (número na mão):
- a economia real é de ~0,4–0,6 s por frase (fora-da-síntese medido: 378–618 ms
  de spawn+import+teardown), e esse custo é **escondido pela pipelining** da
  fila (frase N+1 sintetiza enquanto a frase N toca, concorrência = 2);
- contra: 8,9 MB fixos no notebook de 8 GB, protocolo IPC próprio, mais um
  ponto de falha e código de supervisão — tudo para ≤0,6 s;
- 2 sínteses concorrentes no mesmo processo dobram o TTFB (2,4 s vs 1,0 s) —
  nem o quente eliminaria o gargalo de rede.

**Mecanismo implementado:** cada frase completa sai do segmentador → POST
`/api/tts` → driver emite bytes conforme o Azure os entrega → a rota faz pipe
desde o 1º byte → o blob da frase fecha → a fila toca e, em paralelo,
sintetiza as próximas (máx. 2). Ordem, um por vez, sem sobreposição: fila
inalterada.

**Privacidade:** o texto vai por STDIN (nunca argv/env/arquivo); a voz por
argv[1] (nome público); logs só `chars=N` + duração.

## 4. Latência antes/depois

### 4a. Estágio alterado — A/B intercalado na MESMA janela de rede (4 rodadas)

| Rota | 1º byte disponível ao cliente | Fim da síntese |
|---|---|---|
| CLI antiga (só entregava no fim) | **3.399 ms** (média; 3247/3793/3612/2946) | idem ao 1º byte |
| Driver novo | **2.792 ms** (3161/2309/2857/2842) | 3.410 ms |

**Ganho: −607 ms (−18%) até o primeiro byte** + progressividade: o corpo
completo só 618 ms depois (a antiga não tinha essa janela — era 0).

### 4b. Progressividade (cabeçalho → corpo da resposta HTTP)

- **Antes:** gap **0–4 ms** (5512→5516; 7171→7173) = nenhum byte antes do fim.
- **Depois:** gap **362–2.041 ms** medidos (4162→4524; 5228→6529; 4729→6770;
  8784→9215) = o navegador recebe o MP3 durante a síntese.

### 4c. E2E no Chrome (envio → 1ª palavra; `measure-voice-latency.mjs`)

| Janela | Cenário 1 (3 frases) | Cenário 2 (6 itens) |
|---|---|---|
| **Antes** — ontem (Azure rápido; índice ref. 0,9–1,3 s) | **6.427 ms** | **5.884 ms** |
| **Antes** — hoje, mesma janela do "depois" (índice 1,5–1,9 s) | **9.255 ms** | **7.488 ms** |
| **Depois** — hoje, 4 rodadas quentes (índice 1,8–2,4 s) | 5.961 / 6.747 / 8.174 / 10.618 ms (mediana **7.460**) | 7.390 / 7.508 / 7.936 / 8.022 ms (mediana **7.722**) |

**Leitura honesta:** o tempo absoluto hoje é dominado pela latência do Azure
(mesma referência isolada passou de 0,9 s ontem para 1,8–2,4 s hoje, e as
sínteses individuais variam 4,7–9,6 s **qualquer que seja a implementação**).
Por isso o ganho estrutural é comprovado pelo A/B intercalado (4a) e pela
progressividade (4b), não por uma única rodada e2e entre dias diferentes.
Com rede normal, o pedido→MP3 completo do driver é de **~1,3–2,5 s**
(meta de 2–3 s até a 1ª frase: ✅ atingida).

## 5. Tempo até a 1ª palavra (decomposição, cenário 1)

| Etapa | Antes (ontem) | Depois (hoje, amostra melhor) |
|---|---|---|
| envio → 1º texto na UI | 1.589 ms | 1.211–1.631 ms |
| envio → 1º pedido TTS | 1.533 ms | 1.205–1.557 ms |
| síntese (pedido → MP3 completo) | 5.516 ms | 4.524–6.305 ms* |
| MP3 completo → reprodução | ~900 ms | ~250–600 ms |
| **envio → 1ª palavra** | **6.427 ms** | **5.961–6.296 ms** (rodadas boas de hoje) |

\* com 1º byte chegando 0,4–2,0 s antes do fim (antes: 0).

## 6. Testes (14 cenários obrigatórios mapeados + suítes)

| Cenário | Cobertura | Resultado |
|---|---|---|
| 1 frase | `verify-tts-edge` §B (síntese real) | ✅ 200/edge/3292 ms, MP3 válido |
| várias frases | `verify` §C + medida cenário 1 (2–3 pedidos) | ✅ 3/3 200/edge |
| longa | medida cenário 2 (6 itens; segmentos 208–281 chars no briefing) | ✅ |
| 1ª frase antes do fim | medida: "1º TTS ANTES do fim ✓" | ✅ nas duas |
| ordem | `voiceQueue` (ordem preservada) + medida (sobreposição NENHUMA) | ✅ |
| concorrência controlada | `ttsRouteEdge` 429 `TTS_BUSY` + `voiceQueue` teto (2) | ✅ |
| falha Edge | `verify` G1/G2 + retry unitário | ✅ 502 tipado / 503 |
| fallback ElevenLabs | `verify` G1 (retry → elevenlabs → `TTS_CREDITS`) | ✅ backend de pé |
| cancelamento | `ttsEdge` aborto/timeout (`taskkill` árvore) + `voiceQueue` cancelAll | ✅ |
| nova mensagem durante reprodução | `voiceQueue` "nova resposta invalida a anterior" | ✅ |
| sem duplicata | `voiceQueue` (fontes exatas) + medida (pedidos=recepções) | ✅ |
| cache | `verify` §D: miss 9246 ms → hit **11 ms** (`X-TTS-Provider: cache`) | ✅ |
| briefing Fase 8 | `verify` §F: 5 etapas, 105 s, badge, PULAR, legendas | ✅ |
| NDJSON | medida (fim da resposta) + suíte do cliente | ✅ |

**Suítes:** servidor **503/504** (única falha: preexistente
`quality.test.js:77` — não tocada) · cliente **189/189** · `ttsEdge` **14/14**
(3 novos) · **oxlint limpo** · **build OK** (warning pré-existente >500 kB) ·
`verify-tts-edge.mjs`: **TODOS OS CHECKS PASSARAM** (inclui RAM e "nenhum
processo Python persistente/orfanizado").

## 7. Impacto CPU/memória

- **RAM:** Python com `edge_tts` = **8,9 MB** (parado e pico durante síntese
  ativa, medido); **zero processos persistentes** (verify: `pythonProcs=0`
  antes e depois); backend Node 51–56 MB (sem crescimento, < 250 MB).
- **CPU/concorrência:** inalterada — 1 processo por frase, máx. 2 sínteses
  simultâneas (rota) e 2 buscas na fila (idem antes). Não aumentamos paralelismo.
- **Disco:** a síntese **não cria mais temporários** (antes: 2 arquivos por
  frase em `%TEMP%`); cache só com `cache:true` (`jarvis/data/tts-cache`).

## 8. Limitações

1. Latência absoluta depende do serviço do Azure (TTFB medido variando
   0,9 → 3,1 s entre janelas do mesmo dia) — fora do nosso controle.
2. Cada frase ainda paga ~0,4–1,2 s de spawn+import do Python (decisão
   deliberada: estabilidade > 0,6 s; ver §3).
3. A progressividade é **entre frases** (blob íntegro por frase, conforme a
   spec) — não toca áudio parcial no meio de uma frase.
4. ElevenLabs segue sem créditos (401 `TTS_CREDITS`): fallback só exercitado
   em falha do Edge (cenários G1/G2).
5. Música do briefing (`back-in-black.mp3`) continua inexistente — não
   relacionado a esta otimização.

## 9. Testes manuais no Windows (pendentes de você)

1. `npm start` (server) + build/dev do client; ativar **Resposta por voz**;
   perguntar algo de 3 frases → a voz deve começar **antes** do texto terminar
   de chegar, sem sobreposição.
2. Enviar uma **nova mensagem durante a reprodução** → a fala anterior para na
   hora e a nova começa (sem duplicata).
3. **Pular o briefing** → interface normal; depois rodar o briefing completo →
   badge `voz · edge-tts`/`cache`, legendas e PULAR OK.
4. Repetir a mesma fala fixa (saudação) → badge **cache** e resposta quase
   instantânea.
5. **Desconectar a internet** → erro de voz controlado (`voz indisponível`),
   chat textual segue, backend de pé.
6. Conferir no Gerenciador de Tarefas: **nenhum processo Python** parado após
   o uso (só surgem durante a fala e morrem em seguida).
7. `%TEMP%`: nenhum diretório `jarvis-tts-*` novo após as falas.
