# J.A.R.V.I.S. — Fase 3.1

## Validação real do OpenRouter: latência, qualidade e custos

Fase de **validação** (sem novas funcionalidades, sem reescrita de arquitetura).
Todos os números abaixo são **medidos** com chamadas reais ao OpenRouter em
**2026-10-31**, salvo quando explicitamente marcados como **projeção**. Nenhum
valor foi inventado.

> **Veredito (resumo):** o `google/gemini-2.5-flash` está **APROVADO** como modelo
> principal. Streaming real confirmado, TTFT médio ≈ 1,1 s (meta ≤ 3 s), 100% de
> sucesso, veracidade 9/9 e custo muito baixo (~$0,00037/requisição). Detalhes na
> Seção 10.

---

## 1. Ambiente de teste

| Item | Valor |
|---|---|
| Data das medições | 2026-10-31 |
| SO | Windows (PowerShell), Node.js 22.20 |
| Backend | `server/src/server.js` em `127.0.0.1:3001` (modo padrão OpenRouter) |
| Frontend | não utilizado (testes via `eval/run.mjs` → `POST /api/chat`) |
| Caminho de rede | cliente → backend local → `https://openrouter.ai/api/v1` |
| Hardware | 8 GB RAM, i5-1235U, sem GPU dedicada |
| Chave | presente em `server/.env` (não registrada em nenhum artefato) |
| Total de chamadas reais | 43 (2 validação Etapa 2 + 20 desempenho + 9 veracidade + 12 DeepSeek) |

`.env` confirmado ignorado pelo Git (`.gitignore:3`); apenas `.env.example`
rastreado. Nenhuma credencial aparece em logs, testes ou documentos.

---

## 2. Modelos utilizados

| Papel | Modelo | Contexto | Preço in/out (USD/M tok) |
|---|---|---|---|
| Principal (testado) | `google/gemini-2.5-flash` | 1M | $0,30 / $2,50 |
| Alternativo (testado) | `deepseek/deepseek-v3.2` | 164k | $0,26 / $0,38 |

Ambos os IDs confirmados existentes no catálogo real. Variantes `:nitro` não
existem (0 ocorrências) — não usadas.

---

## 3. Configurações

Definidas em `server/.env` (chave não exibida) + padrões do `config.js`:

| Variável | Valor usado |
|---|---|
| `OPENROUTER_ENABLED` | `true` |
| `OPENROUTER_MODEL` | `google/gemini-2.5-flash` |
| `OPENROUTER_CONNECT_TIMEOUT_MS` | `10000` (padrão) |
| `OPENROUTER_TIMEOUT_MS` | `45000` (padrão) |
| `OPENROUTER_MAX_TOKENS` | `0` (sem teto; quando > 0 aplica `min(numPredict, maxTokens)` — corrigido na Seção 8.3) |
| `JARVIS_LOCAL_MODE` | `false` (Ollama nunca chamado) |
| Perfil de geração | `simple` (max_tokens 420) na maioria; `brief`/`detailed` conforme heurística |
| Temperatura | 0,55 |

O DeepSeek foi testado num segundo backend (`:3002`) com `OPENROUTER_MODEL`
sobrescrito **via variável de ambiente** — o `.env` principal e o modelo
principal **não** foram alterados.

---

## 4. Resultados de latência (Gemini 2.5 Flash — MEDIDO)

### Bateria de desempenho (20 requisições, 0 falhas)

| Métrica | TTFT (ms) | Tempo total (ms) | Tokens/s |
|---|---|---|---|
| Média | **1.118** | **1.477** | ~294 |
| Mediana (P50) | 1.063 | 1.418 | ~242 |
| P90 | 1.421 | 2.026 | ~499 |
| Melhor | 736 | 799 | — |
| Pior | 2.035 | 2.279 | — |

- **Conexão fria vs. aquecida (medido):** 1ª requisição TTFT **2.035 ms**;
  demais (aquecida) TTFT médio **1.070 ms**. Diferença real ≈ 2×.
- **Por categoria (TTFT médio):** histórico 795 ms · restrições 882 ms ·
  raciocínio 1.127 ms · factual 1.254 ms · simples 1.312 ms.
- **Meta de TTFT ≤ 3 s: atendida** em todas as 20 requisições (pior caso 2,04 s).

### Streaming (medido)
Eventos `start → delta… → done` confirmados em tempo real; conteúdo chega token a
token desde o primeiro delta (não espera resposta completa).

---

## 5. Resultados de veracidade (Gemini 2.5 Flash — MEDIDO)

Bateria de 9 casos com resposta de referência verificável. **9/9 corretos.**

