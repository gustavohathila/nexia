/**
 * Detector determinístico de intenções da agenda interna (substitui o
 * detector da Fase 5 Google — Gmail foi removido por completo).
 *
 * Funções puras: sem LLM, sem rede, sem estado, sem dependências externas.
 * O Gemini NUNCA cria operações: este módulo interpreta a mensagem do
 * USUÁRIO (última mensagem do chat) e devolve uma intenção estruturada que
 * `agendaContext.js` transforma em leitura (bloco de dados) ou em operação
 * pendente de confirmação.
 *
 * Estratégia (falsos positivos evitados por construção):
 * - Ações específicas são verificadas ANTES de leituras ("apague o evento"
 *   não vira "liste eventos").
 * - Escrita exige parâmetros completos. O que faltar vira `missing` — o
 *   assistente pergunta em vez de inventar data, horário ou título.
 * - Referências ambíguas ("aquela reunião") viram `reference` sem critério
 *   ou com vários resultados: a consulta acontece depois, e a ambiguidade é
 *   reportada em vez de escolher no escuro.
 *
 * Períodos: America/Fortaleza (timezone.js). Nenhuma data é inventada.
 */

import {
  dayISO,
  addDaysISO,
  fromDayMonth,
  nextWeekdayISO,
  monthEndISO,
} from "../timezone.js";

