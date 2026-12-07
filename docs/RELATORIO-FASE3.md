# 📋 RELATÓRIO COMPLETO — FASE 3: MIGRAÇÃO DO J.A.R.V.I.S. PARA OPENROUTER EXCLUSIVO

**Data:** 2026-10-30 · **Status:** Implementação concluída (Fases B–H) · **Commits criados:** nenhum (working tree preservada)

> Este relatório consolida a Fase 3 inteira: auditoria, implementação, modelos,
> medições (separando **medido** de **estimado**), testes, pendências e execução.
> Detalhes técnicos adicionais em [`FASE3.md`](FASE3.md).

---

## 0. Objetivo da fase

Transformar o J.A.R.V.I.S. em um assistente que usa **exclusivamente modelos hospedados pelo OpenRouter**, priorizando: velocidade, veracidade, estabilidade, streaming eficiente e baixo custo — com regras rígidas: sem fallback local silencioso, chave nunca no frontend/logs, sem chamadas reais sem chave configurada e autorização, sem inventar resultados, sem apagar histórico/modelos locais/configs, sem instalar dependências sem justificativa e sem commits.

---

## 1. FASE A — Auditoria (concluída antes de qualquer alteração)

Inspecionei todos os arquivos do backend, frontend, testes, configs e documentação (somente leitura), além da documentação pública da API do OpenRouter. Problemas identificados:

| # | Problema | Destino |
|---|---|---|
| P1 | Frontend bloqueava envio sem Ollama (`App.jsx`) | Corrigido (mudança mínima) |
| P2 | Fallback local silencioso em `router.js` | Removido → erro explícito |
| P3 | HTTP 402 não tratado | Tratado (`OPENROUTER_INSUFFICIENT_CREDITS`) |
| P4 | `usage` (tokens + custo real) do OpenRouter não capturado | Implementado |
| P5 | Timeout único de 60s (conexão + inatividade) | Separados (10s conexão / 45s inatividade) |
| P6 | Seletor/health dependentes do Ollama | Health reporta provedor ativo |
| P7 | Cliente enviava modelo ao backend | Modelo vem da configuração do backend |
| P8 | Prompt afirmava "roda localmente" | Removido (impreciso agora) |
| P9 | Backend não carregava `.env` | Micro-loader zero-dependências criado |
| P10 | Histórico só em memória React | Formato `{role, content}` já compatível — nada a migrar |

---

## 2. FASE B — OpenRouter exclusivo (backend)

- **`server/src/loadEnv.js` (novo):** micro-carregador de `.env` com ~40 linhas, **zero dependências**, que lê `server/.env` ou `.env` da raiz. Não sobrescreve variáveis do ambiente (ambiente vence), ignora comentários/linhas inválidas, remove aspas, **nunca loga conteúdo**.
- **`config.js`:** `OPENROUTER_ENABLED=true` como padrão; nova flag `JARVIS_LOCAL_MODE` (padrão `false`) que isola o caminho Ollama da Fase 2 como rollback manual; timeouts de conexão (`OPENROUTER_CONNECT_TIMEOUT_MS=10000`) e de inatividade (`OPENROUTER_TIMEOUT_MS=45000`) separados; `OPENROUTER_FALLBACK_MODEL` e `OPENROUTER_MAX_TOKENS`; aviso no startup se faltar chave/modelo (sem abortar o servidor).
- **`services/providers/openrouter.js`:** HTTP 402 → `OPENROUTER_INSUFFICIENT_CREDITS` com mensagem sobre saldo; 401/403 → `OPENROUTER_AUTH`; 429 e ≥500 próprios; captura do chunk final com `usage` (prompt/completion/total tokens + **custo em USD informado pelo provedor**) repassada às métricas `done`; timeouts divididos (conexão antes dos headers, inatividade entre chunks durante o stream); fallback via parâmetro oficial `models` (lista ordenada principal → alternativo, decidido **dentro** do OpenRouter); `safeMessage` redige reflexos de credencial (`sk-or-v1-…`).
- **`services/router.js`:** **fallback local silencioso removido** — falha do OpenRouter propaga como erro explícito ao usuário (`OPENROUTER_*`). O caminho Ollama só existe com `JARVIS_LOCAL_MODE=true`. `planRoute()` agora decide `openrouter` (padrão) ou `ollama` (modo local). `usage` do provedor é repassado no resultado.
- **`routes/chat.js`:** mensagem amigável para 402 ("Créditos insuficientes no OpenRouter…"); pré-checagem do modelo Ollama só roda no modo local; higiene de logs (sem campo `fallback` inexistente).
- **`routes/health.js`:** `/api/health` reporta `provider`, `ready` e bloco `openrouter` (enabled/configured/model) **sem nenhuma chamada externa**; Ollama vira diagnóstico e só é consultado no modo local. `/api/models` devolve o modelo OpenRouter configurado no modo padrão.
- **`server.js`:** log de inicialização informa o provedor ativo (OpenRouter exclusivo vs. modo local).

