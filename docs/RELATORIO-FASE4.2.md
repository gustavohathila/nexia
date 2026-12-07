# Relatório — Fase 4.2 · Sistema de Notícias Inteligentes

**Data:** 08/11/2026 · **Status:** CONCLUÍDA (Etapa A auditada como CONCLUÍDA; B e C validados, corrigido 1 gap de acessibilidade)

---

## 1. Resumo da auditoria

A auditoria inicial examinou documentação (README, `docs/PLANEJAMENTO-FASE4.2-NOTICIAS.md`, relatórios das Fases 3, 3.1, 4.1), as 12 skills em `.opencode/skills/`, o estado do Git, e o código real de backend e frontend — **antes de qualquer modificação**.

Resultado: as **três etapas (A, B e C) já estavam integralmente implementadas** no working tree (arquivos não commitados de uma execução anterior que não gerou relatório). A auditoria **não se baseou na existência dos arquivos**: cada funcionalidade foi verificada por teste automatizado, chamada HTTP real, chamada real ao Gemini e smoke SSR.

Único gap encontrado e corregido: o card de notícias não possuía a **região viva `role="status"/aria-live`** exigida pelo plano §9 (o painel climático principal já tinha; o card não). Corrigido em `LeftSidebar.jsx` e validado.

## 2. Classificação da Etapa A

**CONCLUÍDA.**

## 3. Evidências da classificação (Etapa A)

| Requisito da Etapa | Evidência | Resultado |
|---|---|---|
| Consumo via RSS | `server/src/services/rssParser.js` (parser tolerante RSS 2.0/Atom, zero deps) + `services/news.js` (GET identificado, timeout 5 s, teto 1,5 MB) | **9/9 fontes retornaram 200 com itens em chamada HTTP real** (Ars Technica, TechCrunch, The Verge, Google AI Blog, Stack Overflow Blog, BleepingComputer, Krebs, Olhar Digital, Canaltech) |
| Interpretação/organização | `normalizeItems`/`buildItem`: texto puro (HTML/entidades removidos), título ≤300, excerpt ≤180 ou `null`, URL só http(s), `publishedAt` validado (`null` sem inventar), `ageHours`, classificação por relevância (security→ai→dev) | Testes `news.test.js` (37) + inspeção do payload real |
| Cache | `Map` por fonte com TTL 15 min + single-flight + throttle 60 s + stale-if-error + pool de concorrência 4 | **2ª chamada real: HIT em 400 ms sem tocar na rede**; testes de contador de `fetchImpl` verdes |
| Filtragem por relevância | `category` (all/tech/ai/dev/security) + `q` accent-insensitive com bordas de palavra + `limit` 1–50 | Reais: `category=security&limit=5` → 5 itens; `q=gemini` → 1; `q=security` → 4; `q=HACK` → 1 (case-insensitive) |
| Deduplicação | guid por fonte → URL normalizada (utm_*/fragmento/barra final) → título+dia; prioridade da fonte preservada; tetos 15/fonte, 60 total | 37 testes dedicados (guid, URL, título+dia, prioridade, tetos, ordenação com nulls no fim) |
| Endpoint | `GET /api/news` em `routes/news.js` + dispatch em `server.js` | **200** com contrato completo (items/sources/counts/stale/disclaimer/fetchedAt/timezone); **400** NEWS_BAD_PARAM (categoria inválida, limit 99, q 101 chars); `NEWS_DISABLED`/throttle/timeout testados |
| Configuração | Bloco `news` em `config.js` (8 variáveis `NEWS_*`, todas com padrão seguro — nenhum `.env` novo obrigatório) | Teste "config: bloco news com padrões seguros" verde |
| Testes | `news.test.js` (37) + `rssParser.test.js` (10) | **47/47 verdes** dentro dos 215 do backend |

## 4. Cenário escolhido

