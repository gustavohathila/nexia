---
name: jarvis-ollama-integration
description: Integrate J.A.R.V.I.S. with the free local Ollama runtime, including model discovery, streaming, timeouts, and graceful errors.
compatibility: opencode
---

# Integração com Ollama

## Objetivo

Conectar o J.A.R.V.I.S. a uma instância local e gratuita do Ollama.

Na primeira fase, não utilizar OpenAI, Anthropic, Gemini ou qualquer API paga/remota como fallback silencioso.

Documentação oficial:

https://docs.ollama.com/api

## Inspeção antes de configurar

- Verificar se Ollama está instalado e executando.
- Consultar a API local de modelos disponíveis.
- Não presumir que um modelo específico esteja instalado.
- Não baixar modelos automaticamente sem aprovação.
- Registrar versão do Ollama e modelo disponível.

## Seleção de modelo

A máquina de referência possui:

- Intel Core i5-1235U.
- 8 GB de RAM.
- Intel UHD integrada.
- Sem GPU dedicada.

A seleção deve priorizar baixa latência e consumo de memória.

Regras:

- Começar testando modelos pequenos já instalados.
- Comparar velocidade.
- Avaliar qualidade em português.
- Avaliar aderência às instruções.
- Avaliar estabilidade.
- Não escolher apenas pelo número de parâmetros.
- Evitar manter múltiplos modelos carregados simultaneamente.
- Deixar a troca de modelo configurável.

## Comunicação

- Utilizar a API HTTP local oficial do Ollama.
- Manter a URL configurável.
- Utilizar endpoint de geração/chat conforme o contrato escolhido.
- Preferir streaming para reduzir o tempo até o primeiro conteúdo visível.
- Processar corretamente o formato de streaming.
- Tratar respostas incompletas.
- Tratar encerramento de conexão.
- Tratar erros HTTP.
- Não registrar prompts e respostas completos em logs por padrão.

## Parâmetros e contexto

- Utilizar histórico limitado e previsível.
- Evitar enviar toda a conversa indefinidamente.
- Configurar temperatura com parcimônia.
- Ajustar tamanho de contexto conforme RAM e latência.
- Medir tempo até o primeiro token.
- Medir duração total.
- Não aumentar contexto ou paralelismo sem medir o custo.

## Falhas

Diferenciar:

- Ollama desligado.
- Modelo inexistente.
- Modelo ainda carregando.
- Timeout.
- Requisição cancelada.
- Erro de formato ou protocolo.
- Falta de memória.
- Encerramento inesperado do processo.

Exibir orientações acionáveis em português.

## Segurança

- Não expor a API do Ollama à rede pública.
- Não permitir que o navegador escolha um host arbitrário.
- Validar tamanho e tipo dos dados.
- Não aceitar ferramentas do modelo nesta fase.
- Não executar texto gerado pelo modelo como comando de sistema.

## Testes mínimos

- Ollama indisponível.
- Modelo válido.
- Modelo inexistente.
- Mensagem em português.
- Histórico de duas ou mais mensagens.
- Streaming.
- Cancelamento.
- Resposta longa.
- Timeout e recuperação.