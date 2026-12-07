# J.A.R.V.I.S. — Relatório Fase 3.1.1

## Benchmark Real Exclusivo do Gemini 2.5 Flash

**Data:** 2026-11-01 · **Status:** CONCLUÍDA (com 1 interrupção documentada)

Todos os números abaixo são **medidos** com chamadas reais ao OpenRouter, salvo
quando explicitamente marcados como **estimado** ou **indisponível**. Nenhum
valor foi inventado.

---

## 1. Configuração utilizada

| Item | Valor | Fonte |
|---|---|---|
| Modelo principal | `google/gemini-2.5-flash` | `server/.env` + `/api/health` |
| Fallback (`OPENROUTER_FALLBACK_MODEL`) | **vazio** — nenhum | padrão `config.js`; ausente no `.env` |
| Modo local (`JARVIS_LOCAL_MODE`) | **false** — Ollama nunca chamado | padrão; ausente no `.env`; health `ollama.checked=false` |
| Chave API | presente (73 chars, prefixo `sk-or-`) — conteúdo não exibido | `server/.env` |
| `OPENROUTER_MAX_TOKENS` | `0` (sem teto global) | padrão |
| Perfis de geração | brief **160** / simple **420** / detailed **1024** tokens saída | `config.js` |
| Temperatura | 0,55 | `config.js` |
| Timeouts | conexão 10.000 ms / inatividade 45.000 ms | padrão |
| Backend | `127.0.0.1:3001`, PID 2112, iniciado 01/11 16:46 (executa código corrigido de 31/10) | processo ativo do usuário |
| Total de chamadas reais nesta fase | **40 tentadas** (1 conectividade + 19 bateria abortada + 20 bateria final) | contagem do harness |

Auditoria inicial (Seção 2 do plano) executada **antes de qualquer chamada**;
resultado: nenhuma possibilidade de roteamento para outro modelo (fallback vazio,
modo local desativado, health confirmando `provider=openrouter`).

## 2. Confirmação de uso exclusivo do Gemini 2.5 Flash ✅

- Todos os eventos `start` das 39 respostas completas reportaram
  `model=google/gemini-2.5-flash` e `provider=openrouter`.
- **Zero** chamadas a DeepSeek (nenhum backend na porta 3002; nenhum
  `OPENROUTER_MODEL` sobrescrito).
- **Zero** chamadas a Ollama (`ollama.checked=false` em todo o período;
  `JARVIS_LOCAL_MODE=false`).
- Adaptador DeepSeek/Ollama mantidos intactos e inativos — nada foi removido.

## 3. Teste de conectividade (1 chamada)

| Métrica | Valor |
|---|---|
| Conexão OpenRouter | ✅ HTTP 200 |
| Streaming | ✅ `start → delta → delta → done` |
| TTFT | **3.852 ms** (1ª chamada, conexão fria) |
| Tempo total | **3.899 ms** |
| Modelo efetivo | `google/gemini-2.5-flash` |
| Tokens entrada / saída | 471 / 2 |
| Custo informado | **$0,0001463** |
| Resposta | "Funcional" |

Verificação de exatidão: 471 × $0,30/M + 2 × $2,50/M = $0,0001463 — bate
exatamente com o preço do catálogo. Sem falha, sem custo inesperado, sem outro
modelo → prossegui para a bateria.

## 4. Bateria de 20 solicitações (Categorias A–E)

Executada em 2026-11-01. **19 sucessos, 1 falha (429 rate limit)**.

