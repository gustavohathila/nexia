---
name: jarvis-react-engineering
description: Implement maintainable React components, state, accessibility, and resilient chat interactions for J.A.R.V.I.S.
compatibility: opencode
---

# Engenharia frontend React

## Padrões

- Utilizar React funcional e hooks.
- Preferir JavaScript ES Modules.
- Criar componentes pequenos com responsabilidades claras.
- Separar componentes visuais, estado da conversa e acesso à API.
- Evitar estado duplicado.
- Evitar efeitos utilizados apenas para derivar valores.
- Não colocar toda a aplicação em um único componente.
- Não adicionar bibliotecas de estado global sem necessidade.

## Experiência de conversa

Implementar:

- Envio por botão.
- Envio utilizando Enter.
- Shift+Enter para nova linha.
- Bloqueio de mensagens vazias.
- Feedback visual durante a geração.
- Prevenção de envios duplicados acidentais.
- Rolagem inteligente.
- Tratamento de falhas sem perder o texto digitado.
- Interrupção da geração, quando suportada.
- Indicador do modelo ativo.

## Estado

Modelar explicitamente estados como:

- idle;
- connecting;
- streaming;
- completed;
- error;
- cancelled.

Evitar combinações contraditórias de booleanos quando uma máquina de estados simples resolver melhor.

## Streaming

- Atualizar somente a mensagem em geração.
- Evitar remontar toda a lista a cada fragmento.
- Utilizar IDs estáveis como key.
- Tratar chunks incompletos.
- Tratar término inesperado.
- Cancelar requisições com AbortController.
- Não exibir conteúdo parcial como resposta concluída.

## Qualidade

- Componentes com semântica HTML correta.
- Labels acessíveis.
- Mensagens de erro em português.
- Testes para envio, estados e falhas.
- Não utilizar dados falsos para simular integração real.

## Idioma

A interface e as mensagens operacionais devem ser em português brasileiro.

Nomes técnicos, identificadores e elementos de marca podem permanecer em inglês.