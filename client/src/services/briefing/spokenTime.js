/**
 * Horários falados do briefing — Fase 8 (correção de pronúncia).
 *
 * Função PURA, usada APENAS na camada de preparação da fala do briefing
 * (briefingModel.eventPhrase): converte o rótulo estruturado "13:00–17:00"
 * em expressão natural do português brasileiro para o TTS
 * (pt-BR-AntonioNeural) NUNCA pronunciar "dois pontos".
 *
 * A interface, a API e o banco NÃO são afetados: `eventTimeLabel()` e os
 * campos startTime/endTime continuam exatamente como estão.
 *
 * Regras de composição (exemplos da spec):
 *   13:00–17:00 → "da uma às cinco da tarde"
 *   08:00–11:00 → "das oito às onze da manhã"
 *   13:30–17:00 → "da uma e meia às cinco da tarde"
 *   14:00–18:00 → "das duas às seis da tarde"
 *   09:00–12:00 → "das nove ao meio-dia"
 *
 * Período determinado pelo horário FINAL: manhã 05:00–11:59, tarde
 * 12:00–18:59 (a spec manda "às seis DA TARDE" para 18:00), noite
 * 19:00–04:59. Meio-dia e meia-noite exatos dispensam o período.
 */

/** Hora por extenso no relógio de 12 (1..12). */
const HOUR_WORDS = Object.freeze({
  1: "uma",
  2: "duas",
  3: "três",
  4: "quatro",
  5: "cinco",
  6: "seis",
  7: "sete",
  8: "oito",
  9: "nove",
  10: "dez",
  11: "onze",
  12: "doze",
});

/** Unidades 0..19 (base dos minutos). */
const UNITS = Object.freeze([
  "zero", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove",
  "dez", "onze", "doze", "treze", "quatorze", "quinze", "dezesseis", "dezessete",
  "dezoito", "dezenove",
]);

const TENS = Object.freeze({
  20: "vinte",
  30: "trinta",
  40: "quarenta",
  50: "cinquenta",
});

/** 0..59 por extenso (minutos do relógio). */
function numToWords(n) {
  if (n < 20) return UNITS[n];
  const ten = Math.floor(n / 10) * 10;
  const unit = n % 10;
  return unit === 0 ? TENS[ten] : `${TENS[ten]} e ${UNITS[unit]}`;
}

/** " e meia" para 30; " e quinze" para 15; "" para 0; resto por extenso. */
function minutePart(min) {
  if (min === 0) return "";
  if (min === 30) return " e meia";
  return ` e ${numToWords(min)}`;
}

/** Período do dia pelo horário (regra da spec: 18h ainda é tarde). */
function periodOf(h, m) {
  void m;
  if (h >= 5 && h < 12) return "manhã";
  if (h >= 12 && h < 19) return "tarde";
  return "noite";
}

/** Palavra da hora (12h) de um horário 24h. */
function hourWord(h) {
  return HOUR_WORDS[h % 12 === 0 ? 12 : h % 12];
}

/**
 * Início do intervalo: preposição + hora (+ minutos).
 * "da uma" | "das oito e quinze" | "do meio-dia" | "da meia-noite".
 */
function startPart(h, m) {
  if (h === 12 && m === 0) return "do meio-dia";
  if (h === 0) return `da meia-noite${minutePart(m)}`;
  const word = hourWord(h);
  return `${word === "uma" ? "da" : "das"} ${word}${minutePart(m)}`;
}

/**
 * Fim do intervalo (ou horário único): conector + hora + período.
 * "às cinco da tarde" | "à uma da tarde" | "ao meio-dia" | "à meia-noite".
 */
function endPart(h, m) {
  if (h === 12 && m === 0) return "ao meio-dia";
  if (h === 0) return `à meia-noite${minutePart(m)}`;
  const word = hourWord(h);
  return `${word === "uma" ? "à" : "às"} ${word}${minutePart(m)} da ${periodOf(h, m)}`;
}

const RANGE_RE = /^(\d{1,2}):(\d{2})\s*[–—-]\s*(\d{1,2}):(\d{2})$/;
const SINGLE_RE = /^(\d{1,2}):(\d{2})$/;

function valid(h, m) {
  return Number.isInteger(h) && h >= 0 && h <= 23 && Number.isInteger(m) && m >= 0 && m <= 59;
}

/**
 * Converte um rótulo de horário em fala natural de pt-BR.
 *
 * Aceita intervalo ("13:00–17:00" com traço en, em ou hífen) e horário
 * único ("13:00"). Qualquer outra coisa ("Dia inteiro", "—", texto) volta
 * INTACTA — nunca lança.
 *
 * @param {string} label rótulo de eventTimeLabel()
 * @returns {string} expressão falada (ou o rótulo original)
 */
export function spokenTimeRange(label) {
  if (typeof label !== "string") return label;
  const text = label.trim();

  const range = RANGE_RE.exec(text);
  if (range) {
    const [, sh, sm, eh, em] = range.map(Number);
    if (valid(sh, sm) && valid(eh, em)) {
      return `${startPart(sh, sm)} ${endPart(eh, em)}`;
    }
    return label;
  }

  const single = SINGLE_RE.exec(text);
  if (single) {
    const [, h, m] = single.map(Number);
    if (valid(h, m)) return endPart(h, m);
    return label;
  }

  return label;
}