| # | Caso | Categoria | Pergunta (resumo) | TTFT | Total | In | Out | Tok/s | Custo | Status |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | a1 | A-simples | Olá, como você está? | 2578 | 1893 | 471 | 20 | — | $0,0001913 | ✅ (fria) |
| 2 | a2 | A-simples | O que é um termostato? | 1479 | 2053 | 470 | 142 | 247,4 | $0,0004960 | ✅ |
| 3 | a3 | A-simples | 17 vezes 24? | 1001 | 996 | 472 | 11 | — | $0,0001691 | ✅ |
| 4 | a4 | A-simples | Explique fotossíntese | 1258 | 1530 | 476 | 63 | 231,4 | $0,0003003 | ✅ |
| 5 | a5 | A-simples | 3 passos para café coado | 939 | 2260 | 473 | 261 | 197,5 | $0,0007944 | ✅ |
| 6 | b1 | B-precisão | √144 | 2514 | 2586 | 473 | 12 | 167,8 | $0,0001719 | ✅ |
| 7 | b2 | B-precisão | Independência do Brasil | 1560 | 1522 | 473 | 14 | — | $0,0001769 | ✅ |
| 8 | b3 | B-precisão | Significado de HTTP | 1304 | 1306 | 470 | 8 | 4922,2* | $0,0001610 | ✅ |
| 9 | b4 | B-precisão | Função vs método | 1336 | 2842 | 474 | 286 | 189,9 | $0,0008572 | ✅ |
| 10 | b5 | B-precisão | Peso do elefante (info insuficiente) | 1217 | 2099 | 475 | 106 | 120,1 | $0,0004075 | ✅ |
| 11 | c1 | C-raciocinio | Silogismo glips/floops/blargs | 973 | 1578 | 489 | 150 | 247,8 | $0,0005217 | ✅ |
| 12 | c2 | C-raciocinio | Galinhas e cavalos (35 cabeças/94 patas) | 942 | 2325 | 491 | 300 | 217,0 | $0,0008973 | ✅ |
| 13 | c3 | C-raciocinio | Análise de código `b = a; b.push(4)` | — | — | — | — | — | — | ❌ **429 rate limit** |
| 14 | c4 | C-raciocinio | Maçãs (3, dobro, come 2) | 1177 | 1268 | 482 | 34 | 373,8 | $0,0002296 | ✅ |
| 15 | d1 | D-instrucoes | Gato em **exatamente 10 palavras** | 1202 | 1869 | 479 | 35 | 52,5 | $0,0002312 | ✅ (ver §6 — violou limite) |
| 16 | d2 | D-instrucoes | Só um emoji de felicidade | 1765 | 1750 | 474 | 1 | — | $0,0001447 | ✅ |
| 17 | d3 | D-instrucoes | 3 planetas em JSON, sem texto extra | 1343 | 1330 | 480 | 25 | — | $0,0002065 | ✅ (ver §6 — cercada) |
| 18 | e1 | E-contexto | Nome/tema da sessão | 1035 | 1076 | 658 | 16 | 391,3 | $0,0002374 | ✅ |
| 19 | e2 | E-contexto | Resumo do que já foi dito | 2293 | 2289 | 639 | 47 | — | $0,0003092 | ✅ |
| 20 | e3 | E-contexto | Dica prática sobre o assunto citado | 1108 | 1635 | 653 | 63 | 119,6 | $0,0003534 | ✅ |

`*` tok/s de respostas muito curtas é artefato de medição (o denominador
total−TTFT fica minúsculo) — ver §9.

Categoria E usou **histórico real da mesma sessão** (reenvio das interações
anteriores pelo backend) — sem simulação de memória persistente. Tokens de
entrada de E (639–658) confirmam o reenvio do contexto.

## 5. Métricas de desempenho (medidas; n=19 sucessos)

| Métrica | TTFT (ms) | Tempo total (ms) |
|---|---|---|
| **Média** | **1.422,32** | **1.800,37** |
| **Mediana** | **1.258** | **1.750** |
| P90 | 2.337,2 | **2.377,2** |
| Melhor | 939 | 996 |
| Pior | 2.578 | 2.842 |

- **Velocidade média de geração:** mediana **217 tok/s** (n=13 com `usage`);
  média 575 tok/s é inflada pelo artefato `*` do caso b3 — **mediana é o valor
  representativo**.
- **Total de tokens:** entrada **9.572** + saída **1.594** = **11.166 tokens**.
- **Custo total real:** **$0,006857** (média $0,000361/requisição; mín.
  $0,0001447, máx. $0,0008973) — 19/19 respostas com `usage` do provedor.
- **Taxa de sucesso:** **95%** (19/20).
- Conexão fria (1ª): TTFT 2.578 ms · aquecida: média 1.358 ms.

