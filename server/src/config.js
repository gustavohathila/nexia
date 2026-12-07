import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvFile } from "./loadEnv.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Carrega server/.env (ou .env da raiz) antes de ler as variáveis.
// O ambiente real sempre vence sobre o arquivo (loadEnv não sobrescreve).
const loadedEnvPath = loadEnvFile();

const DEFAULTS = {
  PORT: 3001,
  HOST: "127.0.0.1",
  // Modo local (Fase 2) — preservado e isolado, ativado apenas com
  // NexIA_LOCAL_MODE=true. Fora dele, o OpenRouter é o único provedor.
  OLLAMA_URL: "http://127.0.0.1:11434",
  OLLAMA_MODEL: "gemma4:e2b-it-q4_K_M",
  // OpenRouter — Fase 3: provedor padrão. Sem chave/modelo configurados,
  // nenhuma chamada ocorre: as requisições respondem OPENROUTER_CONFIG.
  OPENROUTER_ENABLED: "true",
  OPENROUTER_API_KEY: "",
  OPENROUTER_MODEL: "",
  OPENROUTER_FALLBACK_MODEL: "",
  OPENROUTER_URL: "https://openrouter.ai/api/v1",
  // Open-Meteo — Fase 4.1: serviço meteorológico (API pública, sem chave).
  WEATHER_ENABLED: "true",
  WEATHER_URL: "https://api.open-meteo.com/v1/forecast",
  WEATHER_TTL_MS: "600000",
  WEATHER_TIMEOUT_MS: "5000",
  WEATHER_MIN_INTERVAL_MS: "60000",
  // Notícias — Fase 4.2: feeds RSS públicos (sem chave, sem assinatura).
  // Padrões seguros: nenhum `.env` novo é obrigatório para o serviço.
  NEWS_ENABLED: "true",
  NEWS_TTL_MS: "900000", // 15 min (por fonte)
  NEWS_TIMEOUT_MS: "5000",
  NEWS_MIN_INTERVAL_MS: "60000",
  NEWS_MAX_AGE_HOURS: "168", // 7 dias
  NEWS_MAX_ITEMS: "60",
  NEWS_MAX_ITEMS_PER_SOURCE: "15",
  NEWS_MAX_BYTES: "1572864", // 1,5 MB por resposta de feed
  NEWS_FEEDS: "", // vazio → lista padrão (services/news.js)
  // Leitura de matérias (GET /api/news/article) — padrões seguros também:
  NEWS_ARTICLE_TIMEOUT_MS: "8000",
  NEWS_ARTICLE_MAX_BYTES: "1572864", // 1,5 MB por página
  NEWS_ARTICLE_CACHE_TTL_MS: "900000", // 15 min por URL
  NEWS_ARTICLE_MAX_REDIRECTS: "3",
  // Voz — Fase 7: ElevenLabs (TTS). DESATIVADO por padrão: sem `.env` novo
  // o chat textual segue funcionando exatamente como antes.
  ELEVENLABS_ENABLED: "false",
  ELEVENLABS_API_KEY: "",
  ELEVENLABS_VOICE_ID: "",
  ELEVENLABS_MODEL_ID: "eleven_flash_v2_5",
  ELEVENLABS_URL: "https://api.elevenlabs.io",
  ELEVENLABS_TIMEOUT_MS: "20000",
  ELEVENLABS_MAX_CHARS: "2000",
  ELEVENLABS_MAX_CONCURRENT: "2",
  ELEVENLABS_OUTPUT_FORMAT: "mp3_22050_32",
  // Voz — Edge-TTS como mecanismo PRINCIPAL (migração). O interpretador Python
  // e o pacote edge-tts são pré-instalados no ambiente: o backend apenas os
  // invoca (nenhuma dependência npm nova, nenhum download pelo app).
  TTS_PRIMARY_PROVIDER: "edge", // edge | elevenlabs | none
  TTS_FALLBACK_PROVIDER: "elevenlabs", // edge | elevenlabs | none
  EDGE_TTS_VOICE: "pt-BR-AntonioNeural",
  EDGE_TTS_TIMEOUT_MS: "20000",
  EDGE_TTS_PYTHON: "", // vazio → auto (sonda `py` e depois `python`)
  EDGE_TTS_CACHE_DIR: "", // vazio → nexia/data/tts-cache (fora de src/)
  EDGE_TTS_CACHE_TTL_MS: "2592000000", // 30 dias
  EDGE_TTS_CACHE_MAX_FILES: "200",
  // Agenda interna — Fase 6: SQLite local (node:sqlite), 100% offline.
  // Nenhum `.env` novo é obrigatório: os padrões já funcionam.
  AGENDA_ENABLED: "true",
  // Vazio → %LOCALAPPDATA%\NexIA\agenda.db (FORA do projeto/OneDrive).
  AGENDA_DB_FILE: "",
  AGENDA_PENDING_TTL_MS: "300000", // validade da confirmação (5 min)
  AGENDA_TIMEZONE: "America/Fortaleza",
  // Protocolo de inicialização (Fase 8) — música de fundo LOCAL e opcional.
  // Caminho de um arquivo de áudio já licenciado pelo usuário no próprio
  // disco. Vazio (padrão) → a rota responde MUSIC_NOT_CONFIGURED e o
  // protocolo segue sem música. Nenhum download, nenhuma chave nova.
  BRIEFING_MUSIC_FILE: "",
};

