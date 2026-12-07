import { CITIES } from "./weather.js";

/**
 * Detector determinístico de intenção meteorológica — Fase 4.1, Etapa B.
 *
 * Funções puras: sem LLM, sem rede, sem estado, sem dependências novas.
 * Reconhece quando a mensagem do usuário precisa de dados de clima e qual
 * (quais) cidade(s) foram citadas — incluindo cidades FORA do escopo, que
 * devem ser sinalizadas em vez de substituídas silenciosamente pela padrão.
 *
 * Estratégia (falsos positivos evitados por construção):
 * - "tempo" sozinho NÃO ativa: só contam expressões climáticas fixas
 *   ("como está o tempo", "previsão do tempo", "tempo hoje/amanhã").
 * - Exceção explícita para duração ("quanto tempo demora...", "tempo de
 *   estudo") — mesmo quando uma expressão fixa casasse por acidente.
 * - Marcadores fortes (clima, temperatura, chuva, vento...) ativam direto.
 * - Nunca presume localização do usuário: sem cidade explícita → Maracanaú
 *   apenas quando a intenção climática já está clara.
 */

const SUPPORTED_IDS = Object.keys(CITIES); // ["maracanau", "pacatuba", "fortaleza"]
const DEFAULT_CITY = SUPPORTED_IDS[0];

/**
 * Cidades fora do escopo (capitais + Ceará e região). `key` é a forma
 * normalizada para busca; `label` é como aparece no bloco para o Gemini.
 * Detectadas com preposição/contexto geográfico para evitar falsos positivos
 * ("feliz Natal", "orgulho de Vitória"...).
 */
const UNSUPPORTED = [
  { key: "sao paulo", label: "São Paulo" },
  { key: "rio de janeiro", label: "Rio de Janeiro" },
  { key: "belo horizonte", label: "Belo Horizonte" },
  { key: "juazeiro do norte", label: "Juazeiro do Norte" },
  { key: "sao goncalo do amarante", label: "São Gonçalo do Amarante" },
  { key: "sao luis", label: "São Luís" },
  { key: "porto alegre", label: "Porto Alegre" },
  { key: "florianopolis", label: "Florianópolis" },
  { key: "joao pessoa", label: "João Pessoa" },
  { key: "porto velho", label: "Porto Velho" },
  { key: "rio branco", label: "Rio Branco" },
  { key: "salvador", label: "Salvador" },
  { key: "recife", label: "Recife" },
  { key: "manaus", label: "Manaus" },
  { key: "curitiba", label: "Curitiba" },
  { key: "goiania", label: "Goiânia" },
  { key: "vitoria", label: "Vitória" },
  { key: "maceio", label: "Maceió" },
  { key: "aracaju", label: "Aracaju" },
  { key: "cuiaba", label: "Cuiabá" },
  { key: "palmas", label: "Palmas" },
  { key: "macapa", label: "Macapá" },
  { key: "boavista", label: "Boa Vista" },
  { key: "campinas", label: "Campinas" },
  { key: "santos", label: "Santos" },
  { key: "juazeiro", label: "Juazeiro" },
  { key: "sobral", label: "Sobral" },
  { key: "caucaia", label: "Caucaia" },
  { key: "aquiraz", label: "Aquiraz" },
  { key: "eusebio", label: "Eusébio" },
  { key: "maranguape", label: "Maranguape" },
  { key: "crato", label: "Crato" },
  { key: "barbalha", label: "Barbalha" },
  { key: "aracati", label: "Aracati" },
  { key: "iguatu", label: "Iguatu" },
  { key: "quixada", label: "Quixadá" },
  { key: "crateus", label: "Crateús" },
  { key: "taua", label: "Tauá" },
  { key: "mossoro", label: "Mossoró" },
  { key: "paracuru", label: "Paracuru" },
  { key: "natal", label: "Natal" },
].filter((c, i, arr) => arr.findIndex((x) => x.key === c.key) === i);

// Contexto geográfico antes da cidade não suportada.
const GEO_PREP = "(?:em|para|de|do|da|no|na|entre|sobre|ate|compare|com|ou|vs|e)";

// Marcadores fortes: sozinhos já indicam intenção meteorológica.
const STRONG_RE =
  /\b(?:clima|temperatura|previsao|chover|chova|chovendo|chuva|chuvoso|chuvosa|sensacao termica|umidade|garoa|garoas|nevoeiro|neblina|tempestade|vento|uv|graus)\b/;

// "tempo" só conta em expressões climáticas fixas — nunca palavra isolada.
const TEMPO_RE =
  /como\s+(?:esta|estava|estara|vai estar|vai ficar)\s+(?:o\s+)?tempo\b|previsao do tempo|\btempo\s+(?:hoje|agora|amanha|para hoje|para amanha|nesta semana)\b/;