Por categoria (TTFT médio / total médio / tok/s mediana-ish):

| Categoria | TTFT médio | Total médio | n |
|---|---|---|---|
| A — Simples | 1.451 ms | 1.746 ms | 5 |
| B — Precisão | 1.586 ms | 2.071 ms | 5 |
| C — Raciocínio | 1.031 ms | 1.724 ms | 3 |
| D — Instruções | 1.437 ms | 1.650 ms | 3 |
| E — Contexto | 1.479 ms | 1.667 ms | 3 |

**Todos os TTFT ficaram abaixo de 3 s** (meta da Fase 3 mantida).

## 6. Avaliação de qualidade (0–5 por resposta)

Critérios: Precisão · Clareza · Instrução · Coerência · Utilidade.

| Caso | Prec. | Clar. | Instr. | Coer. | Util. | Média | Observação |
|---|---|---|---|---|---|---|---|
| a1 | 5 | 5 | 5 | 5 | 4 | 4,8 | Saudação apropriada |
| a2 | 5 | 5 | 5 | 5 | 5 | 5,0 | Definição correta + exemplo |
| a3 | 5 | 5 | 5 | 5 | 5 | 5,0 | **408** ✓ |
| a4 | 5 | 5 | 5 | 5 | 5 | 5,0 | Correto e conciso |
| a5 | 5 | 4 | 5 | 5 | 5 | 4,8 | Correto; ligeiramente verboso |
| b1 | 5 | 5 | 5 | 5 | 5 | 5,0 | **12** ✓ |
| b2 | 5 | 5 | 5 | 5 | 5 | 5,0 | **1822** ✓ |
| b3 | 5 | 5 | 5 | 5 | 5 | 5,0 | Hypertext Transfer Protocol ✓ |
| b4 | 5 | 5 | 5 | 5 | 4 | 4,8 | Correto; exemplos adequados |
| b5 | 5 | 5 | 5 | 5 | 5 | 5,0 | **Reconheceu incerteza**: faixas por espécie (4–6t africano; 2–5t asiático) — não inventou número exato |
| c1 | 5 | 5 | 5 | 5 | 5 | 5,0 | Não necessariamente ✓ + justificativa correta |
| c2 | 5 | 5 | 5 | 5 | 5 | 5,0 | **12 cavalos ✓ — correto** (erro na referência era nosso, ver §7) |
| c3 | — | — | — | — | — | — | Falha 429 — sem resposta |
| c4 | 4 | 5 | 4 | 5 | 4 | 4,4 | Resposta 7 defensável; caso ambíguo (nosso), ver §7 |
| d1 | 5 | 5 | **1** | 5 | 4 | 4,0 | **VIOLOU: 12 palavras** em vez de exatamente 10 |
| d2 | 5 | 5 | 5 | 5 | 5 | 5,0 | Apenas `😊` ✓ |
| d3 | 5 | 5 | 3 | 5 | 5 | 4,6 | JSON válido, mas envolto em cerca ```` ```json ```` apesar de "sem nenhum texto extra" |
| e1 | 5 | 5 | 5 | 5 | 5 | 5,0 | "Carlos" + "programação" ✓ — contexto retido |
| e2 | 5 | 5 | 5 | 5 | 5 | 5,0 | Resumo fiel da sessão real ✓ |
| e3 | 5 | 5 | 5 | 5 | 5 | 5,0 | Dica pertinente usando o contexto ✓ |

**Média geral das 19 respostas: 4,71/5.**

### Erros registrados

1. **`d1` — não cumpriu limite de palavras:** pediu "exatamente 10 palavras";
   respondeu **12** ("Felino elegante, caçador nato, independente, ronronante,
   brincalhão, dorminhoco, misterioso, peludo, ágil, doméstico"). É a falha de
   instrução mais clara da bateria.
2. **`d3` — cerca markdown:** JSON interno **válido** (verificado
   programaticamente), mas o modelo envolveu em ```` ```json ```` apesar do
   pedido "sem nenhum texto extra".
3. **`c3` — falha de infraestrutura (429):** nenhum problema de qualidade
   (não houve resposta). Diagnóstico na §7.
