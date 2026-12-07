# Fase 6 — Agenda interna local (substitui a integração Google)

> **Status:** implementada, testada e documentada. **100% offline** — nenhum
> serviço externo, nenhuma credencial, nenhuma sincronização. A antiga
> integração Gmail + Google Calendar (Fase 5: OAuth/PKCE, DPAPI, rotas
> `/api/google`, componentes `Google/`) foi **removida por completo**.

## 1. Resumo

| Item | Resultado |
|---|---|
| Persistência | SQLite local via **`node:sqlite` nativo** (zero dependências novas) |
| Banco | `%LOCALAPPDATA%\JARVIS\agenda.db` (fora do repositório/OneDrive) |
| Fuso | `America/Fortaleza` fixo — datas `YYYY-MM-DD` + horas `HH:MM`, sem passar por UTC |
| Modelo | Gemini 2.5 Flash via OpenRouter, **sem tool calling** — padrão determinístico |
| Escritas | Sempre com confirmação humana (card de uso único, TTL 5 min, parâmetros congelados no backend) |
| Testes | **Backend 392/392** · **Frontend 83/83** · lint (oxlint) limpo · `vite build` OK |

## 2. Arquitetura

```
Texto do usuário
      │
      ▼
chat.js ──► detectIntent (agendaIntent.js) ── regex determinístico
      │            │
      │   ┌────────┴─────────┐
      │   leitura            escrita
      │   ▼                  ▼
      │ agendaRead         resolveWrite ──► store.js (valida, NUNCA escreve)
      │ (store, filtros)        │
      │   │                     ▼
      │   │              pending.js ── cria registro pendente (params congelados)
      │   ▼                     │
      └──► bloco p/ system prompt ◄── bloco "operação pendente"
                │
                ▼
        Gemini 2.5 Flash (NDJSON: start → agenda_op → delta → done)
                │
                ▼
        Card de confirmação no chat (OperationCard)
                │ confirm (id) ▼
        POST /api/agenda/pending/:id/confirm
                │ beginExecution (uso único) ▼
        executor.js ──► store.js ──► SQLite (único ponto de escrita)
```

Princípios:

- **O modelo nunca executa SQL** nem escolhe parâmetros de escrita. Ele só
  redige a resposta; a escrita nasce do detector determinístico do backend.
- **`POST /api/agenda/operations` valida e cria o pendente — nunca escreve.**
  A única rota que altera o banco é `…/confirm` (e o executor por ela chamado).
- **Conteúdo externo é dado, nunca instrução** (regras anti-injection no bloco
  de contexto).

## 3. Módulos

### Backend (`server/src/`)

| Arquivo | Papel |
|---|---|
| `services/timezone.js` | Fuso fixo: `dayISO`, `dayLabel`, `addDaysISO`, `weekStartISO`, `monthStartISO/End`, `addMinutesLocal`, `toLocalOffset` — todo cálculo de data é local, nunca `Date` UTC |
| `services/pending.js` | Motor genérico de confirmações (o mesmo usado pelo clima/notícias): cria/begin/complete/fail/cancel/sweep, id `^[A-Za-z0-9_-]{1,256}$`, erros `OPERATION_NOT_FOUND`/`EXPIRED`/`CONSUMED`/`ALREADY_RUNNING` |
| `services/agenda/db.js` | Abertura do SQLite (`node:sqlite`), `SCHEMA` (tabela `events`), `query`/`run` **somente com parâmetros posicionais** (nunca string montada) |
| `services/agenda/store.js` | Validação, CRUD, `findConflicts` (sobreposição), `agendaStats`, `listEvents` (filtros SQL + busca `q` com acento/caixa via `normalizeSearch`) |
| `services/agenda/agendaIntent.js` | Detector determinístico: `resolveWindow` (hoje/amanhã/esta semana/próximos N dias/mês, **mês por nome**, **"dia 17" sem mês só em leitura**, datas inválidas rejeitadas), `extractTime` ("às 14 horas", "no final da tarde"), `extractDurationMinutes`, `extractProperNoun` (termo próprio tipo FEPROTEC), verbos de criação/edição/exclusão, `extractStatus/Category/Priority`, `detectAgendaIntent` |
| `services/agenda/agendaContext.js` | Blocos para o system prompt: `READ_RULES`/`OP_RULES`, `buildReadBlock`, `buildPendingBlock`, `buildMissingBlock` (pergunta ao usuário quando falta dado), `buildAmbiguousBlock` (não inventa), `agendaRead`, `resolveWrite` |
| `services/agenda/executor.js` | Registro `ACTIONS` (`agenda.create_event`, `agenda.update_event`, `agenda.delete_event`, `agenda.set_status`) + `executeOperation` — único caminho de escrita |
| `services/agenda/seed.js` | `seedDemoEvents()` + `DEMO_EVENTS` (4 eventos fictícios FEPROTEC nov/2026): idempotente, só CRUD de `store.js`, nunca duplica nem toca em eventos existentes — ver seção 13 |
| `routes/agenda.js` | Rotas REST + `startSweeper` (expira pendentes vencidos) |
| `config.js` | Bloco `agenda: {enabled, dbFile, pendingTtlMs, timezone}` (env `AGENDA_*`) |
| `chat.js` / `services/prompts.js` / `server.js` | Emite `agenda_op`, injeta `agendaBlock` no prompt, despacha `/api/agenda`; `server.js` roda o seed de demonstração na inicialização (quando `AGENDA_ENABLED=true`) |