// Calidade percebida do ar/temperatura em contextos inequívocos.
const WEATHER_ADJ_RE =
  /\b(?:faz|fazendo|fara|fazer)\s+(?:muito\s+)?(?:calor|frio)\b|\besta\s+(?:muito\s+)?(?:calor|frio|quente)\b|\btempo\s+(?:quente|frio)\b/;

// Duração/uso não meteorológico do "tempo" — anula ativação por engano.
const NON_WEATHER_RE =
  /\b(?:quanto tempo|tempo\s+(?:demora|leva|livre|de estudo|de trabalho|certo|suficiente|para estudar|para aprender)|hora de)\b/;

// Todas as três cidades ("compare as três cidades", "3 cidades"...).
const THREE_RE = /\b(?:tres|3)\s+cidades\b|\btodas as cidades\b/;

/** Normalização: caixa, acentos e espaços (NFD + remoção de marcas). */
export function normalizeText(raw) {
  return String(raw ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRe(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Cidades suportadas citadas (ordem canônica, sem exigir preposição). */
function findSupported(text) {
  return SUPPORTED_IDS.filter((id) => new RegExp(`\\b${id}\\b`).test(text));
}

/**
 * Cidades não suportadas citadas com contexto geográfico.
 * Nome mais longo vence ("Juazeiro do Norte" não vira "Juazeiro").
 */
function findUnsupported(text) {
  const found = [];
  const ranges = [];
  const sorted = [...UNSUPPORTED].sort((a, b) => b.key.length - a.key.length);
  for (const { key, label } of sorted) {
    const match = new RegExp(`\\b${GEO_PREP}\\s+${escapeRe(key)}\\b`).exec(text);
    if (!match) continue;
    const start = match.index;
    const end = match.index + match[0].length;
    if (ranges.some(([s, e]) => start < e && s < end)) continue;
    ranges.push([start, end]);
    if (!found.includes(label)) found.push(label);
  }
  return found;
}

/**
 * Detecta intenção meteorológica na mensagem.
 *
 * @param {string} text mensagem do usuário
 * @returns {null | {supported: string[], unsupported: string[], allCities: boolean, usedDefault: boolean}}
 *   `null` = sem intenção de clima (nenhum custo, nenhum dado injetado).
 *   `supported` = ids das cidades autorizadas a consultar (pode ser []).
 *   `unsupported` = rótulos de cidades fora do escopo (não substituir!).
 *   `usedDefault` = Maracanaú foi usada por padrão (sem cidade explícita).
 */

const TIME_PLACE_BLOCK = new Set(["hoje","amanha","agora","aqui","ali","la","casa","semana","horas","dias","tarde","manha","noite","cedo","logo"]);

function detectUnknownPlace(t) {
  // captura "em/no/na/para <lugar>" quando não é cidade conhecida
  const m = t.match(/\b(?:em|no|na|para|pra)\s+([a-zà-ÿ][a-zà-ÿ\s'\-]{1,40}?)(?=\s*[?!.]|\s+(?:hoje|amanha|agora|nesta|neste|nesse|nessa|esta|este|por favor|agora)\b|$)/i);
  if (!m) return null;
  let place = String(m[1] || "").trim().replace(/\s+/g, " ");
  if (!place) return null;
  const low = place.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const words = low.split(" ").filter(Boolean);
  if (words.length === 0) return null;
  if (words.every(w => TIME_PLACE_BLOCK.has(w))) return null;
  // ignore supported names
  if (SUPPORTED_IDS.includes(low.replace(/\s+/g, ""))) return null;
  if (["mim","voce","vc","nos","gente","la","ca"].includes(low)) return null;
  if (words.length > 5) place = words.slice(0, 5).join(" ");
  const label = place.split(" ").map(w => w ? (w[0].toUpperCase() + w.slice(1)) : w).join(" ");
  return label;
}
export function detectWeatherIntent(text) {
  const t = normalizeText(text);
  if (!t) return null;

  const strong = STRONG_RE.test(t);
  const adj = WEATHER_ADJ_RE.test(t);
  const tempo = TEMPO_RE.test(t);
  if (!strong && !adj && !tempo) return null;
  // "tempo" em contexto de duração/estudo nunca ativa o serviço.
  if (!strong && !adj && tempo && NON_WEATHER_RE.test(t)) return null;

  const unsupported = findUnsupported(t);
  const explicit = findSupported(t);
  const allCities = THREE_RE.test(t);

  let supported = allCities ? [...SUPPORTED_IDS] : explicit;
  let usedDefault = false;
  if (supported.length === 0 && unsupported.length === 0) {
    const unknown = detectUnknownPlace(t);
    if (unknown) {
      return { supported: [], unsupported: [unknown], allCities: false, usedDefault: false, unknownPlace: unknown };
    }
    supported = [DEFAULT_CITY];
    usedDefault = true;
  }

  return { supported, unsupported, allCities, usedDefault };
}