**CENÁRIO 1 — ETAPA A CONCLUÍDA** (auditada com evidências, não pela existência de arquivos).

Conforme a regra, A foi preservada sem reimplementation; B e C foram executados/validados integralmente na mesma execução. Como B e C **também já existiam** e passaram em todas as validações, não houve reescrita — apenas validação completa, o gap de acessibilidade da Etapa C, e a documentação final.

## 5. Etapas executadas

- **Etapa A:** auditoria completa (código + testes + HTTP real) — **preservada, nada reimplementado**.
- **Etapa B:** validação integral — 28 testes de `newsIntent`, 15 testes de bloco/contexto em `chat.test.js`, retrocompatibilidade do prompt em `quality.test.js`, **2 chamadas reais ao Gemini** (com e sem intenção).
- **Etapa C:** validação integral + **correção do gap de acessibilidade** (região viva) + 37 cenários SSR.

## 6. Funcionalidades implementadas ou corrigidas

**Corrigido nesta execução:**
1. **Região viva de acessibilidade no card de notícias** (`LeftSidebar.jsx`): `<p className="sr-only" role="status" aria-live="polite">` em todos os estados (carregando, erro sem dados, sucesso, atualizando), espelhando o painel climático — exigência do plano §9 que estava ausente.
2. **README desatualizado** (pré-existente, não da Fase 4.2): tabela da API sem `/api/weather` e `/api/news`, contagem de testes "45" (real: 215), estrutura do projeto sem as Fases 4.1/4.2.

**Validados como já implementados (sem alteração):** tudo da Etapa A (RSS, parser, cache, filtros, dedup, endpoint), tudo da Etapa B (detector de intenção, bloco determinístico, injeção no prompt com 1 única chamada) e tudo da Etapa C (hook, cliente HTTP, card, CSS, estados, atualização automática).

## 7. Arquivos criados e modificados

| Arquivo | Ação |
|---|---|
| `client/src/components/LeftSidebar/LeftSidebar.jsx` | **Modificado** — região `role="status"/aria-live` em NewsMini (3 branches de retorno) |
| `README.md` | **Modificado** — linhas de API (`/api/weather`, `/api/news`), contagens de teste (215/36), estrutura do projeto |
| `docs/RELATORIO-FASE4.2.md` | **Criado** — este relatório |

Arquivos de A, B e C **não foram tocados** (já funcionais): `config.js`, `server.js`, `routes/news.js`, `services/news.js`, `services/rssParser.js`, `services/newsIntent.js`, `routes/chat.js`, `prompts.js`, `api.js`, `hooks/useNews.js`, `newsModel.js`, `LeftSidebar.css`, todos os testes. Smoke temporários (`.smoke-news.jsx`, `.smoke-a11y.jsx`, `.smoke-dist/`) foram **removidos** após o uso.

## 8. Testes e resultados

| # | Verificação | Resultado |
|---|---|---|
| 1 | `server: npm test` | **215/215 aprovados, 0 falhas** (era 125 na Fase 4.1; +90 de notícias) |
| 2 | `client: node --test "test/**/*.test.js"` | **36/36 aprovados** (14 clima + 22 notícias) |
| 3 | `client: npm run lint` (oxlint) | **0 erros, 0 avisos** |
| 4 | `client: npm run build` | **✓ built** |
| 5 | Smoke SSR temporário: card + sidebar + App completo | **37/37 aprovados** (sucesso 5 itens/link/fonte/relativo/aria-label, skeleton, erro com retry, erro com dados, stale, refresh, fontes caídas, sem data, vazio, badge vivo, regressão do clima, App completo) |
| 6 | Smoke SSR acessibilidade (após correção) | **12/12 aprovados** — `role="status"` + texto não vazio nos 4 estados |
| 7 | `GET /api/news` real | **200** — 9/9 fontes OK, 60 itens no pool, 20 retornados, contrato completo |
| 8 | Cache real (2ª chamada) | **HIT em 400 ms** sem fetch upstream |
| 9 | Filtros reais | `category=security`→5, `q=gemini`→1, `q=security`→4, `q=HACK`→1, `ai&limit=3`→3 |
| 10 | Validação reais | 400 em categoria inválida, limit 99, q 101 chars (código `NEWS_BAD_PARAM`) |
| 11 | Chat com intenção de notícias (Gemini real) | **1 chamada**, custo $0,00032, TTFT 978 ms — resposta em pt-BR citando **Canaltech, The Verge e Olhar Digital com a data de 08/11/2026**, fundamentada nos itens do feed |
| 12 | Chat sem intenção (Gemini real) | **1 chamada**, 588 prompt tokens (vs 2265 com bloco) — bloco **não** injetado, chat intacto |
| 13 | Regressão | Meteorológico (31+29), histórico, memória, chat, OpenRouter, roteador: **todos verdes** nos 215 |

