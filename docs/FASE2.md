# J.A.R.V.I.S. — Fase 2: Arquitetura Híbrida (Local + Online preparado)

> Status: **código implementado e testado; OpenRouter PREPARADO mas DESATIVADO.**
> Nenhuma chamada externa real foi realizada nesta fase.

## Arquitetura híbrida

```
Frontend (React) ──NDJSON──▶ routes/chat.js
                              │ valida payload (inalterado)
                              │ resolve modelo local (pré-checagem 503)
                              │ perfil adaptativo (generation.js)
                              │ restrições determinísticas (constraints.js)
                              ▼
                        services/router.js  ◀── camada central de seleção
                          │                    planRoute(): openrouter|ollama
          ┌───────────────┴──────────────────┐
          ▼                                  ▼
 providers/openrouter.js            services/ollama.js
 (API OpenAI-compatível,            (inalterado em seu fluxo;
  DESATIVADO por padrão)             +keep_alive 5m, top_p/top_k)
```

### Fluxo de roteamento

| Situação | Comportamento | Teste |
|---|---|---|
| `OPENROUTER_ENABLED=false` (padrão) | Modelo local (Gemma) | router.test.js #1 |
| OpenRouter ativado e disponível | Modelo online | router.test.js #2 |
| Falha online antes do 1º token | Fallback local (1 chamada, evento `start` com `fallback:true`) | router.test.js #3 |
| Falha online após início do streaming | Encerra com erro; **não** mistura resposta local | router.test.js #4 |
| Erro de configuração (sem chave/modelo) | Erro explícito `OPENROUTER_CONFIG`, sem fallback silencioso | router.test.js #5 |
| Internet indisponível | Modelo local | router.test.js #6 |
| Modelo local indisponível | Erro compreensível (`OLLAMA_*`) | router.test.js #7 |
| Usuário cancela | `AbortError` propaga → evento `cancelled` (inalterado) | router.test.js #8 |

Registro: cada geração loga `[router] provedor=... model=...` e o evento
`done` carrega `metrics.provider`.

## Modelos

| Modelo | Papel | Status |
|---|---|---|
| `gemma4:e2b-it-q4_K_M` (4,6 GB) | Principal desta fase | Instalado via Ollama Library (tag oficial verificada) |
| `qwen3.5:0.8b` / `2b` / `4b` | Referência comparativa | Preservados, nunca removidos |

- Ollama **v0.40.13** (compatível com Gemma 4).
- `OLLAMA_MODEL=gemma4:e2b-it-q4_K_M` é o padrão em `config.js` e `.env.example`.
- Se o modelo pedido não estiver instalado, o fallback de família da Fase 1
  continua ativo (pedido → variante `family:` → primeiro instalado).

## Configuração

| Variável | Padrão | Descrição |
|---|---|---|
| `OLLAMA_MODEL` | `gemma4:e2b-it-q4_K_M` | Modelo local padrão |
| `OPENROUTER_ENABLED` | **`false`** | Nenhuma requisição externa quando false |
| `OPENROUTER_API_KEY` | *(vazio)* | Só no backend; nunca em log/erro/frontend |
| `OPENROUTER_MODEL` | *(vazio)* | Modelo online (ex.: `google/gemini-2.5-flash`) |
| `OPENROUTER_URL` | `https://openrouter.ai/api/v1` | Base da API |
| `OPENROUTER_TIMEOUT_MS` | `60000` | Timeout de inatividade |

### Como ativar/desativar provedores (futuro)

```powershell
# Ativar (somente quando quiser usar online — NÃO testado nesta fase)
$env:OPENROUTER_ENABLED='true'
$env:OPENROUTER_API_KEY='sua-chave'
$env:OPENROUTER_MODEL='provedor/modelo'
npm start

# Desativar (padrão)
$env:OPENROUTER_ENABLED='false'
```

Regras: ativado sem chave/modelo → erro `OPENROUTER_CONFIG` (o servidor local
continua funcionando); desativado → **zero** chamadas externas (garantido por
teste: "nenhuma requisição real ocorre quando desativado").

## Parâmetros de geração (Fase 2)

| Parâmetro | Valor | Motivo |
|---|---|---|
| `num_ctx` | 4096 | Conforme spec, suportado pelo Gemma 4 |
| `temperature` | **0.55** | Spec pede 0.5–0.6; doc oficial do Gemma 4 sugere 1.0. **Decisão:** 0.55 (spec) mantendo `top_p=0.95` e `top_k=64` (oficiais). Ajustável via `config.js`. |
| `top_p` / `top_k` | 0.95 / 64 | Documentação oficial do Gemma 4 |
| `keep_alive` | `5m` | Um modelo carregado por vez; descarrega após 5 min ocioso |
| `num_predict` | 160 / 420 / 1024 | Perfil adaptativo: saudação / pergunta simples / pedido complexo (`generation.js`) |
| `think` | `false` | Mantido da Fase 1 (latência) |

## Correções de qualidade (Seção 7)

1. **Alucinações** → bloco de precisão no `prompts.js` (não inventar, admitir
   incerteza, diferenciar fato de hipótese).
2. **Restrições interpretadas errado** → `constraints.js` extrai números e
   períodos ("4 horas por semana") e injeta no system prompt como restrição
   verificada pelo backend; ciclos de tempo inequívocos são calculados por
   código (ex.: 25+5 min em 2h = 4 ciclos) e passados ao modelo.
3. **Personalidade artificial** → identidade direta no prompt; saudações
   recebem perfil `brief` (máx. 160 tokens).
4. **Histórico** → regra de "mensagens antigas podem estar desatualizadas"
   no prompt; envio de histórico (24 mensagens) inalterado.
5. **Respostas longas** → perfis adaptativos de `num_predict`.

## Limitações de hardware (8 GB RAM)

- Medição inicial desta fase: **0,4 GB livres** com Brave/VS Code abertos →
  Gemma E2B (~5 GB em uso) exige fechar outros programas.
- Um modelo por vez (`keep_alive=5m`); nunca dois LLMs rodando.
- Testes de avaliação executados um modelo por vez.

## Como executar os testes

```powershell
cd server
npm test        # node:test nativo, zero dependências, sem rede
```

Cobertura: 9 cenários de simulação do OpenRouter (normal, streaming, timeout,
429, 500, falha de conexão, vazio, malformado, cancelamento), roteador
(8 cenários), restrições/perfis/prompt (11 asserts) — **33 testes**.

## Resultados medidos

Ver `docs/AVALIACAO-FASE2.md` (bateria de avaliação com os 5 "modelos":
Qwen 0.8b/2b/4b, Gemma E2B e OpenRouter simulado).
