# Relatório — Fase 4.1 · Etapa B

**Integração meteorológica com Gemini 2.5 Flash**
**Data:** 03/11/2026 · **Status:** CONCLUÍDA — aguardando avaliação (Fase 4.2 não iniciada)

---

## 1. Arquivos criados e modificados

### Criados
| Arquivo | Responsabilidade |
|---|---|
| `server/src/services/weatherIntent.js` | Detector determinístico de intenção meteorológica (funções puras) |
| `server/test/weatherIntent.test.js` | 29 testes do detector (100% offline, sem rede) |
| `server/test/chat.test.js` | 11 testes da integração no chat (contexto + fluxo completo `handleChat` com fetch falso) |
| `docs/RELATORIO-FASE4.1-ETAPA-B.md` | Este relatório |

### Modificados (alterações localizadas)
| Arquivo | Alteração |
|---|---|
| `server/src/routes/chat.js` | +imports (`detectWeatherIntent`, `getWeather`, `resolveCities`); +funções `fmtWeather`, `buildWeatherBlock`, `resolveWeatherContext`; ponto único de injeção no `handleChat` (`buildSystemPrompt(constraintBlock, weatherBlock)`) |
| `server/src/prompts.js` | ACCURACY ajustado (+3 linhas sobre dados externos/bloco meteorológico) e `-1` linha reescrita; `buildSystemPrompt` recebe 2º parâmetro aditivo `weatherBlock` |
| `server/test/quality.test.js` | +3 testes de prompt (Fase 4.1) — os 13 testes existentes preservados |

### Não alterados (conforme restrições)
`client/` (frontend), configuração de modelos, adaptador OpenRouter, `services/ollama.js`, `services/router.js`, histórico, memória, banco de dados, `.env`, `package.json`, `services/weather.js`, `routes/weather.js`, `server.js`, `config.js`. Nenhum commit criado.

### Divergências encontradas na auditoria (documentadas antes de prosseguir)
1. **Não existia `test/chat.test.js`** — o planejamento falava em "ampliar testes existentes de chat"; na prática nenhum arquivo de teste de chat existia. Criado do zero cobrindo os cenários exigidos.
2. `routeChat` já aceitava `deps` para injeção em testes (não previsto no planejamento) — aproveitado nos testes.
3. O `constraintBlock` já era extraído do texto da última mensagem no `handleChat` — ponto de integração reusado sem reescrever o fluxo (alteração localizada).

---

## 2. Funcionamento do detector

`detectWeatherIntent(text)` em `weatherIntent.js` — **puro, determinístico, sem LLM, sem rede, sem dependências novas**.

Normalização (`normalizeText`): caixa baixa + NFD removendo acentos + colapso de espaços — "PRÉVISÃO"/"previsao"/"  previsão  " viram a mesma string.

Ativação por **três famílias de regex** (nenhuma delas casa o "tempo" isolado):
- `STRONG_RE` — marcadores climáticos inequívocos: `clima, temperatura, previsao, chover/chova/chovendo, chuva, sensação térmica, umidade, garoa, nevoeiro, tempestade, vento, uv, graus`.
- `TEMPO_RE` — "tempo" **apenas** em expressões fixas: `como está/estava/estará o tempo`, `previsão do tempo`, `tempo hoje/amanhã/para hoje/nesta semana`.
- `WEATHER_ADJ_RE` — `faz/fazendo/fará calor ou frio`, `está quente/frio`, `tempo quente/frio`.

**Anti-falso-positivo por construção:**
- `NON_WEATHER_RE` (`quanto tempo, tempo demora/leva/livre/de estudo..., hora de`) **anula** a ativação — cobre o caso clássico "Quanto tempo demora para aprender Java?" e "Como está o tempo de estudo?" mesmo que outra regex casasse por acidente.
- Cidade sozinha ("Fortaleza", "Vamos viajar para Fortaleza?") sem marcador climático → `null`.
- Mensagens ambíguas ("O tempo está passando rápido", "Prever o resultado do jogo") → `null`.

