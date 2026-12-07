# Relatório — Fase 4.3 · Expansão do Sistema de Notícias (Leitura de Matérias)

**Data:** 08/11/2026 · **Status:** CONCLUÍDA (implementado e testado; validação visual interativa pendente — ver Seção 10)

---

## 1. Auditoria (anterior a qualquer modificação)

Antes de escrever código, foram examinados:

- **Skills** de `.opencode/skills/` (phas­ed-workflow, security-privacy, react-engineering, testing, performance, ollama-integration, etc.) — em particular a exigência de inspeção primeiro, aprovação por fase, validação e relatório de handoff.
- **Docs/relatórios das Fases 4.1 e 4.2** (`docs/RELATORIO-FASE4.2.md`, `docs/RELATORIO-FASE4.1-ETAPA-C.md`, `docs/PLANEJAMENTO-FASE4.2-NOTICIAS.md`) — padrões de relatório, smoke SSR temporário, contrato de `/api/news`.
- **Sistema de notícias existente:** `services/news.js`, `services/rssParser.js`, `routes/news.js`, `hooks/useNews.js`, `newsModel.js`, `LeftSidebar.jsx` (card do Information Center) — para **não reimplementar** nada da Fase 4.2 (RSS, cache, filtros, dedup intactos).
- **Modelo de dados** dos itens (`buildItem`), identidade visual (C:\Users\fonse\OneDrive\Documentos\PROJETO-IA\jarvis\client\src\components\ArticleReader\ — ciano + laranja, mono, overlay) e **estado do Git** (branch `main`, único commit `87b69c5`, working tree com ~45 arquivos alterados/não rastreados pré-existentes das Fases 3/4.1/4.2).
- **Testes existentes:** 215 backend / 36 frontend antes desta fase.

Conclusões da auditoria que moldaram a solução: o RSS traz resumo, não corpo completo (portanto era necessário buscar o conteúdo); não havia roteador no projeto (portanto overlay, não página nova); não havia sanitização de HTML (portanto blocos estruturados, nunca `dangerouslySetInnerHTML`).

## 2. Arquitetura

| Camada | Decisão |
|---|---|
| **Frontend — apresentação** | Overlay de leitura em tela cheia `ArticleReader` gerenciado por estado (`readingItem`) no `App`, passado como prop `overlay` do `CommandCenter` — **sem roteador, sem nova dependência**. `key={readingItem.id}` remonta o leitor por matéria. |
| **Frontend — clique** | Título no card vira `<a>` com `onClick` + `preventDefault` → `onOpenArticle(item)`; modificadores (Ctrl/Cmd/Shift/Alt) preservam nova aba. Marcador `↗` vira link externo explícito (`target="_blank" rel="noopener noreferrer"`) quando há handler; sem handler, comportamento original 100% preservado. |
| **Frontend — dados** | `useArticle(url)` → `getArticle()` em `services/api.js` → `GET /api/news/article`. Cancelamento por `AbortController`, `reload()` para retry, sem `setState` síncrono no efeito (regra `oxlint react/set-state-in-effect`). |
| **Frontend — view-model** | `articleModel.js` (puro, sem React/DOM): `cleanLine`, `fmtReadingTime`, `validateBlocks`, `buildArticleView` — última barreira de sanitização no cliente. |
| **Backend** | Novo handler `handleArticle` em `routes/news.js` + dispatch em `server.js`; serviço dedicado `services/article.js` (extração, segurança, cache). Reutiliza `news.js` (`findFeedItemByUrl`, `collapseWs`, `readLimitedBody`) e o bloco `news` do `config.js`. |

## 3. Funcionalidades implementadas

1. **Clique no título → leitor interno** (não abre nova aba; modificadores mantêm o comportamento nativo).
2. **Página de leitura completa:** título, descrição/deck, imagem de destaque (com placeholder se falhar), fonte, data/hora formatada (`America/Fortaleza`), autor (quando a fonte informa), categoria (chip), tempo de leitura estimado, origem (`conteúdo do feed` / `página original`), corpo em blocos, disclaimer e CTA claro **"Ler matéria completa no site original ↗"**.
3. **Conteúdo em 3 tiers:** (1) corpo do feed (`content:encoded`/Atom) já em cache — sem rede; (2) extração estática da página pública (sem JS); (3) fallback = metadados/trecho do feed com `contentStatus: "none"`.
4. **Estados visuais:** skeleton de carregamento, sucesso, conteúdo limitado (aviso + link), erro (mensagem amigável + retry + link), imagem indisponível (placeholder), nenhum compromete o dashboard.
5. **Acessibilidade:** `role="dialog"` + `aria-modal`, foco no botão Voltar, trap de Tab, Escape fecha, regiões `role="status"` vivas, `aria-label` descritivos em todos os links.
6. **Responsivo:** overlay com header fixo + área rolável; media queries para mobile (botão Voltar sempre visível, tipografia reduzida).

