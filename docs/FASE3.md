# J.A.R.V.I.S. — Fase 3

## Migração para OpenRouter exclusivo: velocidade e confiabilidade

A Fase 3 transforma o J.A.R.V.I.S. em um assistente que usa **exclusivamente
modelos hospedados pelo OpenRouter**, priorizando velocidade, veracidade,
estabilidade, streaming eficiente e baixo custo. O caminho local (Ollama) da
Fase 2 permanece **preservado e isolado** atrás de uma flag, como rollback
manual, até a migração estar totalmente validada.

> **Meta de TTFT (até 3s em condições favoráveis):** esta é uma meta, não uma
> garantia. Os valores reais são **medidos** com o adaptador (métrica
> `firstTokenMs` em cada resposta) e reportados na seção de desempenho. Nenhum
> número aqui é promessa — depende de rede, fila e disponibilidade do modelo.

---

## 1. Arquitetura final

```
React (Vite) ──POST /api/chat──► Node HTTP nativo (zero dependências)
  useChat.js                       chat.js: valida → limita concorrência (2)
  api.js consome NDJSON              → planRoute(): openrouter (padrão)
  App.jsx: gating por "provedor       → providers/openrouter.js (SSE, usage, custo)
  pronto" (não mais por Ollama)      → stream: start/delta/done/error/cancelled
  health.js: /api/health reporta
  provider/ready (sem chamada externa)
```

- **OpenRouter é o único provedor.** Falha do provedor vira **erro explícito**
  ao usuário. **Não existe mais fallback local silencioso.**
- **Mensagem:** `{"role","content"}` — já compatível com OpenAI/OpenRouter.
  Histórico vai do frontend (máx. 24 mensagens) ao backend (máx. 40, 8000
  chars cada). Nada de histórico é apagado ou migrado: o formato é o mesmo.
- **Chave:** só em `process.env` no backend. `safeMessage` redige padrões
  `sk-or-v1-…`; logs registram apenas códigos e contagens. A chave **nunca**
  chega ao frontend, a logs ou a mensagens de erro.
- **Cancelamento:** `AbortController` do botão → `fetch` abortado; desconexão
  do cliente aborta o backend. Funciona nos dois modos.

## 2. Pontos de mudança (arquivos modificados)

| Arquivo | Mudança |
|---|---|
| `server/src/loadEnv.js` | **novo** — micro-loader de `.env` (zero dependências) |
| `server/src/config.js` | `OPENROUTER_ENABLED=true` padrão; `JARVIS_LOCAL_MODE`; timeouts de conexão/inatividade separados; `FALLBACK_MODEL`, `MAX_TOKENS` |
| `server/src/services/providers/openrouter.js` | HTTP 402; captura de `usage` (tokens + **custo real**); timeouts separados; fallback via `models` do OpenRouter |
| `server/src/services/router.js` | **fallback local removido**; OpenRouter único; modo local isolado atrás de `plan` |
| `server/src/routes/chat.js` | mensagem 402; log sem `fallback` |
| `server/src/routes/health.js` | reporta `provider`/`ready`/`openrouter`; Ollama só no modo local |
| `server/src/server.js` | log de inicialização por provedor |
| `server/src/prompts.js` | veracidade reforçada (Fase E) |
| `client/src/App.jsx` | gating por `providerReady` (não mais `ollamaReachable`) |
| `client/src/components/Header/Header.jsx` | props de provedor genéricas |
| `client/src/components/Sidebar/Sidebar.jsx` | props de provedor genéricas |
| `client/src/hooks/useHealth.js` | forma de fallback nova (`provider`/`ready`) |
| `.env.example` | variáveis da Fase 3, sem credenciais |

### Frontend — mudança mínima e comprovada
O gating antigo `disabled={!ollamaReachable}` **impedia usar o assistente com
Ollama parado**, mesmo com OpenRouter funcionando. A mudança para
`providerReady` (derivado de `health.ready`) é estritamente necessária. Não houve
outras alterações de UI.