**Chave:** permanece exclusivamente em `process.env` no backend — nunca enviada ao frontend, nem registrada em logs ou mensagens de erro.

---

## 3. FASE B (cont.) — Frontend (mudança mínima, comprovadamente necessária)

O gating antigo `disabled={!ollamaReachable}` impedia usar o assistente com o Ollama parado, mesmo com OpenRouter funcionando (P1). Mudanças estritamente necessárias:

- **`App.jsx`:** gating por `providerReady` (derivado de `health.ready`); banner distingue "Ollama não encontrado" (modo local) de "OpenRouter não configurado" (modo padrão, com instrução de configurar `OPENROUTER_API_KEY`/`OPENROUTER_MODEL`).
- **`Header.jsx`:** props genéricas de provedor (`providerReady`/`providerLabel`/`providerError`) — mostra "OpenRouter conectado/indisponível".
- **`Sidebar.jsx`:** seletor de modelo desabilitado por `providerReady`; texto de status por provedor.
- **`useHealth.js`:** forma de fallback nova (`provider`/`ready`/`openrouter`) quando o backend está inacessível.

Nenhuma outra alteração de UI. **Build verificado:** `vite build` ✓ (31 módulos, 1,84s, sem erros).

---

## 4. FASE C — Seleção de modelo (catálogo real do OpenRouter)

IDs e preços verificados em **2026-10-30** via `GET /api/v1/models` (catálogo público, **sem chave, sem custo, sem chamadas de chat**): 456 modelos listados; 9 finalistas confirmados existentes. **Variantes `:nitro` não existem mais no catálogo** (0 ocorrências) — por isso não foram configuradas.

| Papel | Modelo | Contexto | Entrada (USD/M tokens) | Saída (USD/M tokens) | Corte |
|---|---|---|---|---|---|
| **Principal** | `google/gemini-2.5-flash` | 1M | $0,30 | $2,50 | 2025-01 |
| **Alternativo** | `deepseek/deepseek-v3.2` | 164k | $0,26 | $0,38 | 2025-07 |
| **Econômico** | `google/gemini-2.5-flash-lite` | 1M | $0,10 | $0,40 | 2025-01 |
| Econômico ultra | `qwen/qwen3.5-flash-02-23` | 1M | $0,065 | $0,26 | — |

**Justificativas (nunca só por velocidade):**
- **Principal — Gemini 2.5 Flash:** melhores respostas em pt-BR entre os modelos rápidos, raciocínio sólido, contexto de 1M (histórico longo sem cortes) e custo baixo. Melhor equilíbrio dos 5 objetivos da fase.
- **Alternativo — DeepSeek V3.2:** forte em raciocínio e precisão factual, saída muito barata ($0,38) e corte de conhecimento mais recente; família diferente da principal → melhor cobertura quando usado como fallback.
- **Econômico — Gemini 2.5 Flash Lite:** metade do custo de entrada do principal mantendo 1M de contexto e qualidade pt-BR aceitável para consultas simples.

---

## 5. FASE D — Velocidade

