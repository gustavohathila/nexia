---
name: jarvis-vision
description: Define the product vision, scope, priorities, identity, and non-goals of the J.A.R.V.I.S. personal assistant project.
compatibility: opencode
---

# J.A.R.V.I.S. — Visão do produto

## Missão

Construir do zero um assistente pessoal chamado J.A.R.V.I.S., inspirado conceitualmente no assistente do universo Iron Man, mas com implementação, identidade e código próprios.

O produto deve evoluir por fases pequenas, verificáveis e documentadas.

## Princípios do produto

1. **Utilidade antes de espetáculo:** cada elemento visual ou funcional deve ajudar o usuário.
2. **Local-first:** priorizar processamento e armazenamento local sempre que viável.
3. **Gratuito na fase inicial:** usar Ollama e modelos locais, sem exigir APIs pagas, créditos ou assinaturas.
4. **Rapidez:** interface responsiva, respostas em streaming e operações não bloqueantes.
5. **Veracidade:** nunca apresentar suposições como fatos; reconhecer limites e incertezas.
6. **Evolução incremental:** uma fase só avança após testes e aceite explícito.
7. **Privacidade:** não transmitir conversas ou dados pessoais a serviços externos sem autorização explícita.

## Escopo da primeira fase

A primeira versão deve entregar somente:

- Aplicação web local.
- Interface em React.
- Integração funcional com Ollama local.
- Conversa por texto.
- Exibição de respostas em streaming, quando suportado.
- Estados de carregamento, erro, vazio e conexão.
- Layout responsivo e identidade visual coerente com a referência fornecida.
- Tratamento claro de indisponibilidade do Ollama.

## Não implementar nesta fase

- Microfone ou reconhecimento de fala.
- Wake word ou comandos de voz.
- Síntese de voz.
- Agenda Google ou Gmail (a agenda interna local foi implementada na Fase 6 — sem Google).
- Pesquisa na web ou notícias.
- Automações do sistema operacional.
- Agentes com ferramentas ou acesso irrestrito a arquivos.
- Infraestrutura em nuvem.
- Recursos 3D pesados.

## Visão futura

A arquitetura poderá receber, em fases independentes:

- Leitura e preparação de respostas para Gmail.
- Pesquisa web e consulta de notícias com fontes.
- Síntese de voz para o JARVIS falar respostas.
- Memória de longo prazo com controles de visualização, edição e exclusão.
- Automações aprovadas pelo usuário.

Esses itens são direção estratégica, não autorização para implementá-los antecipadamente.

## Critério de sucesso

Um usuário consegue abrir o JARVIS localmente, perceber se o Ollama está disponível, iniciar uma conversa, enviar mensagens, receber respostas sem travar a interface, visualizar erros recuperáveis e continuar a conversa com contexto limitado e previsível.

## Regra de escopo

Antes de adicionar qualquer recurso, classifique-o como:

- `FASE ATUAL`: necessário para o objetivo aprovado.
- `FASE FUTURA`: útil, mas explicitamente adiado.
- `FORA DO ESCOPO`: não solicitado ou incompatível com os princípios.

Não implemente itens futuros antecipadamente.