## 4. Arquivos

**Criados:**

| Arquivo | Papel |
|---|---|
| `server/src/services/article.js` | Serviço: `parseArticleUrl`, `assertPublicHost`, `isPrivateAddress`, `stripDangerous`, `extractMeta`, `extractJsonLd`, `selectContentRegion`, `htmlToBlocks`, `bodyTextToBlocks`, `getArticle`, `resetArticleCache`, `ARTICLE_DISCLAIMER` |
| `server/test/article.test.js` | 37 testes (SSRF, redirects, timeout, cache, throttle, tiers, HTML hostil, rota) |
| `client/src/components/ArticleReader/ArticleReader.jsx` | Overlay do leitor (estados, blocos, a11y) |
| `client/src/components/ArticleReader/ArticleReader.css` | Estilos do leitor (identidade futurista escura) |
| `client/src/components/ArticleReader/articleModel.js` | View-model puro |
| `client/src/hooks/useArticle.js` | Estado de carregamento da matéria |
| `client/test/articleModel.test.js` | 19 testes do view-model |
| `docs/RELATORIO-FASE4.3-LEITURA.md` | Este relatório |

**Modificados (aditivamente, sem quebrar nada):**

| Arquivo | Mudança |
|---|---|
| `server/src/services/news.js` | `findFeedItemByUrl`, exports reutilizados (`collapseWs`, `readLimitedBody`), campos `contentHtml`/`author` em `buildItem` |
| `server/src/services/rssParser.js` | Campos aditivos `content` e `author` |
| `server/src/routes/news.js` | `handleArticle` |
| `server/src/server.js` | Dispatch `GET /api/news/article` |
| `server/src/config.js` | 4 chaves no bloco `news` (`articleTimeoutMs`, `articleMaxBytes`, `articleCacheTtlMs`, `articleMaxRedirects`) — **nenhum `.env` novo obrigatório** |
| `client/src/services/api.js` | `getArticle({ url, signal })` |
| `client/src/components/LeftSidebar/LeftSidebar.jsx` + `.css` | Clique no título abre leitor; `↗` explícito; estilo do link |
| `client/src/App.jsx` | Estado `readingItem` + overlay |
| `client/src/components/CommandCenter/CommandCenter.jsx` | Prop `overlay` |
| `README.md` | Linha do novo endpoint, contagens de teste (252/55), estrutura atualizada |

Nada foi removido: RSS, cache, filtros, dedup, chat, Gemini 2.5 Flash, clima, histórico e memória **inalterados**.

## 5. Endpoints

| Rota | Método | Contrato |
|---|---|---|
| `GET /api/news/article?url=<https://…>` | GET | **200** `{ article: { url, title, description, summary, source, author, publishedAt, category, imageUrl, origin: "feed"\|"page", contentStatus: "full"\|"partial"\|"none", truncated, wordCount, blocks: [{type: "p"\|"heading"\|"quote"\|"list"\|"image", …}], disclaimer } }` |
| | | **400** `ARTICLE_BAD_URL` (sem url, não-http, porta não-padrão, credenciais na URL) |
| | | **403** `ARTICLE_BLOCKED` (localhost, IPs privados/link-local, domínios internos) |
| | | **429** `ARTICLE_THROTTLE` (12 req/min em cache miss) |
| | | **502/504** erro da fonte/timeout, com mensagem amigável |

Métodos diferentes → 404; rotas inexistentes → 404; `GET /api/news` continua **200** (regressão zero).

## 6. Estratégia de conteúdo

