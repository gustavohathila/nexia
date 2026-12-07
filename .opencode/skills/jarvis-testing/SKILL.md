---
name: jarvis-testing
description: Define practical testing, acceptance criteria, and regression checks for each J.A.R.V.I.S. development phase.
compatibility: opencode
---

# Testes e critérios de aceite

## Princípio

Testar o comportamento real, não apenas a existência de arquivos ou a compilação.

Não declarar sucesso sem executar os testes relevantes.

## Testes da primeira fase

### Inicialização

- Frontend inicia sem erro.
- Backend inicia sem erro.
- Aplicação abre no endereço local documentado.
- Backend permanece acessível apenas no loopback por padrão.

### Integração Ollama

- Serviço disponível.
- Serviço indisponível.
- Modelo instalado e selecionado.
- Modelo inexistente.
- Resposta em português.
- Resposta em streaming.
- Falha durante streaming.
- Cancelamento.
- Timeout e recuperação.

### Conversa

- Mensagem vazia não é enviada.
- Envio por botão.
- Envio por Enter.
- Nova linha por Shift+Enter.
- Mensagens aparecem na ordem correta.
- Histórico recente é enviado sem duplicação.
- Erro não apaga o texto do usuário.
- Interface não congela durante geração.

### Interface

- Desktop e notebook.
- Viewport estreita.
- Teclado e foco.
- Contraste.
- Estados vazio, carregando, erro e concluído.
- Movimento reduzido.
- Nenhuma ação visualmente clicável fica sem função.

## Testes de qualidade das respostas

Manter um conjunto de perguntas fixas e registrar:

- Modelo e parâmetros.
- Latência.
- Resposta.
- Avaliação de correção.
- Clareza.
- Honestidade sobre incerteza.

Não avaliar veracidade apenas por impressão.

Utilizar respostas de referência para perguntas verificáveis e marcar perguntas subjetivas separadamente.

## Regressão

Após cada alteração:

- Executar lint, build e testes existentes.
- Testar manualmente o fluxo principal.
- Verificar console do navegador.
- Verificar logs do backend.
- Conferir git diff.
- Conferir git status.
- Garantir que nenhuma credencial ou dado local foi incluído no Git.

## Relatório

Informar:

- Comandos exatos.
- Resultados observados.
- Testes não executados.
- Testes bloqueados pelo ambiente.

Separar claramente:

- Aprovado.
- Reprovado.
- Não testado.
- Bloqueado por ambiente.