function parseBool(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  return String(value).trim().toLowerCase() === "true";
}

function parsePositiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function readEnv() {
  return {
    port: Number(process.env.PORT ?? DEFAULTS.PORT),
    host: process.env.HOST ?? DEFAULTS.HOST,
    // Fase 3: modo local vira opt-in explícito (rollback manual da migração).
    localMode: parseBool(process.env.NEXIA_LOCAL_MODE ?? process.env.JARVIS_LOCAL_MODE, false),
    ollamaUrl: (process.env.OLLAMA_URL ?? DEFAULTS.OLLAMA_URL).replace(/\/+$/, ""),
    ollamaModel: process.env.OLLAMA_MODEL ?? DEFAULTS.OLLAMA_MODEL,
    // Registry central de modelos: evita nomes espalhados pelo código.
    models: {
      default: process.env.OLLAMA_MODEL ?? DEFAULTS.OLLAMA_MODEL,
      comparison: ["qwen3.5:0.8b", "qwen3.5:2b", "qwen3.5:4b"],
    },
    openRouter: {
      enabled: parseBool(process.env.OPENROUTER_ENABLED, true),
      // A chave fica exclusivamente no backend: nunca é enviada ao frontend
      // nem incluída em logs/mensagens de erro.
      apiKey: process.env.OPENROUTER_API_KEY ?? DEFAULTS.OPENROUTER_API_KEY,
      model: process.env.OPENROUTER_MODEL ?? DEFAULTS.OPENROUTER_MODEL,
      // Fallback DENTRO do OpenRouter (rota oficial "models"), nunca local.
      fallbackModel: process.env.OPENROUTER_FALLBACK_MODEL ?? DEFAULTS.OPENROUTER_FALLBACK_MODEL,
      url: (process.env.OPENROUTER_URL ?? DEFAULTS.OPENROUTER_URL).replace(/\/+$/, ""),
      // Timeout de conexão/estabelecimento (fase pré-stream).
      connectTimeoutMs: parsePositiveInt(process.env.OPENROUTER_CONNECT_TIMEOUT_MS, 10000),
      // Timeout de inatividade durante o stream (entre chunks).
      timeoutMs: parsePositiveInt(process.env.OPENROUTER_TIMEOUT_MS, 45000),
      // Teto de tokens de saída por requisição (controle de custo). 0 = sem teto.
      maxTokens: parsePositiveInt(process.env.OPENROUTER_MAX_TOKENS, 0),
    },
    // Fase 4.1 — meteorológico (Open-Meteo). Padrões seguros: nenhum
    // `.env` novo é obrigatório para o serviço funcionar.
    weather: {
      enabled: parseBool(process.env.WEATHER_ENABLED, true),
      url: (process.env.WEATHER_URL ?? DEFAULTS.WEATHER_URL).replace(/\/+$/, ""),
      // TTL do cache em memória (10 min).
      ttlMs: parsePositiveInt(process.env.WEATHER_TTL_MS, 600000),
      // Timeout de conexão/leitura da resposta.
      timeoutMs: parsePositiveInt(process.env.WEATHER_TIMEOUT_MS, 5000),
      // Intervalo mínimo entre chamadas upstream (anti-rajada).
      minIntervalMs: parsePositiveInt(process.env.WEATHER_MIN_INTERVAL_MS, 60000),
    },
    // Fase 4.2 — notícias (feeds RSS públicos). Padrões seguros: nenhum
    // `.env` novo é obrigatório e a lista padrão vive em services/news.js.
    news: {
      enabled: parseBool(process.env.NEWS_ENABLED, true),
      // TTL do cache em memória POR FONTE (15 min).
      ttlMs: parsePositiveInt(process.env.NEWS_TTL_MS, 900000),
      // Timeout por requisição a um feed.
      timeoutMs: parsePositiveInt(process.env.NEWS_TIMEOUT_MS, 5000),
      // Intervalo mínimo entre novas tentativas por fonte (anti-rajada).
      minIntervalMs: parsePositiveInt(process.env.NEWS_MIN_INTERVAL_MS, 60000),
      // Idade máxima aceita por notícia (horas). 0 = não filtra.
      maxAgeHours: parsePositiveInt(process.env.NEWS_MAX_AGE_HOURS, 168),
      // Tetos de itens (total e por fonte) e de bytes lidos por feed.
      maxItems: parsePositiveInt(process.env.NEWS_MAX_ITEMS, 60),
      maxItemsPerSource: parsePositiveInt(process.env.NEWS_MAX_ITEMS_PER_SOURCE, 15),
      maxBytes: parsePositiveInt(process.env.NEWS_MAX_BYTES, 1572864),
      // Lista opcional de feeds (URLs https separadas por vírgula).
      // Vazia → lista padrão do serviço. Cada URL não conhecida recebe
      // metadados genéricos (nome = host, categoria = tech).
      feeds: (process.env.NEWS_FEEDS ?? DEFAULTS.NEWS_FEEDS)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      // Leitura de matérias (Tier 2: extração da página pública). Todos os
      // valores têm padrão seguro — nenhum `.env` novo é obrigatório.
      articleTimeoutMs: parsePositiveInt(process.env.NEWS_ARTICLE_TIMEOUT_MS, 8000),
      articleMaxBytes: parsePositiveInt(process.env.NEWS_ARTICLE_MAX_BYTES, 1572864),
      articleCacheTtlMs: parsePositiveInt(process.env.NEWS_ARTICLE_CACHE_TTL_MS, 900000),
      articleMaxRedirects: parsePositiveInt(process.env.NEWS_ARTICLE_MAX_REDIRECTS, 3),
    },
    allowedOrigins: [
      "http://127.0.0.1:5173",
      "http://localhost:5173",
      "http://127.0.0.1:3001",
      "http://localhost:3001",
    ],
    // Agenda interna — Fase 6: SQLite local, sem rede, sem credenciais.
    // O modelo nunca lê este bloco: só o backend (routes/services).
    agenda: {
      enabled: parseBool(process.env.AGENDA_ENABLED, true),
      // Caminho do banco (vazio → %LOCALAPPDATA%\NexIA\agenda.db).
      dbFile: (process.env.AGENDA_DB_FILE ?? DEFAULTS.AGENDA_DB_FILE).trim(),
      // Validade da confirmação de operação (5 min).
      pendingTtlMs: parsePositiveInt(process.env.AGENDA_PENDING_TTL_MS, 300000),
      // Fuso fixo das datas exibidas/armazenadas.
      timezone: (process.env.AGENDA_TIMEZONE ?? DEFAULTS.AGENDA_TIMEZONE).trim() || "America/Fortaleza",
    },
    // Protocolo de inicialização (Fase 8) — áudio de fundo local. O caminho
    // vem EXCLUSIVAMENTE do ambiente do backend: nunca de input do cliente.
    briefing: {
      musicFile: (process.env.BRIEFING_MUSIC_FILE ?? DEFAULTS.BRIEFING_MUSIC_FILE).trim(),
    },
    // Voz (Fase 7) — ElevenLabs TTS. A chave fica SÓ no backend (mesma regra
    // do OpenRouter): nunca sai em resposta, evento NDJSON ou log.
    elevenlabs: {
      enabled: parseBool(process.env.ELEVENLABS_ENABLED, false),
      apiKey: (process.env.ELEVENLABS_API_KEY ?? DEFAULTS.ELEVENLABS_API_KEY).trim(),
      voiceId: (process.env.ELEVENLABS_VOICE_ID ?? DEFAULTS.ELEVENLABS_VOICE_ID).trim(),
      modelId:
        (process.env.ELEVENLABS_MODEL_ID ?? DEFAULTS.ELEVENLABS_MODEL_ID).trim() ||
        "eleven_flash_v2_5",
      url: (process.env.ELEVENLABS_URL ?? DEFAULTS.ELEVENLABS_URL).replace(/\/+$/, ""),
      timeoutMs: parsePositiveInt(process.env.ELEVENLABS_TIMEOUT_MS, 20000),
      // Teto de caracteres por requisição de síntese (muito abaixo do limite
      // do modelo — controla latência e consumo de créditos do plano free).
      maxChars: parsePositiveInt(process.env.ELEVENLABS_MAX_CHARS, 2000),
      // Requisições de áudio simultâneas (fila local, sem rajadas).
      maxConcurrent: parsePositiveInt(process.env.ELEVENLABS_MAX_CONCURRENT, 2),
      // mp3_22050_32: menor peso, disponível em todos os planos.
      outputFormat:
        (process.env.ELEVENLABS_OUTPUT_FORMAT ?? DEFAULTS.ELEVENLABS_OUTPUT_FORMAT).trim() ||
        "mp3_22050_32",
      // Cooldown do bloqueio de conta (HTTP 402/créditos): durante o período,
      // novas sínteses falham rápido sem nova chamada à API. Não é variável
      // de ambiente — os testes ajustam este valor diretamente.
      blockCooldownMs: 600000, // 10 min
    },
    // Ordem dos provedores de voz (migração Edge-TTS): a cadeia percorre
    // primary → fallback. `none` desativa uma posição. Ver services/ttsChain.js.
    tts: {
      primary: (process.env.TTS_PRIMARY_PROVIDER ?? DEFAULTS.TTS_PRIMARY_PROVIDER)
        .trim()
        .toLowerCase() || "edge",
      fallback: (process.env.TTS_FALLBACK_PROVIDER ?? DEFAULTS.TTS_FALLBACK_PROVIDER)
        .trim()
        .toLowerCase() || "elevenlabs",
    },
    // Edge-TTS (mecanismo principal): invoca o driver progressivo
    // `edgeStream.py` (Communicate.stream) por processo — um novo por frase,
    // sem processo Python persistente e com entrega de bytes desde o 1º
    // fragmento. O caminho do cache fica FORA das pastas de código-fonte
    // (nexia/data/tts-cache por padrão).
    edgeTts: {
      voice: (process.env.EDGE_TTS_VOICE ?? DEFAULTS.EDGE_TTS_VOICE).trim() || "pt-BR-AntonioNeural",
      timeoutMs: parsePositiveInt(process.env.EDGE_TTS_TIMEOUT_MS, 20000),
      // Vazio → auto-descoberta (EDGE_TTS_PYTHON, depois `py`, depois `python`).
      python: (process.env.EDGE_TTS_PYTHON ?? DEFAULTS.EDGE_TTS_PYTHON).trim(),
      // Vazio → nexia/data/tts-cache (relativo a este arquivo, não ao CWD).
      cacheDir:
        (process.env.EDGE_TTS_CACHE_DIR ?? DEFAULTS.EDGE_TTS_CACHE_DIR).trim() ||
        path.resolve(__dirname, "../../data/tts-cache"),
      cacheTtlMs: parsePositiveInt(process.env.EDGE_TTS_CACHE_TTL_MS, 2592000000),
      cacheMaxFiles: parsePositiveInt(process.env.EDGE_TTS_CACHE_MAX_FILES, 200),
    },
    limits: {
      maxMessages: 40,
      maxContentLength: 8000,
      maxConcurrentChats: 2,
    },
    generation: {
      numCtx: 4096,
      // Spec da Fase 2 pede 0.5–0.6; a doc oficial do Gemma 4 sugere 1.0 com
      // top_p=0.95 e top_k=64. Decisão: 0.55 + top_p/top_k oficiais (registrado
      // em docs/FASE2.md). keep_alive de 5 min mantém apenas um modelo carregado.
      temperature: 0.55,
      topP: 0.95,
      topK: 64,
      keepAlive: "5m",
      idleTimeoutMs: 90000,
      // Limite de geração adaptativo conforme o tipo de solicitação.
      profiles: {
        brief: 160,
        simple: 420,
        detailed: 1024,
      },
    },
    healthTimeoutMs: 4000,
    envFile: loadedEnvPath,
  };
}