- **Tier 1 — feed:** se o item já tem corpo completo (`content:encoded`/Atom content) no cache de 15 min da Fase 4.2, ele é servido **sem nenhuma chamada de rede** (origem `"feed"`).
- **Tier 2 — página pública:** senão, busca estática do HTML (sem executar JS), com seleção de região de conteúdo (`selectContentRegion`), meta tags e JSON-LD como apoio (origem `"page"`).
- **Fallback:** indisponível/pagante/timeout → metadados + trecho do feed com `contentStatus: "none"` — **nunca** um resumo apresentado como matéria completa.
- **Tetos:** `FULL_TEXT_MIN=400` chars para `"full"`; `MAX_BLOCKS=300`, `MAX_CHARS=120000`, `MAX_IMAGES=15`, texto por bloco ≤6000 no cliente.
- **Blocs estruturados** (`p|heading|quote|list|image`), nunca HTML cru — sem `dangerouslySetInnerHTML` em lugar nenhum.

## 7. Direitos autorais

- Atribuição **sempre preservada:** fonte, data, autor, URL original e disclaimer fixo (`ARTICLE_DISCLAIMER`) em todos os payloads.
- CTA **"Ler matéria completa no site original ↗"** exibido claramente em todo estado (full, parcial, none e erro).
- Restrição/paywall/indisponibilidade → título + descrição + trecho/resumo permitido + aviso explícito de conteúdo limitado (`NOTICE_TEXT`), sem contornar paywall, autenticação ou login.
- Reprodução integral só quando a fonte expõe o conteúdo publicamente (Tier 1/2); nenhuma tentativa de bypass.

## 8. Segurança

- **Anti-SSRF:** só `http/https`, portas padrão 80/443, sem credenciais na URL; hosts internos bloqueados (`localhost`, `*.local`, `*.internal`, `*.lan`, `*.corp`, `*.home.arpa`, etc.); `isPrivateAddress` fail-closed para IPv4 e IPv6 (inclui mapped, NAT64, 6to4, link-local 169.254.0.0/16).
- **DNS + redirects:** resolução com `dns.lookup(all)` (todo IP do host é validado) e **cada hop de redirect revalidado** (máx. 3) — sem redirect malicioso para destino interno.
- **Timeout 8 s, teto 1,5 MB por página**, leitura cancelável.
- **HTML tratado com segurança:** `stripDangerous` remove `script`/`iframe`/`form`/`on*`/`javascript:`; saída em blocos validados **também no cliente** (`validateBlocks` descarta tipos desconhecidos e URLs não-http(s)) — testado com payload hostil.
- **Sem execução de JS externo**, sem expor dados internos; erros do serviço viram mensagem amigável sem vazar stack/interno.
- **Cache 15 min** + single-flight (evita rajada à fonte) + **rate limit 12/min** em cache miss (HITs livres).
- Nenhuma dependência nova instalada; nenhuma variável `.env` nova obrigatória; credenciais intocadas.

## 9. Testes e resultados

| # | Verificação | Resultado |
|---|---|---|
| 1 | `server: npm test` | **252/252 aprovados, 0 falhas** (era 215; +37 novos em `article.test.js`) |
| 2 | `client: node --test "test/**/*.test.js"` | **55/55 aprovados** (era 36; +19 em `articleModel.test.js`) |
| 3 | `client: npm run lint` (oxlint) | **0 erros, 0 avisos** |
| 4 | `client: npm run build` (vite) | **✓ built** |
| 5 | Smoke SSR temporário (15 cenários; removido depois) | **15/15 aprovados** — skeleton/dialog/voltar; full (título/autor/data/categoria/leitura/blocos/CTA/sem aviso); parcial (aviso+trecho); none (aviso+metadados do card); erro (retry+link); sem URL (erro sem retry); placeholder de imagem; payload hostil (`<script>`/`<iframe>`/`javascript:` → nada renderizado, HTML escapado); sidebar com handler (aria-label do leitor, ↗ explícito); sem handler (nova aba preservada); sem URL (`data-nolink`); skeleton; erro+retry; overlay no CommandCenter; **App completo sem crash**. **1 gap encontrado e corrigido pelo smoke:** o resumo do feed não era renderizado no estado limitado (exigência "resumo quando disponível") — corrigido em `ArticleReader.jsx` (`ar-deck-sum`) e revalidado 15/15. |
| 6 | HTTP real: `GET /api/news` | **200** — 60 itens, 9 fontes, `stale=false` |
| 7 | HTTP real: matéria (Tier 1, The Verge) | **200** `contentStatus=full origin=feed`, autor, data, imagem, disclaimer presentes |
| 8 | HTTP real: matéria (Tier 2, TechCrunch) | **200** `contentStatus=full origin=page`, **44 blocos / 1960 palavras**, autor extraído ("Connie Loizos") |
| 9 | Bloqueios reais | `127.0.0.1`, `localhost`, `192.168.1.1`, `169.254.169.254`, `[::1]` → **403 ARTICLE_BLOCKED**; `ftp:`, `javascript:`, "not-a-url", url vazia → **400 ARTICLE_BAD_URL** |
| 10 | Cache real | 1ª chamada 24 ms → 2ª **1 ms (HIT)** |
| 11 | Throttle real | 14 miss distintos → 12×200, **429, 429**; HIT durante a janela continua **200** |
| 12 | Contrato | url vazia → 400; `POST` → 404; rota inexistente → 404; `/api/news` → 200 |
| 13 | Encerramento | servidor finalizado, **porta 3001 liberada**; temporários de smoke (`.smoke-entry.jsx`, `.smoke-useArticle-stub.js`, `.smoke-vite.config.mjs`, `.smoke-dist/`) **removidos** |