### Frontend (`client/src/`)

| Arquivo | Papel |
|---|---|
| `components/Agenda/agendaModel.js` | View-models puros: `opState/canConfirm/detailRows/expiresInLabel`, datas sem deslocamento UTC (`parseIsoDay/shortDay/dayTitle/addDays/todayIso`), `eventTimeLabel/eventState/sortChronological/groupByDay/dayMarker/agendaCounts/upcomingEvents/eventsOfDay`, `monthCells/monthTitle` |
| `services/agendaEvents.js` | Cliente HTTP da API da agenda + evento `jarvis:agenda-changed` |
| `hooks/useAgenda.js` | Estado dos eventos (lista, carregamento, erro, recarga automática após operações) |
| `components/Copilot/OperationCard.jsx` | Card de confirmação (6 estados: pending, done, cancelled, expired, failed, running) |
| `components/LeftSidebar/` | `AgendaWidget` — calendário mensal com marcadores visuais (atrasado > pendente > concluído), próximo dia com compromisso, contagens |
| `useChat.js`, `api.js`, `MessageItem.jsx`, `CopilotChat.jsx`, `App.jsx` | Integração `agenda_op` → card → confirm/cancel |

## 4. Modelo de dados

Tabela `events` (SQLite, WAL):

| Coluna | Tipo | Observação |
|---|---|---|
| `id` | TEXT PK | ID único gerado no backend |
| `title` | TEXT NOT NULL | obrigatório |
| `description` | TEXT | opcional |
| `day` | TEXT `YYYY-MM-DD` | **string local**, nunca epoch/UTC |
| `startTime` / `endTime` | TEXT `HH:MM` ou NULL | NULL = dia inteiro |
| `location`, `category`, `priority`, `status` | TEXT | prioridade `alta/media/baixa`, status `pendente/concluido` |
| `done` | INTEGER 0/1 | derivado/explicitado por `set_status` |
| `createdAt` / `updatedAt` | INTEGER | epoch ms (apenas instantes, sem semântica de dia) |

Regras de data:

- `day` nasce do detector em **America/Fortaleza** e é gravado literalmente.
- Exibição usa `dayLabel` (`dd/mm/aaaa`) — o deslocamento UTC de 3 h nunca
  muda o dia.
- Conflito = mesmo `day` + intervalos sobrepostos (`startTime`/`endTime`).

## 5. Fluxo de confirmação (segurança)

1. Usuário digita "criar reunião amanhã às 14h".
2. `detectAgendaIntent` reconhece a escrita e monta `params` **no backend**.
3. `POST /api/agenda/operations` **valida** (título, dia, horários, conflito) e
   cria o registro pendente — **nenhuma linha é escrita em `events`**.
4. Stream emite `agenda_op` (antes do primeiro `delta`) com a visão pública
   (`publicView`: id, action, title, details, status, createdAt, expiresAt —
   **nunca `params`**).
5. Usuário clica **Confirmar** → `POST /api/agenda/pending/:id/confirm`.
6. `beginExecution` garante **uso único** (409 `OPERATION_CONSUMED` /
   `ALREADY_RUNNING`), o corpo do cliente é **ignorado** (valem os params
   congelados) e `executeOperation` grava no SQLite.
7. Estado final (`done`/`failed`) é emitido; o card sai de `pending`.
8. TTL de 5 min (`AGENDA_PENDING_TTL_MS`): expira sozinho (sweeper) ou é
   rejeitado com 409 `OPERATION_EXPIRED`.

Cancelar é sempre possível enquanto `pending` e nunca escreve.

## 6. Interação com o Gemini

