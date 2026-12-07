---
name: jarvis-architecture
description: Guide a lightweight, maintainable local architecture for the J.A.R.V.I.S. React application and Ollama integration.
compatibility: opencode
---

# Arquitetura do J.A.R.V.I.S.

## Direção arquitetural

A primeira versão é uma aplicação local, simples e modular.

Stack preferencial:

- Frontend: React + Vite.
- Linguagem: JavaScript moderno (ES Modules).
- Backend local: Node.js com uma API HTTP pequena.
- IA: Ollama local.
- Estilização: CSS organizado por componentes e áreas.

A escolha de biblioteca de backend, como Express ou alternativa mínima, deve considerar manutenção, streaming, compatibilidade e número de dependências.

Não adicionar camadas sem necessidade.

## Por que utilizar um backend intermediário?

- Centralizar URL, modelo e parâmetros do Ollama.
- Evitar acoplamento da interface à API interna do Ollama.
- Tratar streaming, timeout, cancelamento e erros.
- Permitir evolução futura para outros provedores.
- Evitar expor controles internos desnecessários.

O backend não deve funcionar como proxy genérico para qualquer URL.

## Separação sugerida

```text
client/
  src/
    components/
    pages/
    services/
    hooks/
    styles/

server/
  src/
    routes/
    services/
    config/
    middleware/

docs/
```

Não force essa estrutura se o repositório já tiver uma organização melhor. Primeiro inspecione e proponha.
Fluxo de mensagem
1. O usuário envia texto pela interface.
2. O frontend valida a entrada.
3. O frontend chama o backend local.
4. O backend valida o payload.
5. O backend chama o Ollama.
6. Os fragmentos da resposta são enviados ao frontend.
7. O frontend atualiza a resposta progressivamente.
Contratos e limites
- Defina contratos JSON explícitos.
- Use identificadores estáveis para mensagens.
- Limite tamanho das mensagens.
- Limite o histórico enviado ao modelo.
- Não permita que o frontend escolha URLs arbitrárias.
- O servidor deve escutar em 127.0.0.1 por padrão.
- Configure CORS apenas para a origem local esperada.
- Não introduza microserviços, filas ou banco remoto.
Configuração
- URL do Ollama e modelo devem ser configuráveis.
- Forneça .env.example sem segredos.
- Nunca versionar tokens ou dados pessoais.
- Validar configuração na inicialização.
Persistência
O histórico de chat permanece em memória no navegador. A agenda usa persistência
própria em SQLite local (`node:sqlite` nativo, zero dependências) aprovada na
Fase 6 — sempre o mais simples e local possível, arquivo fora do repositório.
Evolução
Integrações futuras devem entrar por módulos separados:
- Gmail.
- Pesquisa web.
- Síntese de voz.
(A agenda interna já foi implementada — Fase 6 — não recriar integração Google.)
Não implementar adaptadores vazios ou abstrações especulativas na primeira fase.