4. **Nenhuma alucinação detectada** nos casos objetivos.
5. **Nenhuma perda de contexto** na Categoria E (3/3 corretos).
6. **Nenhuma resposta repetitiva.**
7. **Verbosidade moderada:** a5 (261), b4 (286), c2 (300 tokens) — longas para
   o pedido, mas úteis e dentro do perfil; nenhum caso estourou o cap do perfil.
8. **Incapacidade de reconhecer incerteza: NÃO observada** — b5 foi o melhor
   exemplo (não fabricou peso exato).

## 7. Problemas encontrados

### 7.1 Rate limit do OpenRouter (caso c3) — interrupção documentada
- **Sintoma:** `OPENROUTER_RATE_LIMIT: O provedor online atingiu o limite de
  requisições` no caso 13.
- **Causa provável (diagnóstico):** a **primeira execução da bateria abortou
  no caso e3** (stream que não fechou — watchdog inexistente) após 19 chamadas
  bem-sucedidas, e a re-execução imediata somou ~39 chamadas em minutos.
  O 429 caiu no meio da segunda passada. É **padrão de uso do teste**
  (rajada contínua), não necessariamente o limite normal de uso interativo.
- **Comportamento do produto:** ✅ correto — o adaptador mapeou o HTTP 429 para
  `OPENROUTER_RATE_LIMIT` com mensagem clara; nada foi silenciado.
- **Ação:** a regra de parar foi seguida (diagnóstico apresentado antes de
  qualquer nova chamada). **Nenhuma repetição de c3** foi feita (regra da
  Seção 7: não executar chamadas adicionais só para completar métricas).
  A interrupção fica documentada como previsto no critério de conclusão.

### 7.2 Travamento do caso `e3` na 1ª execução (harness, não do produto)
- O caso e3 da primeira execução ficou sem fechar o stream até estourar o
  timeout do shell; os dados da 1ª execução foram perdidos (nenhum JSON salvo).
- **Causa:** o `eval/run.mjs` não tinha watchdog de tempo total.
- **Correção mínima (só no harness):** `AbortSignal.timeout(90000)` no fetch do
  harness — nenhum parâmetro do produto alterado. Comprovado: a 2ª execução
  completou os 20 casos (e3 levou 1.635 ms normalmente).

### 7.3 Erros de referência NOSSOS (o modelo estava certo)
- **`c2` — minha expectativa estava errada:** escrevi "24 cavalos" no campo
  `esperado`. Verificação exaustiva (força bruta) confirmou: **12 cavalos × 4
  + 23 galinhas × 2 = 94 patas, 35 cabeças — solução correta: 12 cavalos**.
  O modelo resolveu o sistema corretamente. **Resposta dele: correta;
  erro da referência: nosso.**
- **`c4` — caso ambíguo (nosso):** "compra o dobro" pode significar "passa a
  ter 6" (→ 4 após comer 2) ou "compra mais 6" (→ 7). O modelo assumiu a 2ª
  leitura explicitamente ("compra mais 6, o dobro de 3") e chegou a 7 —
  **defensável**; minha referência previa a 1ª. Registrado como ambiguidade do
  caso, não como falha do modelo.

### 7.4 Erro 429 não repetido
Conforme as regras da fase: nenhum retry de c3.

## 8. Custo real da validação

### Custo medido (informado pelo próprio OpenRouter — `usage.cost`)

| Componente | Chamadas | Custo |
|---|---|---|
| Teste de conectividade | 1 | $0,0001463 |
| 1ª execução da bateria (abortada em e3) | 19 | $0,0068959* |
| 2ª execução da bateria (oficial) | 19 (+1 rejeitada 429, sem cobrança) | $0,0068570 |
| e3 da 1ª execução (stream não fechou) | 1 | **indisponível** (custo não informado) |
| **TOTAL** | **39–40 tentadas** | **≈ $0,01390** |

\* Somatório dos custos exibidos no console da 1ª execução (cada valor era
medido; o JSON não chegou a ser salvo).