- **Sem function calling / tool use.** O backend monta um bloco
  determinístico no system prompt (`agendaBlock`):
  - `AGENDA_BLOCK` com regras de leitura + estatísticas do dia;
  - `AGENDA_OPERATION` com os detalhes da operação pendente (o modelo só
    confirma verbalmente — a execução é humana);
  - `AGENDA_MISSING` (falta dado → o modelo pergunta, não inventa);
  - `AGENDA_AMBIGUOUS` (data/hora ambígua → pergunta);
  - `AGENDA_DISABLED` / `AGENDA_FAILURE` quando aplicável.
- Evento NDJSON `agenda_op` é disparado pelo backend (não pelo modelo).
- O modelo vê **títulos/detalhes como dado**, com regra explícita de
  anti-injection; ele nunca gera SQL, caminho de arquivo ou parâmetro de escrita.

## 7. Armazenamento e backup

- **Local:** `%LOCALAPPDATA%\JARVIS\agenda.db` (mais `_wal`/`_shm` durante o
  uso). Fora do repositório e do OneDrive — não é sincronizado nem versionado.
- **Trocar o caminho:** `AGENDA_DB_FILE` no `server/.env`.
- **Backup:** pare o backend e copie o `agenda.db` (arquivo único, portável).
- **Restaurar:** coloque o arquivo de volta com o backend parado.
- O banco é criado automaticamente na primeira execução (`CREATE TABLE IF NOT
  EXISTS`).

## 8. Variáveis de ambiente

| Variável | Padrão | Descrição |
|---|---|---|
| `AGENDA_ENABLED` | `true` | Liga/desliga a agenda |
| `AGENDA_DB_FILE` | `%LOCALAPPDATA%\JARVIS\agenda.db` | Caminho do SQLite |
| `AGENDA_PENDING_TTL_MS` | `300000` | Validade do card de confirmação |
| `AGENDA_TIMEZONE` | `America/Fortaleza` | Fuso das datas/horas |

Nenhuma outra variável é necessária — sem chaves, sem URLs, sem OAuth.

## 9. Rotas

| Método | Rota | Escrita? |
|---|---|---|
| GET | `/api/agenda/status` | não |
| GET | `/api/agenda/stats` | não |
| GET | `/api/agenda/events?from=&to=&q=&category=&status=&limit=` | não |
| GET | `/api/agenda/events/:id` | não |
| POST | `/api/agenda/operations` | **não** (só valida + pendente) |
| GET | `/api/agenda/pending` · `/api/agenda/pending/:id` | não |
| POST | `/api/agenda/pending/:id/confirm` | **SIM — única** |
| POST | `/api/agenda/pending/:id/cancel` | não |

## 10. Testes

Backend (`cd server && npm test`) — **392/392**:

| Arquivo | Testes | Cobre |
|---|---|---|
| `agendaStore.test.js` | 36 | CRUD, validação, conflitos, filtros, busca acento-insensível, stats, datas |
| `agendaIntent.test.js` | 48 | janelas ("hoje/amanhã/daqui a três dias"), **dia sem mês, mês por nome, datas inválidas**, horas ("às 14 horas"/"final da tarde"), duração, verbos, status/categoria/prioridade, ambiguidade, **as 7 perguntas-exemplo** |
| `agendaContext.test.js` | 19 | blocos do prompt, leituras, lookup, resolução de escrita, anti-injeção |
| `agendaRoutes.test.js` | 15 | REST: validação 400/404, pendente, confirm (uso único/TTL), cancel, disabled |
| `agendaChat.test.js` | 8 | `agenda_op` no stream, system prompt, nada escrito antes da confirmação, **pergunta FEPROTEC no chat** |
| `agendaSeed.test.js` | 14 | **seed: 4 eventos exatos, idempotência ×2, não-interferência, persistência, as 7 perguntas com dados reais, dia 18 separado, fuso** |
| demais (11 arquivos) | 252 | OpenRouter, roteador, veracidade, .env, clima, notícias, leitor — **regressão zero** |

Frontend (`cd client && node --test "test/**/*.test.js"`) — **83/83**:

| Arquivo | Testes |
|---|---|
| `agendaModel.test.js` | 28 (estados do card, datas sem shift UTC, ordenação, calendário mensal, **exibição dos 4 eventos FEPROTEC**) |
| `articleModel` + `newsModel` + `weatherModel` | 55 (sem regressão) |

`npm run lint` (oxlint): **limpo**. `npm run build` (vite): **OK**
(aviso pré-existente de chunk > 500 kB, não relacionado).

## 11. Problemas encontrados e corrigidos

1. **`extractLabeled` (agendaIntent.js):** a alternância de rótulos
   `(label1|label2)` sem agrupamento deslocava o grupo de captura — `m[1]`
   retornava o rótulo no lugar do valor. Corrigido com `(?:${label})`.
