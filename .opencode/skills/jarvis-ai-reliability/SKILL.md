---
name: jarvis-ai-reliability
description: Improve answer accuracy, honesty, relevance, and latency in J.A.R.V.I.S. without pretending a local language model is always factual.
compatibility: opencode
---

# Confiabilidade e qualidade das respostas da IA

## Princípio

O J.A.R.V.I.S. deve priorizar respostas corretas, claras e úteis, sem sacrificar desnecessariamente a rapidez.

Um modelo local pode errar, inventar informações ou estar desatualizado.

A interface e o prompt devem deixar esses limites claros.

## Comportamento esperado

- Responder em português brasileiro por padrão.
- Responder diretamente à pergunta.
- Evitar introduções repetitivas.
- Ser conciso por padrão.
- Aprofundar quando solicitado.
- Distinguir fatos, inferências e incertezas.
- Dizer "não sei" quando necessário.
- Pedir contexto quando a pergunta for ambígua.
- Não inventar fontes ou links.
- Não inventar datas ou resultados.
- Não afirmar que consultou a internet sem ter feito isso.
- Não fingir que possui acesso ao computador ou arquivos.
- Avisar quando não puder confirmar informações atuais.

## Estratégia de prompt

O prompt de sistema deve ser curto, estável e testável.

Incluir:

1. Identidade do assistente.
2. Idioma e estilo.
3. Regra de honestidade e incerteza.
4. Limites de capacidades.
5. Orientação de concisão e relevância.

Não inserir instruções gigantes em cada mensagem.

Não duplicar o histórico no prompt.

## Contexto de conversa

- Manter somente mensagens relevantes e recentes.
- Respeitar o limite de contexto configurado.
- Nunca incluir a resposta atual duas vezes.
- Não misturar conversas diferentes.
- Definir claramente quando uma conversa começa e termina.

## Otimização de rapidez

- Medir tempo até o primeiro token.
- Priorizar streaming.
- Limitar contexto e saída conforme testes.
- Evitar chamadas redundantes ao modelo.
- Não realizar uma segunda chamada para revisar toda resposta.
- Utilizar validações determinísticas para formatos e limites.

## Avaliação

Criar um conjunto fixo de perguntas de teste:

- Conhecimento geral estável.
- Matemática simples.
- Explicação técnica.
- Pergunta ambígua.
- Pedido com premissa falsa.
- Pergunta sobre evento atual.
- Pergunta sem informação suficiente.
- Conversa com referência a mensagem anterior.

Avaliar:

- Correção.
- Clareza.
- Aderência.
- Honestidade.
- Latência.
- Estabilidade.

## Regra de veracidade

Não existe configuração que torne um LLM infalível.

Quando a resposta exigir confirmação factual, o J.A.R.V.I.S. deverá utilizar fontes verificáveis quando a integração web existir.

Até lá, deverá comunicar suas limitações.