Retorno: `null` (sem intenção → **nenhum custo, comportamento do chat idêntico ao atual**) ou `{ supported, unsupported, allCities, usedDefault }`.

---

## 3. Estratégia de identificação de cidades

- **Suportadas:** busca por `\bmaracanau\b|\bpacatuba\b|\bfortaleza\b` (após normalização) → ids. Várias citadas → todas, na ordem canônica `SUPPORTED_IDS` do `weather.js` (`maracanau, pacatuba, fortaleza`). "três cidades"/"todas as cidades" → as três.
- **Padrão Maracanaú:** aplicado **somente** quando a intenção climática já está clara e nenhuma cidade foi citada (`usedDefault: true`). Nunca por localização/IP/navegador — o detector só vê o texto da mensagem.
- **Fora do escopo:** lista `UNSUPPORTED` (~40 cidades: capitais + Ceará e região) exigindo **preposição/contexto geográfico** (`em, para, de, no, na, entre, sobre...`) — "Feliz Natal!" não vira cidade; "clima em Natal?" vira. Nome mais longo vence ("Juazeiro do Norte" ≠ "Juazeiro"). **Nunca substituída por Maracanaú:** `supported` fica `[]` e o rótulo vai para `unsupported`, gerando nota explícita no bloco ("Fora do escopo: São Paulo — ... não substitua por outra cidade") e **nenhuma consulta** ao serviço.
- Mistura suportada + fora do escopo ("Fortaleza com São Paulo") → consulta só Fortaleza + aviso sobre São Paulo.

---

## 4. Funcionamento da injeção meteorológica

Fluxo no `handleChat` (após leitura do corpo, antes da chamada ao OpenRouter):

```
última mensagem → resolveWeatherContext(text)
                   ├─ detectWeatherIntent → null → "" (fluxo original intacto)
                   ├─ sem cidade suportada → bloco "localização não atendida" (sem fetch)
                   ├─ getWeather({cities: resolveCities(...)}) → bloco com dados
                   └─ erro → bloco "indisponíveis" com o código (nunca lança)
                → buildSystemPrompt(constraintBlock, weatherBlock)
                → payload [system, ...messages] → 1 única chamada ao Gemini → streaming NDJSON
```

- Usa **apenas a interface pública** de `weather.js` (`getWeather`, `resolveCities`) — **nenhum fetch direto em `chat.js`**; cache TTL 10min, single-flight, stale-if-error e throttle 60s valem automaticamente.
- **Seleção de dados relevantes:** o bloco traz por cidade: `current` (agora: temperatura, sensação, umidade, condição, vento+cardeal, chuva, UV), `hourly` (próximas horas) e `daily` (previsão diária) — os campos do contrato existente. Campos `null` viram literalmente **"não disponível"** (`fmtWeather`).
- **Sem segunda chamada ao Gemini, sem novo adaptador, sem duplicar o serviço, sem function calling** — apenas texto determinístico concatenado ao system prompt (mesmo mecanismo do `constraintBlock` da Fase 3).
- Streaming NDJSON, histórico (todas as mensagens na ordem original) e métricas permanecem intactos — verificado por teste.

---

## 5. Alteração realizada no ACCURACY

Apenas o necessário, em `prompts.js`:

- **Linha reescrita:** "Você não tem internet nem acesso a arquivos... Não afirme ter feito ações que não fez." → "Você não tem internet própria nem acesso a arquivos ou comandos do sistema. Não afirme ter feito ações que não fez **nem diga ter consultado a internet: o backend pode, explicitamente, fornecer dados externos quando os inclui na conversa**."
- **+3 linhas novas:**
  1. Quando houver bloco de dados meteorológicos → usá-lo como fonte factual, não inventar valores, respeitar cidade/horário/unidades/limitações.
  2. Se o bloco indicar dados antigos ou indisponíveis → informar ao usuário em vez de apresentar como atuais.
  3. Sem bloco meteorológico → manter as restrições anteriores de acesso externo.