**Não inventado:** itens 11–12 são chamadas reais ao OpenRouter/Gemini 2.5 Flash (único modelo ativo, confirmado nos logs `model=google/gemini-2.5-flash`). Itens 7–10 são HTTP real ao backend local com feeds públicos. Os demais são testes automatizados executados.

## 9. Problemas encontrados

1. **Gap de acessibilidade (corrigido):** card de notícias sem região `role="status"/aria-live` (plano §9). Corrigido e validado.
2. **README desatualizado (corrigido):** tabela da API e contagens de teste defasadas desde as Fases 4.1/4.2.
3. **`q=segurança` retorna 0 itens quando o pool é majoritariamente em inglês:** não é bug — o matcher é accent-insensitive e por palavra inteira (`q=security` acha 4; `q=banana` acha 0; teste dedicado "busca q accent-insensitive" verde). Limitação de idioma dos títulos (aceita no plano §10.15: sem tradução).
4. **`fresh=1` em rajada serve cache expirado como `stale` em vez de 429** quando há cache anterior: comportamento documentado no plano §5.3 (throttle → 429 só sem cache; testado).
5. **Sem browser automatizado no ambiente:** atualização automática de 15 min, `visibilitychange` e cliques foram validados por revisão de código + testes do hook + SSR (mesma limitação registrada na Fase 4.1).

## 10. Funcionalidades pendentes

Nenhuma pendente dentro do escopo das Etapas A, B e C. Fora do escopo (Etapa D do plano, exige autorização explícita):
- Resumo por IA sob demanda com cache; filtros/categorias na UI; banda principal de notícias; fontes da 2ª leva; perfil de geração `detailed` para listas de notícia (`generation.js` intocado — decisão §13.7).

## 11. Estado final do Git

- Branch `main`, **nenhum commit criado** (apenas o `setup commit` original).
- Working tree com as mesmas alterações locais pré-existentes das Fases 3/4.1/4.2 preservadas; minha contribuição está contida em `README.md` (já modificado), `LeftSidebar.jsx` (diretório não rastreado) e o novo `docs/RELATORIO-FASE4.2.md`.
- Nenhum `.env`, credencial, banco, histórico ou dependência alterado. `package.json` intocado. Servidor de teste encerrado (porta 3001 liberada). Arquivos temporários de smoke removidos.

## 12. Próximo passo recomendado

Avaliar este relatório e, se aprovado, autorizar a **Etapa D** (resumo por IA sob demanda, filtros na UI, banda principal de notícias, 2ª leva de fontes) — hoje a Fase 4.2 está operacional: `GET /api/news` no dashboard e no chat, Gemini 2.5 Flash como único modelo.

---

**DECLARAÇÃO EXPLÍCITA:** A já estava concluída (auditada com evidências) e B+C foram executados/validados nesta execução, com correção pontual de acessibilidade em C e documentação final. Nenhuma etapa foi reimplementada; nenhum avance prematuro; nenhum commit.