/** Normalização: caixa, acentos e espaços (NFD + remoção de marcas). */
export function normalizeText(raw) {
  return String(raw ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const WORD_NUMBERS = {
  um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5,
  seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12,
  quinze: 15, vinte: 20, trinta: 30,
};

const MONTHS = {
  janeiro: 1, fevereiro: 2, marco: 3, abril: 4, maio: 5, junho: 6,
  julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12,
};

/** Substantivos de compromisso reconhecíveis (título do evento). */
const EVENT_NOUNS = [
  "reuniao", "reunioes", "consulta", "aula", "entrevista", "compromisso",
  "compromissos", "agendamento", "aniversario", "exame", "prova", "dentista",
  "medico", "jantar", "almoco", "festa", "viagem", "apresentacao",
  "pagamento", "curso", "treino", "jogo", "show", "cinema", "casamento",
  "defesa", "workshop", "simposio", "palestra", "call", "meeting",
];

const GENERIC_EVENT_NOUNS = new Set([
  "evento", "eventos", "compromisso", "compromissos", "agendamento",
  "agendamentos", "agenda",
]);

/** Rótulos acentuados para busca em títulos exibidos. */
const NOUN_LABEL = {
  reuniao: "reunião",
  reunioes: "reuniões",
  aniversario: "aniversário",
  apresentacao: "apresentação",
  almoco: "almoço",
  medico: "médico",
  veiculo: "veículo",
  musica: "música",
};

function nounLabel(noun) {
  return NOUN_LABEL[noun] ?? noun;
}

/**
 * Padrão de busca de um substantivo sem acento em texto ORIGINAL
 * ("reuniao" encontra "reunião"/"reuniões" sem quebrar o índice do título).
 */
function nounPattern(noun) {
  return noun.replace(/[aeiou]/g, (c) => `[${c}${c}áàâãéêíóôõú]`);
}

// ---------------------------------------------------------------------------
// Períodos
// ---------------------------------------------------------------------------

/**
 * Janela de datas citada na mensagem (America/Fortaleza).
 *
 * @returns {null | {kind: string, from: string, to: string, label: string}}
 *   `from`/`to` são YYYY-MM-DD inclusivos.
 */
export function resolveWindow(text, now = Date.now(), opts = {}) {
  const t = normalizeText(text);

  if (/\bdepois de amanhã|\bdepois de amanha\b/.test(t)) {
    return offsetWindow(now, 2, "depois de amanhã");
  }
  if (/\bamanha\b/.test(t)) {
    return offsetWindow(now, 1, "amanhã");
  }
  if (/\bhoje\b/.test(t)) {
    return offsetWindow(now, 0, "hoje");
  }
  if (/\bontem\b/.test(t)) {
    return offsetWindow(now, -1, "ontem");
  }

  // "daqui a três dias" / "daqui a 3 dias"
  const daqui = /\bdaqui\s+a\s+(um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|\d{1,3})\s+dias?\b/.exec(t);
  if (daqui) {
    const n = Number(daqui[1]) || WORD_NUMBERS[daqui[1]] || 0;
    if (n > 0) {
      const iso = addDaysISO(dayISO(now), n);
      return { kind: "date", from: iso, to: iso, label: `daqui a ${n} dias` };
    }
  }

  // "dia 12 de novembro" / "dia 17" (sem mês: só resolve com opts.bareDay,
  // usado nas leituras — escritas continuam exigindo data explícita).
  // "(?!\d)" impede backtracking parcial ("dia 12/05" não vira "dia 1") e
  // "(?!\s*\/)" preserva a data de barra para o padrão seguinte.
  const dm = /\bdia\s+(\d{1,2})(?!\d)(?!\s*\/)(?:\s+(?:de\s+)?([a-z]+))?/.exec(t);
  if (dm) {
    const day = Number(dm[1]);
    const monthName = dm[2] && MONTHS[dm[2]];
    if (monthName) {
      // Validação real do mês (evita "2026-04-31" → consulta que falha).
      const year = Number(dayISO(now).slice(0, 4));
      const iso =
        day >= 1 && day <= daysInMonth(year, monthName)
          ? fromDayMonth(day, monthName, now)
          : null;
      if (iso) return { kind: "date", from: iso, to: iso, label: `dia ${day} de ${dm[2]}` };
    } else if (opts.bareDay) {
      const iso = resolveBareDay(day, now);
      if (iso) return { kind: "date", from: iso, to: iso, label: `dia ${day}` };
    }
  }

  // "12/05" ou "12/05/2027"
  const slash = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/.exec(t);
  if (slash) {
    const day = Number(slash[1]);
    const month = Number(slash[2]);
    const year = slash[3] ? Number(slash[3]) : Number(dayISO(now).slice(0, 4));
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      return { kind: "date", from: iso, to: iso, label: `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}/${year}` };
    }
  }

  // "próxima segunda" / "segunda-feira"
  const wd = /\b(proxima|proxima|nesta|na proxima)?\s*(segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:-feira)?\b/.exec(t);
  if (wd) {
    const name = wd[2];
    const explicitNext = Boolean(wd[1]);
    let iso = nextWeekdayISO(name, now);
    if (iso && explicitNext && iso === dayISO(now)) iso = addDaysISO(iso, 7);
    if (iso) return { kind: "date", from: iso, to: iso, label: name };
  }

  if (/\bproxima semana\b|\bsemana que vem\b/.test(t)) {
    const from = addDaysISO(dayISO(now), 7);
    return { kind: "range", from, to: addDaysISO(from, 6), label: "próxima semana" };
  }
  if (/\besta semana\b|\bnesta semana\b|\bna semana\b/.test(t)) {
    // Início da semana civil (segunda-feira) em Fortaleza.
    const today = dayISO(now);
    const wd = new Date(`${today}T12:00:00Z`).getUTCDay(); // 0 = domingo
    const backToMonday = (wd + 6) % 7; // domingo → 6 dias atrás
    const from = addDaysISO(today, -backToMonday);
    return { kind: "range", from, to: addDaysISO(from, 6), label: "esta semana" };
  }
  if (/\bmes\b|\bmes que vem\b|\bproximo mes\b/.test(t)) {
    const today = dayISO(now);
    // monthEndISO: último dia REAL do mês ("2026-11-30", nunca "-31").
    return {
      kind: "month",
      from: `${today.slice(0, 7)}-01`,
      to: monthEndISO(today),
      label: "este mês",
    };
  }

  // "compromissos de novembro" → janela do mês citado (ano corrente).
  // Só nas leituras (opts.monthByName): escrita mantém data explícita.
  if (opts.monthByName && !dm) {
    const mm =
      /\b(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\b/.exec(
        t
      );
    if (mm) {
      const year = Number(dayISO(now).slice(0, 4));
      const isoMonth = `${year}-${String(MONTHS[mm[1]]).padStart(2, "0")}`;
      return {
        kind: "month",
        from: `${isoMonth}-01`,
        to: monthEndISO(`${isoMonth}-01`),
        label: `${mm[1]} de ${year}`,
      };
    }
  }

  return null;
}

function offsetWindow(now, offset, label) {
  const iso = dayISO(now, offset);
  return { kind: "date", from: iso, to: iso, label };
}

/**
 * "dia 17" sem mês → dia no mês corrente em Fortaleza; se não existir
 * (ex.: dia 31 em abril), tenta o mês seguinte; senão, null.
 */
function resolveBareDay(day, now) {
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;
  const today = dayISO(now);
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const pad = String(day).padStart(2, "0");
  if (day <= daysInMonth(year, month)) return `${today.slice(0, 7)}-${pad}`;
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  if (day > daysInMonth(nextYear, nextMonth)) return null;
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}-${pad}`;
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// ---------------------------------------------------------------------------
// Extração de parâmetros
// ---------------------------------------------------------------------------

/** Horário "às 14h", "às 14:30", "às 2 da tarde", "no final da tarde" → "HH:MM" ou null. */
export function extractTime(text) {
  const t = normalizeText(text);

  // Faixas relativas comuns antes do padrão numérico.
  if (/\bfinal\s+da\s+tarde\b/.test(t)) return "17:00";
  if (/\bfinal\s+da\s+manha\b/.test(t)) return "11:00";
  if (/\bmeio\s+da\s+manha\b/.test(t)) return "09:30";
  if (/\bmeio\s+da\s+tarde\b/.test(t)) return "14:30";
  if (/\bmeio-dia\b|\bmeio\s+dia\b/.test(t)) return "12:00";
  if (/\ba\s+noite\b|\bde\s+noite\b/.test(t)) return "19:00";
  if (/\bde\s+manha\b/.test(t)) return "08:00";

  const period = /\b(?:as|ao|a)\s+(\d{1,2})(?:[:.](\d{2}))?\s*(?:h|horas)?\s*(da manha|da tarde|da noite|da madrugada)?/.exec(t);
  if (period) {
    const value = buildTime(period[1], period[2], period[3]);
    if (value) return value;
  }
  const bare = /\b(\d{1,2})[:.](\d{2})\b|\b(\d{1,2})h\b/.exec(t);
  if (bare) {
    const value = buildTime(bare[1] ?? bare[3], bare[2], null);
    if (value) return value;
  }
  return null;
}

function buildTime(hourRaw, minuteRaw, periodWord) {
  let hour = Number(hourRaw);
  const minute = Number(minuteRaw ?? 0);
  if (!Number.isFinite(hour) || hour < 0 || hour > 23) return null;
  if (!Number.isFinite(minute) || minute < 0 || minute > 59) return null;
  if (periodWord && hour < 12) {
    if (periodWord === "da tarde" || periodWord === "da noite") hour += 12;
  }
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** Duração em minutos: "duração de uma hora", "por 30 minutos", "2h". */
export function extractDurationMinutes(text) {
  // Remove expressões de horário do dia ("às 14h", "às 14:30") ANTES de
  // procurar duração: senão "reunião às 14h" viraria "duração de 14 horas".
  const t = normalizeText(text).replace(
    /\b(?:as|ao|a)\s+\d{1,2}(?:[:.]\d{2})?\s*(?:h|horas)?\b/g,
    " "
  );
  const m = /\b(?:duracao\s+(?:de|por)|por|de|durante)\s+(uma|duas|um|dois|tres|quatro|cinco|seis|sete|oito|nove|dez|\d{1,3})\s+(horas?|minutos?)\b/.exec(t);
  if (m) {
    const n = Number(m[1]) || WORD_NUMBERS[m[1]] || 0;
    if (n > 0) return m[2].startsWith("hora") ? n * 60 : n;
  }
  const short = /\b(\d{1,2})\s*h\b/.exec(t);
  if (short) {
    const n = Number(short[1]);
    if (n > 0 && n <= 24) return n * 60;
  }
  const mins = /\b(\d{1,3})\s*(?:min|minutos)\b/.exec(t);
  if (mins) {
    const n = Number(mins[1]);
    if (n > 0 && n <= 1440) return n;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Agenda
// ---------------------------------------------------------------------------

function hasEventNoun(t) {
  return findEventNoun(t) !== null;
}

function findEventNoun(t) {
  for (const noun of EVENT_NOUNS) {
    if (new RegExp(`\\b${noun}\\b`).test(t)) return noun;
  }
  for (const noun of GENERIC_EVENT_NOUNS) {
    if (new RegExp(`\\b${noun}\\b`).test(t)) return noun;
  }
  return null;
}

const CREATE_VERB_RE =
  /\b(?:marque|marcar|agende|agendar|crie|criar|coloque|colocar|adicione|adicionar|anote|anotar|inserir|insera|registre|registrar|incluir|inclua)\b|\bagenda\s+(?:uma?|o|a|para)\b/;
const DELETE_VERB_RE = /\b(?:exclua|excluir|apague|apagar|cancele|cancelar|remova|remover|delete)\b/;
const UPDATE_VERB_RE = /\b(?:mova|mover|mude|mudar|altere|alterar|atualize|atualizar|atrasar|atrasa|adiar|reposicione|reposicionar)\b/;

const TIME_MARKER_RE = /\b(?:hoje|amanha|amanhã|depois de amanhã|às|as\s+\d|\d{1,2}[:.]\d{2}|\d{1,2}h|dia\s+\d|\d{1,2}\/\d{1,2}|final de semana|semana|daqui a)\b/;

/** Título do evento: substantivo + complemento até marcador de data/hora. */
function extractTitle(text, verbIndex) {
  const raw = String(text ?? "");
  const after = raw.slice(Math.max(0, verbIndex));
  const nounMatch = new RegExp(`\\b(${EVENT_NOUNS.map(nounPattern).join("|")})\\b`, "i").exec(after);
  if (!nounMatch) {
    // Sem substantivo conhecido: "coloque algo às 15h" → tenta noun genérico.
    const generic = /\b(?:uma|um|o|a)\s+([a-zà-ú][a-zà-ú\s]{2,40}?)(?=\s+(?:hoje|amanha|amanhã|para|às|as\s+\d|no|na|de\s+\d|dia)|[,.;]|$)/i.exec(after);
    if (!generic) return null;
    return cleanTitle(generic[1]);
  }
  const start = nounMatch.index;
  const rest = after.slice(start);
  // Lookahead em vez de \b: "amanhã" termina em "ã", que NÃO é \w em JS.
  const stop =
    /\s+(?:hoje|amanha|amanhã|depois de amanhã|daqui a|às|as\s+\d{1,2}|\d{1,2}[:.]\d{2}|\d{1,2}h|dia\s+\d|\d{1,2}\/\d{1,2}|nesta|na\s+semana|para\s+hoje|para\s+amanhã|o\s+dia\s+todo|dia\s+inteiro|no\s+final)(?=\s|$|[,.])/i.exec(
      rest
    );
  const title = stop ? rest.slice(0, stop.index) : rest;
  return cleanTitle(title);
}

function cleanTitle(value) {
  const title = String(value ?? "")
    .replace(/^(?:uma|um|o|a|de|da|do)\s+/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[,.;:]+$/, "");
  if (!title || title.length < 3 || title.length > 120) return null;
  return title.charAt(0).toUpperCase() + title.slice(1);
}

/** Detalhes explícitos "descrição: ..." e "local: ...". */
export function extractLabeled(text, label) {
  // (?:...) é obrigatório: sem o agrupamento, "local|endereco|..." seria
  // interpretado como "\blocal" OU "endereco|..." e casaria sem captura.
  const re = new RegExp(`\\b(?:${label})\\b[:\\s]+(.+?)(?:\\s+e\\s+(?:local|descricao|descrição)\b|[.]|$)`, "i");
  const m = re.exec(String(text ?? ""));
  if (!m || m[1] == null) return null;
  const value = m[1].trim().replace(/\s+/g, " ");
  return value ? value.slice(0, 400) : null;
}

/** Categoria/prioridade explícitas ("categoria: trabalho", "prioridade: alta"). */
export function extractCategory(text) {
  const m = /\bcategoria\b[:\s]+([a-zà-ú]{3,20})/i.exec(String(text ?? ""));
  if (!m) return null;
  return m[1].toLowerCase();
}

export function extractPriority(text) {
  const t = normalizeText(text);
  if (/\bprioridade\s+(alta|media|baixa)\b/.test(t)) {
    return /\bprioridade\s+alta\b/.test(t) ? "alta" : /\bprioridade\s+media\b/.test(t) ? "media" : "baixa";
  }
  return null;
}

/** Status explícito ("marque como concluído/pendente/em andamento"). */
export function extractStatus(text) {
  const t = normalizeText(text);
  if (/\b(como\s+)?(concluido|concluida|feito|feita|realizado|realizada|cumprido|cumprida|ok)\b/.test(t)) return "concluido";
  if (/\b(como\s+)?(pendente|pendentes)\b/.test(t) && /\bmarque|marcar|status\b/.test(t)) return "pendente";
  if (/\b(como\s+)?em\s+andamento\b/.test(t)) return "andamento";
  return null;
}

/**
 * Palavras comuns que podem aparecer maiúsculas no meio da frase e NÃO devem
 * virar termo de busca (meses, dias da semana, cidades do projeto etc.).
 */
const PROPER_NOUN_STOPWORDS = new Set([
  "quais", "qual", "quando", "onde", "como", "isso", "esta", "este", "esses",
  "essas", "hoje", "amanha", "semana", "fim", "dia", "dias", "horas",
  "horario", "horarios", "manha", "tarde", "noite", "madrugada",
  "compromisso", "compromissos", "reuniao", "reunioes", "evento", "eventos",
  "agenda", "minha", "meus", "minhas", "tenho", "possuo", "estou", "livre",
  "algum", "alguma", "alguns", "algumas", "termina", "termino", "acaba",
  "para", "com", "desde", "apos", "antes",
  "janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho",
  "agosto", "setembro", "outubro", "novembro", "dezembro",
  "domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado",
  "fortaleza",
]);

/**
 * Termo próprio citado na mensagem ORIGINAL (ex.: "FEPROTEC"): palavra de
 * ≥4 letras iniciada com maiúscula FORA do início do texto, que não seja
 * palavra comum. Usado somente em leituras — vira `filters.q` (busca
 * accent/case-insensitive em título, descrição e local).
 * @returns {string|null}
 */
export function extractProperNoun(text) {
  const raw = String(text ?? "");
  const re = /\b([A-Za-zÀ-ÿ]{4,})\b/g;
  let match;
  while ((match = re.exec(raw))) {
    const word = match[1];
    if (match.index === 0) continue; // 1ª palavra é maiúscula por convenção
    if (word.charAt(0) !== word.charAt(0).toUpperCase()) continue;
    if (PROPER_NOUN_STOPWORDS.has(normalizeText(word))) continue;
    return word;
  }
  return null;
}

// Janelas usadas APENAS em leituras: "dia 17" sem mês e "de novembro"
// resolvem aqui. Escritas chamam resolveWindow sem opts e não mudam nada.
const READ_WINDOW_OPTS = { bareDay: true, monthByName: true };

/**
 * Detecta intenção na agenda interna.
 * @returns {null | {kind:'read'|'write', action?:string, params?:object,
 *   reference?:object, filters?:object, missing?:string[]}}
 */
export function detectAgendaIntent(text, now = Date.now()) {
  const t = normalizeText(text);
  if (!t) return null;

  const noun = findEventNoun(t);
  const hasNoun = Boolean(noun) || /\bagenda\b/.test(t);
  const createVerb = CREATE_VERB_RE.test(t);
  const deleteVerb = DELETE_VERB_RE.test(t);
  const updateVerb = UPDATE_VERB_RE.test(t);
  const timeMarker = TIME_MARKER_RE.test(t) || extractTime(t) != null;

  // --------------------------- ações de escrita ---------------------------
  // Status ("marque como concluído") antes da exclusão genérica.
  const status = extractStatus(text);
  if (status && (hasNoun || /\bo evento\b|\bos eventos\b/.test(t))) {
    return {
      kind: "write",
      action: "set_status",
      params: { status },
      reference: buildEventReference(text, noun, now),
      missing: [],
    };
  }

  if (deleteVerb && (hasNoun || /\bo evento\b|\bos eventos\b/.test(t))) {
    return {
      kind: "write",
      action: "delete_event",
      params: {},
      reference: buildEventReference(text, noun, now),
      missing: [],
    };
  }

  if (updateVerb && (hasNoun || /\bo evento\b/.test(t))) {
    const params = {};
    const missing = [];
    const newTime = extractTime(text);
    const newDay = resolveWindow(text, now);
    const hasChange = /\bpara\b/.test(t) && (newTime || newDay);
    if (hasChange) {
      if (newTime) params.time = newTime;
      if (newDay && newDay.from === newDay.to) params.day = newDay.from;
    } else {
      missing.push("novo horário (ex.: “para às 15h”)");
    }
    const title = extractTitleFromReference(text, noun);
    if (title) params.titleHint = title;
    return {
      kind: "write",
      action: "update_event",
      params,
      reference: buildEventReference(text, noun, now),
      missing,
    };
  }

  if (createVerb && (hasNoun || timeMarker)) {
    return buildCreateIntent(text, now);
  }

  // ------------------------------- leitura -------------------------------
  // Três gatilhos: substantivo de compromisso, "dia N" explícito ou termo
  // próprio (ex.: FEPROTEC) acompanhado de cue de agenda — o termo sozinho
  // não dispara leitura, para não sequestrar perguntas de clima/notícias
  // que citam nomes próprios ("clima em Fortaleza").
  const term = extractProperNoun(text);
  const dayMention = /\bdia\s+\d{1,2}\b/.test(t);
  const agendaCue =
    /\b(?:agenda|calendario|horario|horarios|horas|termina|termino|terminar|acaba|acabar|fim|livre|livres|marcado|marcados)\b/.test(
      t
    );
  if (!hasNoun && !dayMention && !(term && agendaCue)) return null;

  const isReadRequest =
    /\b(?:tenho|possuo|ha|existe|existem|tem|listar|liste|mostrar|mostre|consultar|consulte|ver|veja|quais|qual|como|quando|agenda|minha|resuma|resumir|resumo|algum|alguma|alguns|algumas|proximos|proximas|atrasad[oa]s?|livre|livres|horario|horarios|horas|termina|termino|terminar|acaba|acabar|fim)\b/.test(t) ||
    /\bhoje\b|\bamanha\b|\bsemana\b|\bmes\b/.test(t);
  if (!isReadRequest) return null;

  const win = resolveWindow(text, now, READ_WINDOW_OPTS);
  const filters = {};
  if (win) {
    filters.from = win.from;
    filters.to = win.to;
    filters.periodLabel = win.label;
  }
  if (/\batrasad[oa]s?\b/.test(t)) filters.overdue = true;
  if (/\b(concluid|pendent|andamento|feito|feita)\w*/.test(t)) {
    if (/\bconcluid\w*|feito|feita|cumprid\w*/.test(t)) filters.status = "concluido";
    else if (/\bpendent\w*/.test(t)) filters.status = "pendente";
    else if (/\bandamento\b/.test(t)) filters.status = "andamento";
  }
  const specific = noun && !GENERIC_EVENT_NOUNS.has(noun) && noun !== "agenda" ? noun : null;
  // Termo próprio vira busca quando não há período ("horários da FEPROTEC")
  // ou quando há cue específico de agenda; com período, o próprio recorte já
  // define o escopo (evita filtrar por um nome citado ao acaso).
  const useTerm = Boolean(term) && (!win || agendaCue);
  const q = useTerm ? term : specific ? nounLabel(specific) : null;
  if (q) filters.q = q;

  return { kind: "read", filters };
}

function buildCreateIntent(text, now) {
  const params = {};
  const missing = [];

  // Verbo localizado no texto ORIGINAL (os verbos de criação são ASCII;
  // índices do texto normalizado não são confiáveis para recortar o título).
  const verb =
    /\b(?:marque|marcar|agende|agendar|crie|criar|coloque|colocar|adicione|adicionar|anote|anotar|inserir|insera|registre|registrar|incluir|inclua)\b|\bagenda\s+(?:uma?|o|a|para)\b/i.exec(
      text
    );
  const verbIndex = verb ? verb.index : 0;
  const title = extractTitle(text, verbIndex);
  if (title) params.title = title;
  else missing.push("título do evento");

  const allDay = /\bdia\s+inteiro\b|\bo\s+dia\s+todo\b|\bdia\s+todo\b/.test(normalizeText(text));
  const win = resolveWindow(text, now);
  const time = extractTime(text);

  if (allDay) {
    if (!win) {
      missing.push("data");
    } else {
      params.allDay = true;
      params.day = win.from;
      params.startTime = null;
      params.endTime = null;
    }
  } else if (!win) {
    missing.push("data (hoje, amanhã ou data explícita)");
  } else if (!time) {
    missing.push("horário inicial (ex.: “às 14h”)");
  } else {
    params.allDay = false;
    params.day = win.from;
    params.startTime = time;
    const minutes = extractDurationMinutes(text) ?? 60;
    params.durationMinutes = minutes;
  }

  const description = extractLabeled(text, "descricao|descrição");
  if (description) params.description = description;
  const location = extractLabeled(text, "local|endereco|endereço|localizacao|localização");
  if (location) params.location = location;
  const category = extractCategory(text);
  if (category) params.category = category;
  const priority = extractPriority(text);
  if (priority) params.priority = priority;

  return { kind: "write", action: "create_event", params, reference: null, missing };
}

function extractTitleFromReference(text, noun) {
  if (!noun) return null;
  const m = new RegExp(`\\b${nounPattern(noun)}\\b(?:\\s+de\\s+\\d{1,2}\\s+de\\s+[a-zà-ú]+)?`, "i").exec(
    String(text ?? "")
  );
  if (!m) return null;
  return cleanTitle(m[0]);
}

/** Referência para localizar o evento (exclusão/edição): critério + janela. */
function buildEventReference(text, noun, now) {
  const specific = noun && !GENERIC_EVENT_NOUNS.has(noun) ? noun : null;
  const win = resolveWindow(text, now);
  const ref = { any: Boolean(specific || win) };
  if (specific) ref.q = nounLabel(specific);
  if (win) {
    ref.from = win.from;
    ref.to = win.to;
    ref.periodLabel = win.label;
  }
  return ref;
}

/**
 * Detecta intenção na agenda na mensagem do usuário.
 * @returns {null | {kind:'read'|'write', ...}}
 */
export function detectIntent(text, now = Date.now()) {
  return detectAgendaIntent(text, now);
}

export { hasEventNoun, findEventNoun };