- **Não enfraquecido:** todas as demais regras de precisão/honestidade mantidas literalmente (inclusive "ações que não fez" e "não consulta informações em tempo real" — cobertas por testes da Fase 3 que continuam verdes). O bloco meteorológico é anexado **depois** das regras de precisão (a veracidade prevalece).

---

## 6. Tratamento de dados stale e falhas

- **`stale: true`:** o bloco inclui `situação: armazenado anteriormente (stale): informe ao usuário que os dados estão desatualizados antes de tratar-los como atuais` + linha `Atualizado: {fetchedAt} ({timezone})`. Teste cobre o cenário real: cache expirado + falha upstream → dado antigo servido e sinalizado.
- **Falha do serviço** (timeout, upstream, throttle, desativado...): `resolveWeatherContext` captura o `WeatherError` e gera bloco `[..., — indisponíveis]` com o código (ex. `WEATHER_UPSTREAM`) e a instrução "Não invente previsão, temperatura ou condição". O bloco **não contém nenhum valor meteorológico** (testado: sem `°C`, sem "próximas horas") e a conversa segue normalmente para o Gemini — a experiência de chat é preservada, sem erro HTTP e sem interrupção do streaming.
- **Campo `null`:** vira "não disponível" no bloco; o Gemini sabe que a informação não consta nos dados.
- **Nunca inventa:** valores só entram no prompt se vierem do serviço; o prompt reforça "não invente temperaturas, condições ou previsões".

---

## 7. Testes adicionados

| Arquivo | Novos | Cobre |
|---|---|---|
| `test/weatherIntent.test.js` | **29** | Positivas (9 perguntas do enunciado + variações de caixa/acentuação + adjetivos), negativas (falso positivo "quanto tempo...", "tempo" isolado, mensagens comuns, cidade sem intenção), as 3 cidades em ordem canônica, "três/todas as cidades", cidade fora do escopo (São Paulo, Rio, mista, Juazeiro do Norte vs Juazeiro, Natal, Manaus/Recife), padrão Maracanaú, ambiguidades, `normalizeText` |
| `test/chat.test.js` | **11** | Mensagem comum → `""` sem tocar no serviço; intenção injeta bloco com valores do fixture; cache reaproveitado (1 fetch para 2 mensagens); stale identificado; falha → bloco indisponível sem dado inventado; fora do escopo → 0 fetch + sem substituição; mista; `buildWeatherBlock` com `null` → "não disponível"; **fluxo completo `handleChat`**: injeção + 1 única chamada ao Gemini + NDJSON (`start`/`done`), mensagem comum sem injeção com restrições antigas válidas, histórico completo preservado (system + 3 mensagens na ordem) |
| `test/quality.test.js` | **3** | ACCURACY reconhece dados externos do backend; com bloco → usa dados sem inventar e sem alegar consulta à internet; sem bloco → restrições anteriores válidas |

Total de **43 testes novos**. Todos offline: fetch falso global inspeciona a URL (`open-meteo` vs `openrouter`) e fixtures substituem a API; chave falsa nos testes de chat (a real nunca é tocada).

---

## 8. Resultado da bateria completa

```
node --test "test/**/*.test.js"
tests 125 | pass 125 | fail 0 | skipped 0
duration_ms ~466
```

| Bloco | Testes |
|---|---|
| Etapa A — weather.test.js (intocados) | 31 |
| Fases 3/3.1/3.1.1 — openrouter + router + quality + env | 51 (2+27+13+9) |
| **Novos da Etapa B** — chat (11) + weatherIntent (29) + prompt (3) | **43** |
| **Total** | **125/125 aprovados, 0 reprovados** |

Os **82 testes da Etapa A permanecem verdes** (nenhum foi alterado ou removido). Nenhuma chamada real ao Open-Meteo ou Gemini foi feita na bateria.