### Ollama/Gemma preservados
`ollama.js`, `resolveLocalModel` e o caminho local continuam intactos e
testados. **Nenhuma conversa chama o Ollama** no modo padrão. Os modelos
locais (`gemma4:e2b-it-q4_K_M`, Qwen) **permanecem instalados** — nada foi
removido do disco.

## 3. Fase C — Seleção de modelo (catálogo real)

IDs e preços verificados no catálogo público `GET /api/v1/models` do OpenRouter
em **2026-10-30** (456 modelos). Valores em USD por 1M de tokens.

> **Variantes `:nitro`:** verificado que **não existem** no catálogo atual
> (0 ocorrências). Não foram configuradas.

| Modelo | Contexto | Custo entrada | Custo saída | Corte | Papel |
|---|---|---|---|---|---|
| `google/gemini-2.5-flash` | 1M | $0,30 | $2,50 | 2025-01 | **Principal** |
| `deepseek/deepseek-v3.2` | 164k | $0,26 | $0,38 | 2025-07 | **Alternativo** |
| `google/gemini-2.5-flash-lite` | 1M | $0,10 | $0,40 | 2025-01 | **Econômico** |
| `qwen/qwen3.5-flash-02-23` | 1M | $0,065 | $0,26 | — | Econômico (ultra) |

### Recomendação e justificativa

1. **Modelo principal — `google/gemini-2.5-flash`.** Não escolhido só por
   velocidade: combina as melhores respostas em **português brasileiro** entre
   os rápidos, raciocínio sólido, contexto de 1M (histórico longo sem cortes)
   e custo baixo. Bom equilíbrio dos 5 objetivos da fase.
2. **Modelo alternativo — `deepseek/deepseek-v3.2`.** Forte em raciocínio e
   precisão factual, custo de saída muito baixo ($0,38) e corte de conhecimento
   mais recente (2025-07). Serve como `OPENROUTER_FALLBACK_MODEL` (família de
   modelo diferente da principal → melhor cobertura de falha).
3. **Modelo econômico — `google/gemini-2.5-flash-lite`.** Metade do custo de
   entrada do principal mantendo 1M de contexto e qualidade pt-BR aceitável
   para consultas simples. Para orçamento mínimo, `qwen/qwen3.5-flash-02-23`.

A escolha **definitiva** é configurada em `OPENROUTER_MODEL` (ver `.env.example`)
e pode ser trocada a qualquer momento sem alterar código.

## 4. Fase D — Velocidade

**Medido offline (sem rede):**

| Métrica | Valor |
|---|---|
| System prompt base | 2023 chars ≈ **506 tokens** |
| System prompt c/ constraints | 2313 chars ≈ 579 tokens |
| Processamento pré-stream | `buildConstraintBlock` + `pickGeneration` (regex) — **<1 ms**, não bloqueia o 1º token |
| `max_tokens` por perfil | brief 160 / simple 420 / detailed 1024 |

Otimizações aplicadas:
- **Streaming desde o 1º token:** o adaptador emite `delta` conforme chega —
  nunca espera a resposta completa.
- **Timeouts separados:** conexão (10s) ≠ inatividade entre chunks (45s),
  configuráveis. Evita travar 60s numa conexão que não abre.
- **Sem processamento bloqueante** antes do stream: só regex leves.
- **Histórico contido:** 24 msgs (frontend) / 40 (backend), 8000 chars cada —
  preserva contexto relevante sem enviar lixo.
- **Custo/latência contidos** por `max_tokens` nos perfis.

**Pendente de medição com chave real:** TTFT, tempo total, tokens/s e overhead
de rede — medidos pelo adaptador a cada resposta (`firstTokenMs`, `totalMs`) e
reportados por você ao usar. Sem chave configurada, **nenhum número é inventado**.

## 5. Fase E — Veracidade

`prompts.js` reforçado, **preservando** `constraints.js` (validações
determinísticas intactas):
- Não inventar fatos, fontes, links, datas, números.
- Diferenciar fatos de hipóteses; sinalizar incerteza.
- **Confiança na linguagem ≠ precisão factual** (hedging honesto > afirmação falsa).
- Reconhecer quando não sabe e quando precisa de **fonte atualizada** (tempo real).
- Não afirmar ações não executadas; não apresentar desatualizado como atual.
- A linha "roda localmente no computador dele" foi removida (imprecisa com
  modelo hospedado) — exemplo de aplicar a própria regra de veracidade.