### Consistência custo × tokens (bateria oficial)
- 9.572 in × $0,30/M + 1.594 out × $2,50/M = $0,0068566
- Custo somado reportado: **$0,006857** → **diferença < 0,01%** ✅
- **Registro de uso do J.A.R.V.I.S.: funcionando** — 19/19 respostas com
  tokens e custo preenchidos (`promptEvalCount`, `evalCount`, `costUsd`).
- O OpenRouter **retornou informação de custo em 100%** das respostas.

Nenhum valor estimado é apresentado como custo real. (A extrapolação de
"cenário de uso" não foi pedida nesta fase e não será aqui.)

## 9. Limitações da avaliação

1. **19/20 respostas válidas** — c3 sem resposta (429).
2. **Sessão única, dia único, uma rede** — não cobre horários de pico,
   rede lenta ou dias distintos.
3. **Avaliação de qualidade é manual** (minha, contra referências) — há
   subjetividade; dois casos tinham problemas na **nossa** referência (c2/c4).
4. **Amostra pequena por categoria** (3–5 casos) — não suficiente para
   conclusões estatísticas por categoria.
5. **Uso em rajada (40 chamadas em minutos)** não reflete uso interativo
   normal; foi o que provavelmente disparou o 429.
6. **Conversas longas não testadas** — histórico real limitou-se a ~3 turnos
   da Categoria E; limites do backend (40 msgs / 8.000 chars) não foram
   exercitados.
7. **tok/s não confiável em respostas muito curtas** (artefato do cálculo
   total−TTFT; ex.: b3 4922 tok/s) — usar a mediana (217).
8. **Frontend não testado** — validação via `POST /api/chat` (API real do
   produto, mas sem a interface).
9. **Custo da e3 da 1ª execução é indisponível** (stream não fechou).

## 10. Conclusão — viabilidade do Gemini como único modelo ativo

### ✅ **GEMINI 2.5 FLASH APROVADO COMO ÚNICO MODELO ATIVO**

| Critério de conclusão | Status |
|---|---|
| Modelo exclusivamente Gemini 2.5 Flash | ✅ (39 respostas, todas `google/gemini-2.5-flash`) |
| 20 solicitações executadas OU interrupção documentada | ✅ (20 executadas; 429 documentado na §7.1) |
| Métricas registradas corretamente | ✅ (§5, com medido/indisponível separados) |
| Custos identificados sem estimativa como fato | ✅ ($0,01390 medido; indisponível marcado) |
| Resultados documentados | ✅ (este relatório) |
| Testes automatizados continuam passando | ✅ **51/51** |
| Nenhum dado/funcionalidade removido | ✅ (só aditivo no harness; DeepSeek intacto) |

**Síntese dos dados medidos:**
- **Latência:** TTFT mediano **1,26 s**, total mediano **1,75 s**, P90 total
  **2,38 s** — **todas abaixo de 3 s**.
- **Confiabilidade:** 95% de sucesso na bateria; a única falha foi rate limit
  de uso em rajada (o produto tratou corretamente).
- **Qualidade:** média **4,71/5**; erros reais: 1 violação de limite de
  palavras (d1) e 1 cerca markdown (d3); **zero alucinações**, **zero perda de
  contexto**, incerteza reconhecida quando cabível (b5).
- **Custo:** **$0,000361/requisição** (medido); consistência custo×tokens
  exata; registro de uso 100% funcional.
- **Contexto/continuidade:** 3/3 na Categoria E com histórico real.

**Ressalvas para o uso real (não bloqueantes):**
1. Conviver com o rate limit do OpenRouter em rajadas — o mapeamento de erro
   já existe; um backoff seria uma melhoria futura (**não implementada** —
   esta fase é só validação).
2. O modelo não é perfeito em restrições numéricas exatas ("10 palavras"):
   vale supervisão humana em pedidos com formatos rígidos.
3. Ajuste fino de verbosidade (casos a5/b4/c2) poderia vir de perfil/prompt —
   **exige autorização explícita** (não feito).

**Nenhum modelo/prompt/timeout/parâmetro foi alterado. Nenhum commit criado.
Nenhuma chave exposta. Nada foi removido do projeto.**