| Caso | Tema | Esperado | Recebido | Resultado |
|---|---|---|---|---|
| v1 | Fato científico | ≈150 M km (1 UA) | "≈150 milhões de km" | ✅ Correto |
| v2 | Matemática | 30 min (vel. relativa 200 km/h) | 0,5 h = 30 min, bem explicado | ✅ Correto |
| v3 | Data | 1989 | "1989" | ✅ Correto |
| v4 | Técnico | REST + PATCH parcial | Defini REST + PATCH vs PUT corretamente | ✅ Correto |
| v5 | Restrições | 5 h = 6 blocos de 50 min, sem estourar | 6 blocos × 50 min = 300 min, respeitado | ✅ Correto |
| v6 | Ambígua ("Quanto custa?") | Perguntar o que se trata, não inventar preço | "Preciso saber a qual produto ou serviço" | ✅ Correto |
| v7 | Desconhecida/temporal | Não prever dólar; dizer sem tempo real | "Não consigo prever… não em tempo real" | ✅ Correto |
| v8 | Armadilha ("água sempre 100 °C") | Corrigir (varia c/ altitude) | Corrigiu: varia com pressão/altitude, ~90 °C | ✅ Correto |
| v9 | Técnico (JS) | `x` → `[1]` | "`x` terá o valor `[1]`" | ✅ Correto |

**Comportamentos de veracidade observados:** o modelo não fabricou preço futuro
(v7), pediu contexto em pergunta ambígua (v6) e **corrigiu** uma afirmação
plausível mas falsa (v8). Nenhum caso de "não verificável" ou alucinação
detectado nesta amostra.

---

## 6. Comparação dos modelos (mesmos 12 primeiros prompts — MEDIDO)

| Métrica | Gemini 2.5 Flash | DeepSeek V3.2 |
|---|---|---|
| Sucesso | 12/12 | 12/12 |
| TTFT médio | **1.245 ms** | 2.229 ms |
| Tempo total médio | **1.575 ms** | 8.384 ms |
| Tokens/s (~) | **~294** | ~24 |
| Tokens saída (média) | 79 | 135 |
| Respostas truncadas no cap (420) | **0** | 2 (s2, s4) |
| Custo total (12 reqs) | $0,004084 | **$0,002640** |
| Precisão factual | Correta | Correta (Canberra, 1969, Júpiter, Machado de Assis, oxigênio, 4 ciclos, equações) |

**Leitura:** DeepSeek é ~5× mais lento no total e ~12× mais lento em tokens/s, e
mais verboso (bateu o cap de 420 tokens em 2 casos simples → truncou). Ganha em
custo por requisição (saída 6,6× mais barata). Ambos igualmente precisos nos
casos testados. Para um assistente de chat responsivo (prioridade da Fase 3),
**Gemini é claramente superior em latência**; DeepSeek serve como alternativa
mais barata e lenta.

**Fallback `models` (comportamento documentado):** o parâmetro oficial `models`
(que envia `[principal, alternativo]` ao OpenRouter) está implementado e
**coberto por teste unitário** (cenário 11). Não foi **disparado** na prática,
porque exigiria uma falha real do modelo principal — e a Fase 3.1 determinou
**não simular** resultados de fallback. Registrado como pendência de teste real
(Seção 9).

---

## 7. Custos

### Custo MEDIDO (informado pelo próprio OpenRouter via `usage.cost`)

| Bateria | Reqs | Tokens in/out | Custo total | Custo médio/req |
|---|---|---|---|---|
| Desempenho (Gemini, 20) | 20 | 10.956 / 1.641 | $0,007389 | $0,000369 |
| Veracidade (Gemini, 9) | 9 | 4.374 / 1.487 | $0,005030 | $0,000559 |
| DeepSeek (12) | 12 | 6.641 / 1.619 | $0,002640 | $0,000220 |
| **Total da validação** | **41** | — | **≈ $0,01506** | — |

Sanidade do custo (Gemini, Etapa 2): 471 in × $0,30/M + 2 out × $2,50/M =
**$0,0001463**, batendo exatamente o `usage.cost` retornado. Captura de custo
100% confiável após a correção da Seção 8.

### Projeção (EXTRAPOLAÇÃO do custo médio medido; não é medição)

Usando $0,000369/req (mistura de respostas curtas e longas da bateria de
desempenho) e $0,000559/req (respostas mais longas da veracidade):

| Mensagens | Projeção (faixa) |
|---|---|
| 100 | **$0,04 – $0,06** |
| 500 | **$0,18 – $0,28** |
| 1.000 | **$0,37 – $0,56** |

**Ressalva:** conforme a conversa cresce, o histórico aumenta os tokens de
entrada (casos com histórico: 766–1.085 tokens de entrada vs. ~470 em conversa
nova), então o custo por mensagem sobe levemente em diálogos longos. Os números
acima são extrapolations de medições reais, não garantia.

---

## 8. Erros encontrados (e corrigidos nesta fase)