## 6. Fase F — Testes

`cd server && npm test` — **45 testes, 100% offline** (`node:test`, zero
dependências), aprovados:

| Arquivo | Cenários |
|---|---|
| `openrouter.test.js` (21) | streaming, ordem, timeout conexão/inatividade, **402/401/403/429/500**, conexão, vazia, malformada, cancelamento, config, **usage/custo**, **fallback `models`**, `max_tokens` |
| `router.test.js` (9) | openrouter único, **falha → erro sem fallback**, sem misturar respostas, config, **modo local isolado**, cancelamento, provider no `done` |
| `quality.test.js` (13) | constraints, ciclos, perfis, **veracidade (Fase E)** |
| `loadenv.test.js` (2) | micro-loader `.env`, precedência do ambiente |

Cobrem os itens 1–8 e 10–14 da lista da Fase F (perguntas simples/factuais,
raciocínio, cálculos, restrições, histórico, ambíguas, desconhecidas, pt-BR são
avaliados na **bateria de qualidade** `eval/`, que exige chave para rodar contra
o modelo real).

## 7. Fase G — Configuração e segurança

`.env.example` preparado **sem credenciais**. O backend agora **carrega
`server/.env` (ou `.env` da raiz) automaticamente** via `loadEnv.js` (zero
dependências; o ambiente real vence sobre o arquivo). Variáveis:

| Variável | Padrão | Descrição |
|---|---|---|
| `OPENROUTER_ENABLED` | `true` | OpenRouter é o provedor |
| `OPENROUTER_API_KEY` | *(vazio)* | Chave — **só no backend** |
| `OPENROUTER_MODEL` | *(vazio)* | Modelo principal |
| `OPENROUTER_FALLBACK_MODEL` | *(vazio)* | Fallback **dentro** do OpenRouter |
| `OPENROUTER_CONNECT_TIMEOUT_MS` | `10000` | Timeout de conexão |
| `OPENROUTER_TIMEOUT_MS` | `45000` | Inatividade no stream |
| `OPENROUTER_MAX_TOKENS` | `0` | Teto de saída (custo) |
| `JARVIS_LOCAL_MODE` | `false` | Rollback para o modo local |

- **Não criei nem solicitei sua chave nesta conversa.** Obtenha em
  <https://openrouter.ai/keys> e defina no seu `.env` local ou ambiente.
- **Sem fallback local silencioso.** Sem chave/modelo → `OPENROUTER_CONFIG`
  explícito; o frontend mostra "OpenRouter não configurado".

## 8. Como executar

```powershell
# 1. Backend (porta 3001) — configure a chave antes
cd server
# opção A: variável de ambiente
$env:OPENROUTER_API_KEY='sua-chave'; $env:OPENROUTER_MODEL='google/gemini-2.5-flash'; npm start
# opção B: copie .env.example para server/.env e preencha, depois: npm start

# 2. Frontend (porta 5173) — outro terminal
cd client
npm run dev
```

Abrir <http://127.0.0.1:5173>. Sem chave, a interface exibe o aviso de que o
OpenRouter não está configurado (sem chamada externa é feita).

### Rollback para o modo local (Fase 2)
`$env:JARVIS_LOCAL_MODE='true'; npm start` — usa o Ollama/Gemma de volta,
sem tocar no código.

## 9. Limitações conhecidas

- TTFT ≤ 3s é **meta**, não garantia — depende de rede/fila/provedor; medido a
  cada resposta.
- **Custo é variável** conforme tokens reais (`usage.cost` reportado por
  requisição). Use `OPENROUTER_MAX_TOKENS` para teto.
- Modelos hospedados têm **data de corte de conhecimento** — o prompt orienta a
  reconhecer informação recente, mas não há busca web nesta fase.
- Bateria de qualidade (`eval/`) contra o modelo real **não rodou** neste ciclo
  (sem chave) — resultados pendentes, não inventados.