---

## 9. Confirmação: Gemini é o único modelo ativo

- Nenhuma alteração em `config.js`, `router.js`, adaptador OpenRouter, Ollama ou DeepSeek.
- O bloco meteorológico é **texto** acrescentado ao system prompt — não há function calling, tool use, segunda chamada ou novo provedor/modelo.
- Teste `chat: mensagem climática... 1 única chamada ao Gemini` verifica `state.llmCalls === 1` e `model === config.openRouter.model`.
- Chave da API nunca exibida nem alterada (testes usam valor falso e restauram em `after`).

---

## 10. Confirmação: frontend, histórico e memória não alterados

- **Frontend:** nenhum arquivo em `client/` tocado.
- **Histórico:** payload mantém `system + ...messages` na ordem original (teste assegura 4/4 mensagens com roles/conteúdo intactos).
- **Memória/banco de dados:** nenhum arquivo tocado.
- **Mensagens sem intenção climática:** `resolveWeatherContext` retorna `""` → `buildSystemPrompt` sem o 2º bloco → prompt idêntico ao da Fase 3 (testado: sem "DADOS METEOROLÓGICOS" no system prompt e com as restrições antigas presentes).
- `.env`, `package.json`, dependências: inalterados. Sem commits criados.

---

## 11. Limitações conhecidas

1. **Detector baseado em regex** — cobre padrões previsíveis do português, mas não entende semântica: uma formulação fora das famílias conhecidas (ex.: "ta um sol de raiar" sem marcadores) pode não ativar. Falsos negativos são preferíveis a falsos positivos.
2. **Cidades fora do escopo fora de contexto geográfico** não são detectadas ("Chuva em Recife?" com preposição casa; "Como está Recife?" sem preposição não) — nesse caso o comportamento padrão é responder sem bloco meteorológico.
3. **"graus" no `STRONG_RE`** pode ativar em contexto não climático muito específico ("que horas são? 360 graus" → raro) — aceito como trade-off documentado.
4. **`WEATHER_THROTTLE`** (duas perguntas meteorológicas em menos de 60s sem cache válido) vira bloco "indisponíveis" em vez de dado — comportamento seguro, mas o usuário pode ver "clima não pôde ser consultado" nessa janela.
5. **Cidade padrão Maracanaú** só quando a intenção climática é clara — se o usuário estiver em Pacatuba e perguntar "vai chover hoje?", receberá dados de Maracanaú por padrão (é o comportamento autorizado; nenhuma localização é presumida).
6. **Dados do Open-Meteo são modelo meteorológico** (grid ≠ coordenada exata, `current` em passos de 15min) — disclaimer já presente no bloco.
7. Sem function calling (adiado) — a injeção é por prompt, não por ferramenta estruturada.

---

## 12. Exemplos de perguntas que o J.A.R.V.I.S. agora consegue responder

Com dados reais do Open-Meteo injetados no Gemini (via cache do serviço):

1. "Como está o clima em Maracanaú?"
2. "Qual a temperatura em Fortaleza?"
3. "Vai chover hoje em Pacatuba?"
4. "Qual a previsão para amanhã?" *(padrão Maracanaú)*
5. "Como estará o tempo nos próximos dias?"
6. "Está fazendo calor em Maracanaú?"
7. "Qual a sensação térmica em Fortaleza?"
8. "Qual a chance de chuva em Pacatuba?"
9. "Como estará o clima nas próximas horas?"
10. "Compare a previsão das três cidades"
11. "Qual a temperatura em São Paulo?" → responde **claramente que a integração ainda não atende aquela localização** (sem inventar, sem substituir por Maracanaú)

E continua respondendo normalmente, **sem** ativar o serviço: "Quanto tempo demora para aprender Java?", "Que horas são?", "Me ajuda a montar um plano de estudos".

---

**Fim do relatório — Etapa B concluída. Aguardando avaliação e autorização. Fase 4.2 não foi iniciada.**