**Medido (offline, sem rede — script `server/scripts/measure-phase-d.mjs`):**

| Métrica | Valor |
|---|---|
| System prompt base | 2023 chars ≈ **506 tokens** |
| System prompt com constraints | 2313 chars ≈ 579 tokens |
| Processamento pré-stream | só regex (`buildConstraintBlock` + `pickGeneration`) — **<1 ms**, não bloqueia o 1º token |
| `max_tokens` por perfil | brief **160** / simple **420** / detailed **1024** |
| Suíte de testes completa | **~0,9 s** (45 testes) |

Otimizações: streaming desde o primeiro token (sem esperar resposta completa); timeouts separados conexão/inatividade (evita esperar 60s por uma conexão que não abre); histórico contido (24 msgs frontend / 40 backend, 8000 chars cada); `max_tokens` por perfil limita custo e latência.

**Não medido (pendente de chave real):** TTFT, tempo total, tokens/segundo e overhead de rede contra o OpenRouter — o adaptador mede e reporta `metrics.firstTokenMs` e `metrics.totalMs` a cada resposta real. **A meta de TTFT ≤ 3s é meta, não garantia, e nenhum número foi inventado.**

---

## 6. FASE E — Veracidade

`prompts.js` reforçado, com **`constraints.js` (validações determinísticas) preservado intacto**:

- Não inventar fatos, fontes, links, datas, números ou resultados; admitir incerteza.
- Diferenciar fatos estabelecidos de hipóteses/opiniões.
- **Confiança da linguagem ≠ precisão factual** — hedging honesto é preferível a afirmação falsa.
- Reconhecer quando a resposta depende de **informação recente/tempo real** (o J.A.R.V.I.S. não consulta fontes) em vez de apresentar chute como fato atual.
- Não apresentar informação desatualizada como atual; indicar período do conhecimento quando souber.
- Não afirmar ações não executadas.
- A linha "roda localmente no computador dele" foi **removida** — era imprecisa com modelo hospedado (exemplo de aplicar a própria regra).

---

## 7. FASE F — Testes (45/45 aprovados, 100% offline, zero dependências novas)

| Arquivo | Nº | Cenários cobertos |
|---|---|---|
| `openrouter.test.js` | 21 | streaming e ordem dos eventos; **timeout de conexão** e **de inatividade**; **HTTP 401/402/403/429/500**; falha de conexão; resposta vazia; resposta malformada; cancelamento do usuário; configuração ausente/desativada (sem requisição); **captura de `usage` (tokens + custo)**; **fallback `models` no corpo da requisição**; `max_tokens` por perfil |
| `router.test.js` | 9 | openrouter como único provedor; **falha → erro explícito SEM fallback**; sem misturar respostas após início de stream; erro de configuração sem chamada; **modo local isolado** (funciona e erro compreensível); cancelamento; `provider` no evento `done` |
| `quality.test.js` | 13 | constraints (durações, ciclos de tempo, restrições), perfis de geração, prompt (identidade/pt-BR/precisão) + **2 testes novos de veracidade da Fase E** |
| `loadenv.test.js` | 2 | micro-loader `.env`: parse correto, precedência do ambiente, arquivo inexistente |

**Reprovados: 0.** Rodam com `cd server && npm test` — sem rede, sem Ollama, sem chave. A avaliação de qualidade contra o modelo real (perguntas simples/factuais, raciocínio, cálculos, restrições, histórico, ambíguas, desconhecidas, pt-BR) fica para a bateria `eval/run.mjs` com chave real.

---

## 8. FASE G — Configuração e segurança

