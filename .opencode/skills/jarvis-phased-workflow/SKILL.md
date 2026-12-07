---
name: jarvis-phased-workflow
description: Enforce the J.A.R.V.I.S. phase-by-phase development process, including inspect-first work, approvals, validation, and handoff reports.
compatibility: opencode
---

# Fluxo de desenvolvimento por fases

## Regra principal

Trabalhe em uma fase por vez.

Não avance para uma fase futura sem solicitação e aprovação explícitas do usuário.

## Antes de alterar qualquer coisa

1. Leia README.md, AGENTS.md (se existir), documentação e skills relevantes.
2. Inspecione a estrutura real do repositório, dependências, scripts, configurações e estado do Git.
3. Identifique o que já existe antes de propor criar ou substituir arquivos.
4. Compare o estado real com o objetivo da tarefa.
5. Apresente um plano curto, arquivos que pretende alterar, riscos e testes.
6. Se a solicitação for apenas auditoria ou planejamento, não modifique arquivos.

## Durante a implementação

- Faça mudanças pequenas e relacionadas à fase atual.
- Não reescreva o projeto inteiro para resolver um problema localizado.
- Preserve arquivos, configurações e alterações preexistentes.
- Não apague banco de dados, histórico, tokens, .env ou configurações sem autorização.
- Não instale ou atualize dependências sem necessidade demonstrada.
- Não crie commits, publique, faça deploy ou envie dados para serviços externos sem pedido explícito.
- Evite refatorações fora do escopo.
- Não afirme que algo foi testado se o comando não foi executado.

## Ao concluir uma fase

Entregue relatório contendo:

1. Objetivo da fase.
2. Funcionalidades implementadas.
3. Arquivos criados ou alterados.
4. Dependências adicionadas ou removidas e justificativa.
5. Comandos executados.
6. Testes realizados e resultados.
7. Limitações conhecidas.
8. Como executar e validar manualmente.
9. Riscos ou decisões pendentes.
10. Confirmação do que não foi implementado.

## Portões de aceite

Uma fase só é considerada concluída quando:

- Os critérios de aceite foram testados.
- Não há erros críticos conhecidos ocultados.
- As instruções de execução estão atualizadas.
- O usuário revisou o resultado e autorizou a próxima fase.

## Comportamento diante de ambiguidades

Faça uma pergunta objetiva quando uma decisão afetar arquitetura, segurança, custo ou experiência do usuário.

Para decisões pequenas e reversíveis, escolha a opção mais simples, documente-a e siga.

## Proibições

- Não invente resultados de testes.
- Não declare o projeto pronto apenas porque compilou.
- Não amplie o escopo por iniciativa própria.
- Não troque a stack ou o modelo de IA sem explicar o impacto.