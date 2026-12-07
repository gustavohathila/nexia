---
name: jarvis-performance
description: Keep J.A.R.V.I.S. fast and resource-efficient on a Windows laptop with 8 GB RAM and integrated graphics.
compatibility: opencode
---

# Desempenho e uso de recursos

## Ambiente de referência

Notebook Windows com:

- Intel Core i5-1235U.
- 8 GB de RAM.
- Intel UHD integrada.
- Sem GPU dedicada.

O ambiente pode ter navegador, editor e Ollama abertos simultaneamente.

Trate memória e CPU como recursos limitados.

## Prioridades

1. Tempo até a primeira resposta visível.
2. Estabilidade sem congelar a interface.
3. Baixo consumo de RAM.
4. Tempo total de resposta.
5. Efeitos visuais somente se não prejudicarem os itens anteriores.

## Frontend

- Evitar Three.js e WebGL na primeira fase.
- Preferir CSS, SVG e Canvas 2D.
- Reduzir dependências.
- Reduzir tamanho do bundle.
- Evitar animações contínuas caras.
- Evitar grandes áreas de blur.
- Não recalcular toda a árvore React a cada token.
- Utilizar componentes eficientes.
- Evitar timers e listeners desnecessários.
- Respeitar prefers-reduced-motion.

## Backend e IA

- Evitar múltiplos pedidos simultâneos ao modelo por padrão.
- Definir limites de timeout.
- Limitar contexto e tamanho de mensagem.
- Encaminhar streaming sem acumular a resposta inteira no servidor.
- Liberar recursos após conclusão ou cancelamento.
- Evitar carregar vários modelos simultaneamente.
- Não executar benchmarks enquanto o usuário estiver usando o assistente sem avisar.

## Medição

Antes de otimizar, medir:

- Uso de RAM em repouso.
- Uso de RAM durante geração.
- CPU durante geração.
- Tempo até primeiro token.
- Tempo total.
- Tamanho do bundle de produção.
- Tempo de inicialização.

Comparar antes e depois utilizando a mesma máquina, modelo, prompt e contexto.

## Não fazer

- Não aumentar paralelismo sem evidência.
- Não adicionar cache de respostas que possa devolver conteúdo errado ou privado.
- Não reduzir qualidade cegamente para diminuir latência.
- Não implementar animações 3D para imitar a referência visual.
- Não assumir aceleração por GPU sem verificar o funcionamento real do Ollama.