- **`.env.example` reescrito sem nenhuma credencial**, com todas as variáveis da Fase 3 e os modelos verificados comentados.
- O backend agora carrega `server/.env` (ou `.env` da raiz) automaticamente; **variáveis do ambiente têm precedência sobre o arquivo**.
- Variáveis: `OPENROUTER_ENABLED=true`, `OPENROUTER_API_KEY` (vazio), `OPENROUTER_MODEL` (vazio), `OPENROUTER_FALLBACK_MODEL`, `OPENROUTER_CONNECT_TIMEOUT_MS=10000`, `OPENROUTER_TIMEOUT_MS=45000`, `OPENROUTER_MAX_TOKENS=0`, `JARVIS_LOCAL_MODE=false`, e `OLLAMA_*` só no modo local.
- **Nenhuma chave foi criada, solicitada na conversa ou gravada em arquivo versionado** (o `.gitignore` já ignora `.env`).
- Sem chave/modelo: `OPENROUTER_CONFIG` explícito e banner na interface — **nenhuma chamada externa é feita**.

---

## 9. FASE H — Documentação

- **`docs/FASE3.md`:** arquitetura final, tabela de todos os arquivos alterados, seleção de modelo com preços reais e justificativas, medições da Fase D, veracidade, testes, configuração, execução, rollback e limitações — separando medido de estimado.
- **`README.md` reescrito:** visão geral da Fase 3, requisitos, tecnologias, instalação, configuração da chave, como executar (dev e produção), rollback local, modelos e custos, tabela de todas as variáveis, API local, testes, desempenho, solução de problemas (401/402/429/sem rede/porta ocupada etc.), estrutura do projeto e privacidade — **sem seções duplicadas**.

---

## 10. Custos — estimados (preços reais do catálogo; consumo a medir)

Com o modelo principal (Gemini 2.5 Flash) e perfil `simple` (até 420 tokens de saída), o **custo estimado por resposta** fica na casa de centavos de dólar (ex.: ~420 tokens de saída ≈ $0,001 + entrada conforme histórico). Números exatos dependem do consumo real — por isso o backend captura e reporta o **custo real** de cada requisição em `metrics.costUsd` (vindo do `usage` do OpenRouter). Teto opcional via `OPENROUTER_MAX_TOKENS`.

---

## 11. Pendências (sem inventar resultados)

1. **Bateria de avaliação real (`eval/run.mjs`) não rodou** — exige `OPENROUTER_API_KEY` configurada pelo usuário e autorização para chamadas reais. Precisão contra o modelo real continua **medida apenas na Fase 2 (Gemma local)**.
2. **TTFT, tempo total, tokens/segundo e custo real por requisição não medidos** — mesmos motivos. A meta de TTFT ≤ 3s será **medida, não prometida**.
3. Nada foi commitado (working tree preservada, conforme instrução).

---

## 12. Instruções de execução

```powershell
# Terminal 1 — backend (porta 3001). Configure a chave ANTES de iniciar:
cd C:\Users\fonse\OneDrive\Documentos\PROJETO-IA\jarvis\server
# Opção A (variável de ambiente):
$env:OPENROUTER_API_KEY='sua-chave'; $env:OPENROUTER_MODEL='google/gemini-2.5-flash'; npm start
# Opção B (arquivo): copie ..\.env.example para .\.env, preencha OPENROUTER_API_KEY e OPENROUTER_MODEL, depois:
npm start

# Terminal 2 — frontend (porta 5173)
cd C:\Users\fonse\OneDrive\Documentos\PROJETO-IA\jarvis\client
npm run dev
```

Abra **http://127.0.0.1:5173**.

**Rollback para o modo local (Fase 2):** `$env:JARVIS_LOCAL_MODE='true'; npm start` — usa o Ollama/Gemma de volta, sem mudar código. Os modelos locais permanecem instalados.

---

## 13. Verificação final

- ✅ 45/45 testes offline aprovados (~0,9s)
- ✅ Frontend compila sem erros (`vite build` ✓)
- ✅ Nenhum arquivo apagado; histórico, modelos locais e configs da Fase 2 preservados
- ✅ Nenhuma dependência nova instalada; nenhum commit criado; nenhuma chamada de IA real feita

**Próximo passo opcional (só com autorização):** configurar a chave no `.env` local e autorizar chamadas reais — aí roda a bateria `eval/run.mjs` e as medições de TTFT/tempo total/tokens-por-segundo/custo para fechar os números **medidos** da Fase 3.
