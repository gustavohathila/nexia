
# 4. jarvis-frontend-design/SKILL.md

Caminho: `.opencode/skills/jarvis-frontend-design/SKILL.md`

```markdown
---
name: jarvis-frontend-design
description: Create the J.A.R.V.I.S. React interface using the supplied neon digital-globe reference, with accessible, responsive and lightweight visual design.
compatibility: opencode
---

# Design de interface — J.A.R.V.I.S.

## Referência visual

Utilize a imagem enviada pelo usuário como referência estética:

- Fundo quase preto, com azul-marinho profundo.
- Globo ou planeta digital central.
- Rede de linhas finas e pontos conectados.
- Partículas luminosas.
- Brilho magenta, rosa e violeta.
- Pequenos detalhes azulados.
- Atmosfera tecnológica, elegante e imersiva.
- Contraste suficiente para leitura.

A imagem é uma referência de linguagem visual, não um requisito para copiar cada elemento.

## Direção de layout

A interface deve parecer um assistente pessoal premium, não um painel administrativo genérico.

Considere:

- Navegação lateral compacta.
- Área principal de conversa.
- Cabeçalho com nome J.A.R.V.I.S.
- Indicador de conexão com o Ollama.
- Estado inicial acolhedor com identidade visual.
- Campo de mensagem fixado na parte inferior.
- Mensagens do usuário e do assistente visualmente distintas.
- Indicador de geração.
- Opção de interromper a geração, se implementada.

A composição deve priorizar a conversa.

O globo não pode ocupar tanto espaço que prejudique a leitura ou o uso.

## Elemento central

Criar uma visualização abstrata de globo e rede usando:

- CSS;
- SVG;
- Canvas 2D leve.

Preferir movimentos sutis:

- Pontos com opacidade variável.
- Linhas com brilho moderado.
- Rotação ou pulsação discreta.
- Partículas limitadas.
- Animações leves.

Não utilizar Three.js ou WebGL na primeira fase.

Não criar dezenas de milhares de partículas, efeitos de blur excessivos ou animações que consumam CPU continuamente.

## Paleta de cores

Utilizar como referência:

- Fundo: #070711
- Superfícies: #10101D
- Superfícies secundárias: #151323
- Magenta: #F04AA8
- Rosa claro: #FF83D0
- Violeta: #9B6BFF
- Azul de apoio: #63B8FF
- Texto principal: #F4F1FA
- Texto secundário: #A6A0B8

Ajustar os valores após testar o contraste.

Não utilizar todas as cores em todos os componentes.

## Tipografia e componentes

- Utilizar tipografia legível e consistente.
- Uma família principal para a interface.
- Opcionalmente, uma fonte monoespaçada para metadados.
- Bordas discretas.
- Superfícies translúcidas com moderação.
- Sombras controladas.
- Botões com estados hover, focus, active e disabled.
- Ícones consistentes.
- Evitar emojis como substitutos de ícones funcionais.
- Mensagens longas devem ter largura máxima confortável.
- Código deve ter bloco legível.

## Responsividade e acessibilidade

- Funcionar em notebooks e desktops.
- Adaptar-se a telas menores.
- Não depender de hover para ações essenciais.
- Utilizar labels acessíveis.
- Garantir foco visível.
- Permitir navegação por teclado.
- Respeitar prefers-reduced-motion.
- Garantir contraste adequado.

## Desempenho visual

O notebook de desenvolvimento possui recursos limitados:

- 8 GB de RAM.
- Intel Core i5-1235U.
- GPU integrada.

Priorizar CSS e SVG em vez de renderização 3D.

Evitar bibliotecas grandes sem benefício claro.

## Critério de qualidade

A interface deve ser visualmente marcante, mas a prioridade é:

1. Legibilidade.
2. Rapidez.
3. Consistência.
4. Funcionamento real.

Não entregar apenas um mockup estático. Os botões, o envio de mensagens e os estados precisam funcionar.