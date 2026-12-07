# NexIA

Assistente pessoal com interface web, backend Node.js e IA via [OpenRouter](https://openrouter.ai). O projeto roda localmente e também pode ser hospedado na web (um único serviço Node servindo API + frontend).

## Recursos

- Chat com streaming (respostas em tempo real)
- Respostas com voz (TTS) e **microfone** para falar com a IA (Speech-to-Text no navegador)
- Clima, notícias e hora/data com contexto real no backend
- Pesquisa web com fontes/links citados
- Exportação de respostas (TXT/MD/CSV/PDF)
- Agenda interna local (SQLite)

> Modo local via Ollama existe como fallback isolado (`NEXIA_LOCAL_MODE=true`, legado: `JARVIS_LOCAL_MODE=true`), mas o modo padrão usa OpenRouter.

## Requisitos

- Node.js **22.5+** (recomendado 22.x)
- npm 10+
- Chave OpenRouter (https://openrouter.ai/keys)

## Instalação

```powershell
cd client
npm install
cd ..```

O backend não usa dependências npm de produção.

## Configuração

1. Copie `.env.example` para `server/.env`
2. Preencha sua chave:

```env
OPENROUTER_API_KEY=sua_chave_aqui
OPENROUTER_MODEL=nvidia/nemotron-3-super-120b-a12b:free
OPENROUTER_FALLBACK_MODEL=nvidia/nemotron-3-nano-30b-a3b:free
```

> Nunca versione o arquivo `server/.env`.

## Rodar localmente

Terminal 1 (backend):

```powershell
cd server
npm run dev
```

Terminal 2 (frontend):

```powershell
cd client
npm run dev
```

Acesse: http://127.0.0.1:5173

## Build para produção / deploy

```powershell
npm --prefix client install
npm --prefix client run build
npm --prefix server start
```

No deploy (Render/Railway/Fly.io/VPS), configure:

- `HOST=0.0.0.0`
- `PORT` (a plataforma define automaticamente na maioria dos casos)
- `OPENROUTER_API_KEY`
- `OPENROUTER_MODEL`
- `OPENROUTER_FALLBACK_MODEL` (opcional)

O servidor Node serve o frontend buildado em `client/dist`.

## Microfone (voz para texto)

- Funciona no navegador com Web Speech API (Chrome/Edge/Android geralmente suportam)
- Requer permissão de microfone
- Em produção/hospedagem, use **HTTPS**

## Observações de segurança (importante para web pública)

- Não há autenticação por padrão. Se publicar publicamente, qualquer pessoa pode usar sua API e consumir créditos da OpenRouter.
- A agenda usa SQLite local no servidor (compartilhada entre usuários se não houver login).
- Rotacione a chave da OpenRouter se ela já foi exposta.
