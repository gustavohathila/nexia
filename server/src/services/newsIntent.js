import { normalizeText } from "./weatherIntent.js";

/**
 * Detector determinístico de intenção de notícias — Fase 4.2, Etapa B.
 *
 * Espelho de `weatherIntent.js`: funções puras, sem LLM, sem rede, sem estado
 * e sem dependências novas (a normalização `normalizeText` é REUTILIZADA da
 * Fase 4.1 — docs/PLANEJAMENTO-FASE4.2-NOTICIAS.md §8.2).
 *
 * Regras (§8.2 — falsos positivos evitados por construção):
 * - Marcadores fortes ("notícias", "manchetes", "rss", "feed", "últimas
 *   novidades", "principais notícias") ativam sozinhos.
 * - Tópicos ("ia", "tecnologia", "segurança", "programação", "java"...)
 *   sozinhos NUNCA ativam — "eu ia fazer" e "qual a melhor linguagem?" não
 *   podem virar consulta de notícias.
 * - Palavras intermediárias ("novidades", "o que aconteceu", "resuma") só
 *   ativam JUNTO de um tópico conhecido (ou de contexto de atualidade, no
 *   caso de "o que aconteceu hoje?").
 * - Anulações explícitas ("resuma esse texto/explicação") não ativam.
 *
 * Retorno: `null` (sem intenção → chat idêntico ao atual, zero custo) ou
 * `{ category, q }` com os filtros repassados ao serviço `getNews`.
 *
 * Precedência de filtro: quando há TÓPICO TERMO ("java", "openai"...) ele vira
 * `q` e a categoria vai para "all" — a combinação de filtros encolheria o
 * resultado sem acrescentar precisão ao pedido do usuário.
 */

// Marcadores fortes: sozinhos já indicam pedido de notícias (§8.2).
const STRONG_RE =
  /\b(?:noticia|noticias|manchete|manchetes|rss|feeds?)\b|\bultimas novidades\b|\bprincipais noticias\b/;

// Palavras intermediárias: só contam junto de um tópico conhecido.
const MID_RE = /\b(?:novidades|novidade|o que aconteceu|aconteceu|resuma|resumir|resume)\b/;

// "o que aconteceu" sem tópico só ativa com contexto de atualidade.
const OQUEACONTECEU_RE = /\b(?:o que aconteceu|aconteceu)\b/;
const ATUAL_RE =
  /\b(?:hoje|agora|agora mesmo|ultima hora|ultimas horas|esta semana|nesta semana|recentemente|recente|ontem|do dia)\b/;

// Anulações: pedidos que NÃO são de notícias mesmo com palavra-chave por perto.
const ANUL_RE =
  /\b(?:resuma|resumir|resume|sintetize|explique)\s+(?:esse|esta|este|o|aquilo|a)\s+(?:texto|explicacao|conteudo|artigo|paragrafo|codigo|video|documento|mensagem|questao|prova|aula)\b/;

/**
 * Tópicos de categoria → filtro `category` do endpoint. A ordem é a
 * PRIORIDADE (security → ai → dev → tech, espelhando `classifyItem`).
 */
const CATEGORY_TOPICS = [
  {
    category: "security",
    topics: [
      "ciberseguranca",
      "seguranca da informacao",
      "seguranca",
      "ciberataque",
      "vazamento de dados",
      "vulnerabilidade",
    ],
  },
  {
    category: "ai",
    topics: [
      "inteligencia artificial",
      "ia generativa",
      "aprendizado de maquina",
      "machine learning",
      "redes neurais",
      "ia",
      "ai",
    ],
  },
  {
    category: "dev",
    topics: [
      "programacao",
      "programador",
      "programadores",
      "desenvolvedor",
      "desenvolvedores",
      "desenvolvimento",
      "engenharia de software",
      "codigo-fonte",
    ],
  },
  {
    category: "tech",
    topics: ["mundo da tecnologia", "tecnologias", "tecnologia", "inovacao", "tech"],
  },
];

/**
 * Tópicos termo → filtro `q` (busca accent-insensitive no serviço).
 * São nomes específicos (linguagens, plataformas, empresas, produtos), nunca
 * domínios amplos — estes viram categoria.
 */
const TERM_TOPICS = [
  "javascript",
  "typescript",
  "python",
  "java",
  "kotlin",
  "swift",
  "rust",
  "golang",
  "php",
  "ruby",
  "sql",
  "android",
  "ios",
  "windows",
  "linux",
  "macos",
  "ubuntu",
  "docker",
  "kubernetes",
  "github",
  "gitlab",
  "chatgpt",
  "openai",
  "gemini",
  "claude",
  "copilot",
  "deepseek",
  "mistral",
  "grok",
  "google",
  "microsoft",
  "apple",
  "nvidia",
  "intel",
  "tesla",
  "spacex",
  "nasa",
  "bitcoin",
  "ethereum",
];

/** Busca por termo com bordas não-alfanuméricas (nunca casa dentro de palavra). */
function hasTerm(text, term) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(text);
}

/** Primeira categoria cujo tópico aparece (prioridade security → tech). */
function findCategory(text) {
  for (const entry of CATEGORY_TOPICS) {
    if (entry.topics.some((topic) => hasTerm(text, topic))) return entry.category;
  }
  return null;
}

/** Primeiro tópico termo encontrado (ordem = prioridade da lista). */
function findTerm(text) {
  return TERM_TOPICS.find((topic) => hasTerm(text, topic)) ?? null;
}

/**
 * Detecta intenção de notícias na mensagem.
 *
 * @param {string} text mensagem do usuário
 * @returns {null | {category: "all"|"tech"|"ai"|"dev"|"security", q: string|null}}
 *   `null` = sem intenção de notícias (nenhum dado injetado, chat intacto).
 */
export function detectNewsIntent(text) {
  const t = normalizeText(text);
  if (!t) return null;

  const strong = STRONG_RE.test(t);
  const mid = MID_RE.test(t);
  const category = findCategory(t);
  const term = findTerm(t);
  const hasTopic = category !== null || term !== null;

  let active = false;
  if (strong) active = true;
  else if (mid && hasTopic) active = true;
  else if (mid && OQUEACONTECEU_RE.test(t) && ATUAL_RE.test(t)) active = true;
  if (!active) return null;

  // Pedido que não é de notícias ("resuma esse texto...") e nenhuma palavra
  // forte inequívoca na mesma mensagem.
  if (!strong && ANUL_RE.test(t)) return null;

  if (term) return { category: "all", q: term };
  return { category: category ?? "all", q: null };
}
