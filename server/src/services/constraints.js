/**
 * Validações determinísticas (Fase 2 — Seção 8).
 *
 * A IA interpreta e explica; cálculos e conferências são feitos por código.
 * Implementado somente o necessário para os problemas identificados:
 * - preservação de números, unidades e restrições do usuário;
 * - aritmética simples de tempo (ciclos, totais) quando inequívoca.
 *
 * Nada de agentes genéricos: funções puras, sem I/O, sem LLM.
 */

const UNITS = {
  h: 60,
  hs: 60,
  hora: 60,
  horas: 60,
  min: 1,
  minuto: 1,
  minutos: 1,
  s: 1 / 60,
  seg: 1 / 60,
  segundos: 1 / 60,
};

const NUMBER_WORDS = {
  uma: 1, duas: 2, tres: 3, três: 3, quatro: 4, cinco: 5, seis: 6,
  sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12, quinze: 15,
  vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60,
  meia: 0.5, "1/4": 15, "1/2": 30,
};

function parseNumber(raw) {
  if (!raw) return null;
  const normalized = String(raw).toLowerCase().replace(",", ".");
  if (normalized in NUMBER_WORDS) return NUMBER_WORDS[normalized];
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

/** Extrai trechos como "4 horas", "30 minutos", "25 min" de um texto. */
export function extractDurations(text) {
  const results = [];
  const re =
    /(\d+(?:[.,]\d+)?|uma|duas|tr[êe]s|quatro|cinco|seis|sete|oito|nove|dez|quinze|vinte|trinta|quarenta|cinquenta|sessenta|meia)\s*(horas?|hs?|minutos?|min|segundos?|seg)\b/gi;
  let match;
  while ((match = re.exec(text)) !== null) {
    const value = parseNumber(match[1]);
    const unitKey = match[2].toLowerCase();
    const minutes = value * (UNITS[unitKey] ?? null);
    if (value === null || minutes === null) continue;
    results.push({
      raw: match[0],
      minutes: Math.round(minutes * 100) / 100,
      unit: unitKey,
      index: match.index,
    });
  }
  return results;
}

/**
 * Detecta padrão inequívoco de ciclos: "estudar X e descansar Y ... em/as Z"
 * Ex.: "Se eu estudar 25 minutos e descansar 5 minutos, quantos ciclos cabem
 * em duas horas?" → { cycleMinutes: 30, totalMinutes: 120, cycles: 4 }.
 * Retorna null quando o padrão não é inequívoco (não inventa resultados).
 */
export function detectTimeCycles(text) {
  const lower = text.toLowerCase();
  const durations = extractDurations(text);
  if (durations.length < 2) return null;

  const cycleMatch =
    /(\d+(?:[.,]\d+)?|uma|duas|tr[êe]s|quatro|cinco|seis|sete|oito|nove|dez|quinze|vinte|trinta|quarenta|cinquenta|sessenta|meia)\s*(horas?|hs?|minutos?|min)\b[^.?!]*?(\d+(?:[.,]\d+)?|uma|duas|tr[êe]s|quatro|cinco|seis|sete|oito|nove|dez|quinze|vinte|trinta|quarenta|cinquenta|sessenta|meia)\s*(horas?|hs?|minutos?|min)\b[^.?!]*?(?:em|no|em um|dentro de|num)\s+(\d+(?:[.,]\d+)?|uma|duas|tr[êe]s|quatro|cinco|seis|sete|oito|nove|dez|quinze|vinte|trinta|quarenta|cinquenta|sessenta|meia)\s*(horas?|hs?|minutos?|min)\b/i;
  const m = cycleMatch.exec(text);
  if (!m) return null;

  const a = parseNumber(m[1]);
  const aMin = a * (UNITS[m[2].toLowerCase()] ?? NaN);
  const b = parseNumber(m[3]);
  const bMin = b * (UNITS[m[4].toLowerCase()] ?? NaN);
  const total = parseNumber(m[5]);
  const totalMin = total * (UNITS[m[6].toLowerCase()] ?? NaN);
  if (![aMin, bMin, totalMin].every(Number.isFinite)) return null;

  const cycleMinutes = aMin + bMin;
  if (cycleMinutes <= 0 || totalMin <= 0) return null;
  const cycles = Math.floor(totalMin / cycleMinutes);
  const usedMinutes = cycles * cycleMinutes;
  return {
    cycleMinutes,
    totalMinutes: totalMin,
    cycles,
    usedMinutes: Math.round(usedMinutes * 100) / 100,
    remainderMinutes: Math.round((totalMin - usedMinutes) * 100) / 100,
  };
}

/**
 * Extrai restrições numéricas explícitas do usuário para injeção no prompt.
 * Objetivo: impedir que o modelo altere silenciosamente números (ex. "4 horas
 * por semana" virar "4 horas por dia").
 */
export function extractConstraints(text) {
  const constraints = [];
  const perPeriod = [...text.matchAll(
    /(\d+(?:[.,]\d+)?|uma|duas|tr[êe]s|quatro|cinco|seis|sete|oito|nove|dez|quinze|vinte|trinta|quarenta|cinquenta|sessenta|meia)\s*(horas?|hs?|minutos?|min)\s*(por semana|por dia|por mês|por mes|em cada|por|ao|semanal|di[áa]rio)/gi
  )];
  for (const m of perPeriod) {
    const value = parseNumber(m[1]);
    if (value === null) continue;
    const period = m[3] ?? "";
    constraints.push(
      `"${m[1]} ${m[2]} ${period}`.trim() + '" — preserve exatamente este valor e período'
    );
  }
  return constraints;
}

/**
 * Monta um bloco determinístico de restrições para o system prompt.
 * Retorna string vazia quando não há restrições detectadas.
 */
export function buildConstraintBlock(userText) {
  const lines = extractConstraints(userText);
  const cycles = detectTimeCycles(userText);
  if (cycles) {
    lines.push(
      `Cálculo conferido: ciclo de ${cycles.cycleMinutes} min × ${cycles.cycles} ciclos = ${cycles.usedMinutes} min em ${cycles.totalMinutes} min (sobra de ${cycles.remainderMinutes} min). Use estes números; não recalcule de forma diferente.`
    );
  }
  if (lines.length === 0) return "";
  return [
    "Restrições numéricas das mensagens do usuário que devem ser preservadas exatamente:",
    ...lines.map((l) => `- ${l}`),
  ].join("\n");
}