Backend testado com fixtures/fetch falso (offline); as únicas chamadas externas reais foram às fontes RSS públicas via backend para validar os Tiers 1 e 2.

## 10. Validação frontend

**Implementado e validado por teste/SSR/build:** clique com `preventDefault` + modificadores preservados (código + `aria-label` no SSR), abertura do overlay (`key` por matéria), todos os 5 estados visuais, metadados completos, imagens (destaque e de corpo com fallback), conteúdo full/parcial/none, URL inválida, HTML hostil, botão Voltar (foco + Escape), regiões vivas, responsividade (CSS com media queries revisado), ausência de regressões (55/55 + 252/252 + App completo no SSR).

**Pendente de validação manual (sem browser automatizado no ambiente):** clique real e navegação visual no navegador, aparência final dos skeletons/transições, rolagem da matéria longa em mobile, comportamento do trap de foco com teclado, e a confirmação visual de que a identidade (ciano + laranja) está aplicada como esperado. Instruções:

```powershell
npm run dev:server     # terminal 1 (:3001)
npm run dev:client     # terminal 2 (:5173)
```
1. Abra `http://127.0.0.1:5173` → card **Notícias** → clique no **título** de uma matéria → overlay abre com skeleton e depois o conteúdo.
2. Confirme: Voltar (ou Esc) fecha; `↗` abre o site original em nova aba; CTA "Ler matéria completa no site original" presente.
3. Clique com **Ctrl/Cmd** no título → abre em nova aba (comportamento nativo preservado).
4. Reduza a janela <760px → leitor utilizável, header com Voltar fixo.
5. Pare o backend e tente ler → estado de erro com retry + link; dashboard permanece normal.

## 11. Limitações

1. **Sem browser automatizado** — interações e render visual final dependem da Seção 10.
2. **Alguns sites bloqueiam leitura automatizada** (anti-bot) ou exigem JS — nesses casos o fallback `none` + CTA para o original é o comportamento correto, não um bug.
3. **Paywall não é contornado** (por política): a matéria aparece com título/descrição/trecho e link para o site.
4. **Autor nem sempre existe** no feed/página — exibido apenas quando identificado (nada é inventado).
5. **Cache de 15 min por URL:** edições na fonte podem levar até 15 min para refletir.
6. **Rate limit 12/min em cache miss** é intencional (proteção da fonte); HITs não são afetados.
7. **Tempo de leitura é estimativa** (palavras ÷ 200) e não é exibido para menos de 60 palavras.

## Estado do Git

- Branch **`main`**, único commit **`87b69c5 setup commit`** — **nenhum commit foi criado** nesta fase.
- Working tree com as alterações locais **preservadas**: 20 arquivos modificados (pré-existentes das fases anteriores + `README.md`, `App.jsx`, `api.js` atualizados aqui) e 30 entradas não rastreadas (incluindo os novos da Fase 4.3: `server/src/services/article.js`, `server/test/article.test.js`, `client/src/components/ArticleReader/`, `client/src/hooks/useArticle.js`, `client/test/articleModel.test.js`, `docs/`).
- Nenhuma dependência instalada, nenhum `.env` criado/modificado, nenhum arquivo temporário removido que não fosse meu (smoke), nenhuma credencial tocada.