function validateConfig(config) {
  const errors = [];
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    errors.push(`PORT inválido: ${process.env.PORT}`);
  }
  if (config.localMode) {
    try {
      const parsed = new URL(config.ollamaUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        errors.push(`OLLAMA_URL deve ser http(s): ${config.ollamaUrl}`);
      }
    } catch {
      errors.push(`OLLAMA_URL inválida: ${config.ollamaUrl}`);
    }
  }
  if (config.openRouter.enabled && !config.localMode) {
    try {
      const parsed = new URL(config.openRouter.url);
      if (parsed.protocol !== "https:") {
        errors.push(`OPENROUTER_URL deve ser https: ${config.openRouter.url}`);
      }
    } catch {
      errors.push(`OPENROUTER_URL inválida: ${config.openRouter.url}`);
    }
    // Erro de configuração: ativado sem chave/modelo. Não aborta o servidor;
    // o roteador responde OPENROUTER_CONFIG de forma explícita, sem fallback.
    if (!config.openRouter.apiKey) {
      console.warn("[config] OPENROUTER_API_KEY não configurada. As requisições responderão OPENROUTER_CONFIG até a chave ser definida.");
    }
    if (!config.openRouter.model) {
      console.warn("[config] OPENROUTER_MODEL não configurado. As requisições responderão OPENROUTER_CONFIG até o modelo ser definido.");
    }
  }
  if (config.weather.enabled) {
    try {
      const parsed = new URL(config.weather.url);
      if (parsed.protocol !== "https:") {
        errors.push(`WEATHER_URL deve ser https: ${config.weather.url}`);
      }
    } catch {
      errors.push(`WEATHER_URL inválida: ${config.weather.url}`);
    }
  }
  if (config.news.enabled) {
    for (const feed of config.news.feeds) {
      try {
        const parsed = new URL(feed);
        if (parsed.protocol !== "https:") {
          errors.push(`NEWS_FEEDS deve usar https: ${feed}`);
        }
      } catch {
        errors.push(`NEWS_FEEDS inválida: ${feed}`);
      }
    }
  }
  if (config.elevenlabs.enabled) {
    try {
      const parsed = new URL(config.elevenlabs.url);
      if (parsed.protocol !== "https:") {
        errors.push(`ELEVENLABS_URL deve ser https: ${config.elevenlabs.url}`);
      }
    } catch {
      errors.push(`ELEVENLABS_URL inválida: ${config.elevenlabs.url}`);
    }
    // Sem chave/voice o servidor NÃO aborta: a rota de voz responde
    // TTS_NOT_CONFIGURED e o chat textual segue normal.
    if (!config.elevenlabs.apiKey) {
      console.warn("[config] ELEVENLABS_API_KEY não configurada. A síntese de voz responderá TTS_NOT_CONFIGURED até a chave ser definida.");
    }
    if (!config.elevenlabs.voiceId) {
      console.warn("[config] ELEVENLABS_VOICE_ID não configurado. A síntese de voz responderá TTS_NOT_CONFIGURED até o voice ID ser definido.");
    }
  }
  // Cadeia de provedores de voz: apenas valores conhecidos. Typo vira erro
  // explícito na inicialização (nunca coerção silenciosa).
  const validProviders = new Set(["edge", "elevenlabs", "none"]);
  if (!validProviders.has(config.tts.primary)) {
    errors.push(
      `TTS_PRIMARY_PROVIDER inválido: ${process.env.TTS_PRIMARY_PROVIDER} (use edge|elevenlabs|none)`
    );
  }
  if (!validProviders.has(config.tts.fallback)) {
    errors.push(
      `TTS_FALLBACK_PROVIDER inválido: ${process.env.TTS_FALLBACK_PROVIDER} (use edge|elevenlabs|none)`
    );
  }
  if (
    validProviders.has(config.tts.primary) &&
    config.tts.primary !== "none" &&
    config.tts.primary === config.tts.fallback
  ) {
    console.warn(
      `[config] TTS_PRIMARY_PROVIDER e TTS_FALLBACK_PROVIDER são iguais (${config.tts.primary}) — a cadeia terá um único provedor.`
    );
  }
  if (errors.length > 0) {
    for (const error of errors) console.error(`[config] ${error}`);
    console.error("[config] Corrija as variáveis de ambiente antes de iniciar.");
    process.exit(1);
  }
}

export const config = readEnv();
validateConfig(config);
