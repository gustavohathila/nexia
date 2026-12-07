---
name: jarvis-security-privacy
description: Apply local-first security, privacy, secrets handling, and safe boundaries to J.A.R.V.I.S. development.
compatibility: opencode
---

# Segurança e privacidade

## Padrão local

- Executar frontend e backend em loopback por padrão.
- Não expor portas para a rede local ou internet sem autorização.
- Não criar telemetria externa.
- Não enviar conversas a serviços externos na primeira fase.
- Não coletar mais dados do que o recurso precisa.

## Segredos e arquivos locais

- Nunca colocar tokens, senhas ou chaves OAuth no código.
- Manter .env, tokens, bancos locais e dados pessoais fora do Git.
- Fornecer .env.example sem segredos.
- Verificar .gitignore.
- Nunca imprimir segredos em logs ou relatórios.
- Não sincronizar automaticamente bancos SQLite/WAL ou tokens por OneDrive sem avaliar riscos e obter decisão do usuário.
- O banco da agenda (`agenda.db`) fica em `%LOCALAPPDATA%\JARVIS\` — fora do repositório e do OneDrive. Backup apenas manual e explícito, com o backend parado.

## API local

- Validar payloads e limites de tamanho.
- Restringir CORS à origem esperada.
- Não criar endpoint genérico de proxy.
- Não aceitar URLs arbitrárias enviadas pelo cliente.
- Não executar comandos de shell a partir do conteúdo produzido pelo modelo.
- Não permitir que o modelo acesse arquivos ou e-mail na primeira fase.
- A agenda é acessível ao modelo só por blocos determinísticos gerados no backend; o modelo nunca executa SQL nem escolhe parâmetros de escrita sozinho.

## Conversas

- Explicar onde o histórico fica armazenado.
- Definir se o histórico é temporário ou persistente antes de implementar persistência.
- Não registrar conteúdo das conversas em logs por padrão.
- Se persistência for implementada, oferecer exclusão clara e documentar localização e formato.

## Integrações

Agenda já é interna (Fase 6 — SQLite local, sem OAuth). Integrações externas
futuras (Gmail, web, TTS) exigirão fases próprias:

- Permissões mínimas.
- OAuth oficial quando aplicável.
- Tokens protegidos e excluídos do Git.
- Escopos somente leitura inicialmente.
- Confirmação humana antes de enviar e-mails, alterar eventos ou executar ações externas.
- Fontes e links para informações obtidas na web.

## Resposta a incidentes

Se detectar segredo versionado ou exposto:

1. Não reproduzir o valor.
2. Informar o caminho e o risco sem revelar o segredo.
3. Recomendar revogação ou rotação.
4. Não apagar ou reescrever histórico Git sem autorização.