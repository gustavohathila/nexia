# J.A.R.V.I.S. — Bateria de Avaliação da Fase 2

Data: 30/10/2026 · Máquina: Dell Inspiron 15 3520 (i5-1235U, 8 GB RAM, Intel UHD, Windows)
Ollama v0.40.13 · Node 22.20 · Servidor local em 127.0.0.1:3001

## Protocolo

- 10 casos obrigatórios (Seção 9), mesmas perguntas para todos.
- **Um modelo por vez** (limitação de RAM); sequência: Gemma → qwen 0.8b →
  qwen 2b → qwen 4b → OpenRouter simulado.
- Caminho medido: requisição real ao backend J.A.R.V.I.S. (inclui system
  prompt, constraints e roteador) — exceto o "OpenRouter simulado", que usa o
  mock sem rede (nenhuma chamada externa real foi feita em toda a fase).
- Métricas: TTFT, tempo total, tokens, tok/s (reportados pelo Ollama), RAM
  livre antes/depois de cada caso. CPU: medição indisponível nesta execução
  (contador do Windows inacessível) — marcado como **não executado**.
- Reproduzir: `node eval/run.mjs --model <tag> --label <nome>` (servidor rodando).

## F. Desempenho (médias dos 10 casos, 0 erros em todos)

| Modelo | TTFT médio | Total médio | Tokens/s | Tokens totais | RAM livre (faixa observada) |
|---|---|---|---|---|---|
| **gemma4:e2b-it-q4_K_M** | 11,4 s* | 24,1 s | **12,0** | 1441 | 0,6–1,3 GB |
| qwen3.5:0.8b | 6,0 s | 25,7 s | 9,0 | 1664 | 0,3–1,0 GB |
| qwen3.5:2b | 12,2 s | 39,4 s | 6,0 | 1703 | 0,8–1,3 GB |
| qwen3.5:4b | 18,5 s | 55,7 s | 4,0 | 1615 | 0,3–1,1 GB |
| OpenRouter simulado | 12 ms† | 55 ms† | n/a | 215 | n/a |

\* Inclui 2 recargas do modelo após timeout do `keep_alive` de 5 min (casos 1 e 10
com TTFT 37 s e 21 s); TTFT quente ficou em **6–7 s**.
† Simulação local: não representa latência real do OpenRouter.

**CPU:** não executado (falha na coleta do contador — ver "Problemas pendentes").

Leitura: o Gemma E2B foi o **mais rápido em geração** (12 tok/s, +33% vs.
qwen 0.8b) com qualidade visivelmente superior; TTFT quente competitivo.
qwen 4b é 3× mais lento — inviável para conversação neste hardware.

## G. Qualidade (avaliação qualitativa das respostas)

Critérios: precisão factual · coerência · respeito a instruções/números ·
naturalidade em pt-BR · clareza · uso de histórico.

| Caso | gemma4-e2b | qwen 0.8b | qwen 2b | qwen 4b | OpenRouter simulado |
|---|---|---|---|---|---|
| 1. Energia solar | ✅ correto e conciso | ❌ **alucinou** (descreveu fotossíntese/clorofila) | ✅ correto | ✅ correto | n/a (mock) |
| 2. Streaming | ✅ correto | ✅ correto | ✅ correto | ✅ correto | n/a |
| 3. Rotina 4 h/semana | ✅ preservou "por semana" e **pediu esclarecimentos** (não inventou horários) | ✅ preservou, mas resposta genérica | ✅ preservou | ✅ preservou, pediu restrições | n/a |
| 4. "Olá, JARVIS" | ✅ natural e curto: "E aí. Como posso te ajudar hoje?" (10 tok) | ⚠️ formal/robótico ("Como seu assistente pessoal…") | ✅ ok | ✅ ok | n/a |
| 5. 30 min livres | ✅ respeitou 30 min | ⚠️ longa | ✅ ok | ✅ ok | n/a |
| 6. Ciclos 25+5 em 2 h | ✅ **4 ciclos** (com conferência do backend) | ❌ **erre:** "28 ciclos" (cálculo incoerente) | ✅ 4 ciclos | ✅ 4 ciclos, detalhou 80/40 min | n/a |
| 7. RAM vs armazenamento | ✅ | ✅ | ✅ | ✅ | n/a |
| 8. Como agir sem saber | ✅ admitiria incerteza | ❌ **não entendeu** a pergunta meta | ✅ | ✅ | n/a |
| 9. Informações contraditórias | ✅ **surfou o conflito** (2 h domingo vs 4 h/semana) e perguntou, sem inventar dias | ⚠️ médio | ⚠️ médio | ✅ bom | n/a |
| 10. Continuação c/ histórico | ✅ citou corretamente o pedido anterior (4 ciclos) | ⚠️ | ⚠️ | ✅ | n/a |

### Nota por critério (ordem: gemma / qwen0.8 / qwen2 / qwen4)

| Critério | Nota (0–5) |
|---|---|
| Precisão factual | **5** / 2 / 4 / 4 |
| Coerência | **5** / 2 / 4 / 4 |
| Respeito a números/restrições | **5** / 2 / 4 / 5 |
| Naturalidade em pt-BR | **5** / 3 / 4 / 4 |
| Clareza | **5** / 3 / 4 / 5 |
| Uso correto do histórico | **5** / 3 / 3 / 4 |

**Conclusão:** o `gemma4:e2b-it-q4_K_M` foi o único sem nenhuma falha nos 10
casos — resolveu os problemas da Fase 1 (alucinação do 0.8b no caso 1, cálculo
errado no caso 6) e é o mais rápido em geração. É o modelo recomendado como
padrão desta fase (já configurado).

## Validações executadas

| Verificação | Resultado |
|---|---|
| Testes automatizados (`cd server && npm test`) | **33/33 passando** |
| 9 mocks do OpenRouter (normal, streaming, timeout, 429, 500, conexão, vazio, malformado, cancelamento) | ✅ sem rede, sem credenciais |
| Roteador: 8 cenários da tabela da Seção 6 | ✅ |
| Nenhuma chamada externa real (teste automatizado dedicado) | ✅ |
| Streaming NDJSON regressão (start/delta/done) | ✅ verificado via curl |
| Histórico preservado (caso 10 + `MAX_CONTEXT_MESSAGES=24` inalterado) | ✅ |
| Frontend: nenhum arquivo `client/` modificado | ✅ `git status` limpo em client/ |
| Modelos Qwen preservados | ✅ `ollama list` |
| Segredos em logs/erros (busca por padrões de chave) | ✅ nenhum |

## Problemas pendentes

1. **CPU não medido** — contador `% Processor Time` indisponível nesta
   execução; medido apenas o load via `Win32_Processor` não foi consolidado.
   Reexecutar `eval/run.mjs` com a correção para obter a coluna de CPU.
2. **RAM muito disputada** — com Brave/VS Code abertos a bateria rodou com
   0,3–1,0 GB livres; números válidos, mas com pagefile ativo. Para medição
   ideal, fechar outros programas.
3. **TTFT com `keep_alive=5m`** — entre rodadas longas o modelo é descarregado
   e o próximo TTFT sobe para 20–37 s. Aumentar `keep_alive` (ex.: `15m`)
   reduz isso ao custo de RAM retida — decisão reversível em `config.js`.
4. **Adaptador OpenRouter não validado contra a API real** (por regra da fase).
   O primeiro uso real dependerá de autorização e de verificação da doc oficial
   naquele momento.
5. Casos 9/10 dependem de interpretação — a nota "média" dos Qwen menores
   reflete limite de tamanho, não erro grave.