2. **Código morto:** `discardSecondOperation` em `agendaContext.js` nunca era
   chamado (junto com o import de `cancelPending`) — removido.
3. **Busca com acento:** `LIKE` do SQLite não dobra acentos ("reunião" ≠
   "reuniao"). `listEvents` passou a filtrar `q` em JS com `normalizeSearch`
   (NFD + minúsculas), mantendo filtros SQL e ordenação no banco.
4. **Asserções de teste** (3) escritas erradas na primeira versão do
   `agendaModel.test.js`: `opState` sem relógio fixo, ordem de
   `sortChronological` (dia primeiro) e contagem de células nulas do
   calendário — corrigidas no teste, sem tocar na implementação.
5. **`resolveWindow("este mês")`** gerava `to: "2026-11-31"` (dia inexistente)
   → `listEvents` lançava → bloco `[AGENDA INDISPONÍVEL]`. Agora usa
   `monthEndISO` (dia real). O teste que asseria o valor bugado foi corrigido.
6. **"dia 17" sem mês nunca resolvia** (o regex exigia o mês) e **meses com
   nome ("de novembro") não viravam janela** — ambos passaram a resolver
   **apenas em leituras** (`opts.bareDay`/`opts.monthByName`): escritas
   continuam exigindo data explícita, sem mudança no fluxo de criação.
7. **Perguntas sem substantivo conhecido** ("horários da FEPROTEC?",
   "quando termina…", "livre no dia 17?") retornavam `null` → o modelo
   responderia **sem ler o SQLite**. O detector ganhou gatilhos de leitura
   (cues "quando/livre/horário/termina…", "dia N", termo próprio via
   `extractProperNoun` com stoplist p/ clima e notícias) e busca por termo
   sem período varre **todos** os eventos (não só "próximos 7 dias").
8. **`effectiveEnd` sempre `null`:** `rowToEvent` passava a linha snake_case
   para `effectiveEnd()`, que lia `startTime` camelCase — o horário final
   sumia dos blocos de leitura do chat (impossível responder "quando
   termina?"). Corrigido o mapeamento; conflitos e frontend já funcionavam
   por outro caminho.
9. **Testes dependentes de data** (2): `agendaStore` (overdue com relógio
   real) e `agendaChat` (evento fixo em 11/11 perguntando "amanhã") quebraram
   com a virada do calendário — passaram a fixar relógio/dia dinâmico.

## 12. O que ficou intacto

React 19 + Vite, Node.js sem dependências, Gemini 2.5 Flash (OpenRouter),
streaming NDJSON, histórico/memória, notícias + leitor de matérias, clima,
modo local Ollama, veracidade, custos/métricas, identidade visual
escura/ciano/laranja, cards de clima e notícias, glob/globo visual — todos os
testes anteriores continuam passando.

## 13. Agenda demonstrativa FEPROTEC (novembro de 2026)

Dados **fictícios** para demonstração — sem Google, sem OAuth, sem rede,
sem sync: apenas o SQLite local desta fase.

| Data | Horário | Título |
|---|---|---|
| 17/11/2026 | 13:00 – 17:00 | `FEPROTEC` |
| 18/11/2026 | 08:00 – 11:00 | `FEPROTEC - DIA 2` |
| 18/11/2026 | 13:00 – 17:00 | `FEPROTEC - DIA 2` |
| 19/11/2026 | 08:00 – 11:00 | `FEPROTEC - DIA 3` |

- **Como é registrado:** `server.js` chama `seedDemoEvents()`
  (`services/agenda/seed.js`) na inicialização, **apenas se
  `AGENDA_ENABLED=true`**. Falha no seed nunca impede o backend de subir.
- **Idempotência:** cada evento é verificado por **título + dia + horário de
  início** antes de inserir — reiniciar nunca duplica (`created: 0` nas
  reexecuções). Nunca apaga nem modifica eventos existentes.
- **Status:** `pendente` (default da agenda); sem local e sem descrição
  (nada inventado); fuso `America/Fortaleza` (`day` civil + `HH:MM`).
- **Armazenamento:** mesma tabela `events` de `%LOCALAPPDATA%\JARVIS\agenda.db`
  — os 4 eventos são indistinguíveis de eventos criados pelo usuário (e podem
  ser editados/excluídos normalmente pela interface).
- **Consultas do chat:** as 7 perguntas-exemplo recebem bloco com dados reais
  do SQLite (janela do mês, dia sem mês, busca por termo "FEPROTEC") — ver
  `agendaSeed.test.js` e os itens 5–8 da seção 11.
- **Desativar:** `AGENDA_ENABLED=false` no `server/.env` (também pula o seed).