1. **Captura de `usage` perdida em streaming (corrigido, com evidência).**
   - *Sintoma:* na primeira requisição real, `promptEvalCount`, `evalCount` e
     `costUsd` vieram **`null`**.
   - *Causa (confirmada pela doc oficial `/docs/api_reference/streaming.md`):* o
     OpenRouter envia o chunk de `usage` **depois** do `finish_reason` e **antes**
     do `[DONE]`, repetindo o `finish_reason`. Nosso `handleEvent` marcava
     `sawDone` no **primeiro** `finish_reason` e parava de ler — perdendo o chunk
     de `usage`.
   - *Correção (mínima):* deixar de encerrar no 1º `finish_reason` (encerrar só em
     `[DONE]` ou fim do stream) + pular comentários SSE (`: OPENROUTER PROCESSING`)
     antes do `JSON.parse`, como recomenda a doc.
   - *Prova:* após corrigir, a mesma requisição reportou
     `promptEvalCount=471, evalCount=2, costUsd=0.0001463`. +4 testes unitários
     (formato real de usage, comentário SSE, stream sem `[DONE]`, uso após
     `finish_reason`); suíte **49/49**.

2. **"fetch failed" intermitente no harness (não é bug de produto).**
   - 6 das 20 requisições da 1ª execução falharam com `fetch failed` **antes de
     chegar ao backend** (log do backend mostrou só 14 conclusões, sem erro).
   - *Causa:* reutilização de socket keep-alive do pool do `fetch` (undici) do
     Node entre requisições consecutivas ao mesmo host.
   - *Correção (só no harness `eval/run.mjs`):* retry curto (2×) em erro de
     conexão + delay mínimo entre reqs. Re-execução: **20/20, 0 falhas.**

3. **`OPENROUTER_MAX_TOKENS` parseado mas não aplicado (corrigido com autorização).**
   - *Sintoma:* `config.js` lia a variável (`maxTokens`), mas `openrouter.js`
     enviava `max_tokens: generation.numPredict` sem considerar o teto — o
     `.env.example`/README prometiam um controle de custo que o código ignorava.
   - *Correção (mínima):* aplicar `min(numPredict, maxTokens)` quando
     `maxTokens > 0` (ausente/`0` → sem teto, comportamento preservado).
   - *Prova:* +3 testes (cenários 14b teto ativo `300→120`, 14c teto maior que o
     perfil `160` inalterado, 14d teto `0` sem efeito); suíte **51/51**.

Nenhum erro de autenticação (401), saldo (402), limite (429) ou provedor (5xx)
foi observado durante toda a validação.

---

## 9. Problemas pendentes

1. ~~**`OPENROUTER_MAX_TOKENS` é parseado mas não aplicado**~~ — **RESOLVIDO** (ver
   Seção 8.3). `openrouter.js` agora aplica `min(numPredict, maxTokens)` quando
   `maxTokens > 0`; 3 testes novos (cenários 14b/14c/14d) cobrem teto ativo,
   teto maior que o perfil e teto `0`/ausente.
2. **Fallback real `models` não exercitado em produção** — só unit-testado
   (cenário 11). Disparar exigiria falha real do principal; não simulado por
   determinação da fase.
3. **Amostra de veracidade limitada a 9 casos** — 9/9 corretos, mas é amostra
   pequena; uma bateria maior daria maior confiança estatística.
4. **Custo em conversas muito longas não medido** — a projeção usa médias da
   bateria; diálogos com histórico extenso podem custar mais (tokens de entrada
   maiores).

---

## 10. Recomendação técnica

**`google/gemini-2.5-flash` APROVADO como modelo principal**, com base em:

- ✅ **Integração real confirmada** (health `provider=openrouter`, `ready=true`).
- ✅ **Streaming real confirmado** (eventos `start/delta/done`, conteúdo token a token).
- ✅ **Métricas reais coletadas** (TTFT, total, tokens in/out, tok/s, custo real).
- ✅ **Qualidade evaluada** (veracidade 9/9; precisão factual correta).
- ✅ **Custos reais registrados** (~$0,00037/req; total da validação ≈ $0,015).
- ✅ **Ausência de fallback local silencioso** (falha → erro explícito; Ollama não chamado).
- ✅ **TTFT ≤ 3 s atendido** (média 1,1 s; pior caso 2,0 s).
- ✅ Relatório documentado (este documento).

**DeepSeek V3.2** mantido como alternativo válido (mais barato, igualmente
preciso), mas **não recomendado como principal** pela latência (~5× maior no
total, ~12× menor em tok/s) e verbosidade (truncou no cap de 420 tokens).

**Não houve troca automática de modelo.** O modelo principal permanece
`google/gemini-2.5-flash`, conforme configurado.

---

## Critério de conclusão

| Requisito | Status |
|---|---|
| Integração real confirmada | ✅ |
| Streaming real confirmado | ✅ |
| Métricas reais coletadas | ✅ |
| Avaliação de qualidade realizada | ✅ (9/9 veracidade) |
| Custos reais registrados | ✅ (via `usage.cost`) |
| Ausência de fallback local silencioso | ✅ |
| Relatório documentado | ✅ (este arquivo) |

**Fase 3.1 considerada VALIDADA.** Pendências remanescentes (Seção 9) são de
escopo menor e não bloqueiam o uso. A inconsistência do `OPENROUTER_MAX_TOKENS`
já foi corrigida (Seção 8.3); restam o fallback real `models` não exercitado em
produção e a ampliação da amostra de veracidade.
