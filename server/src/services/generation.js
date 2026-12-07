import { config } from "../config.js";

/**
 * Seleciona o limite de geração (num_predict) conforme o tipo de solicitação.
 * Saudações → curta; perguntas simples → objetiva; pedidos complexos → detalhada.
 * Heurística determinística e barata — não usa outro LLM.
 */

const GREETING_RE =
  /^(oi|ol[áa]|opa|e[áa]i?|hey|hello|hi|bom dia|boa tarde|boa noite|tudo bem|nexia|jarvis)(\s+(nexia|jarvis|tudo bem))?$/i;

function isGreeting(text) {
  const norm = text.toLowerCase().replace(/[.,!?]/g, "").replace(/\s+/g, " ").trim();
  return norm.length <= 40 && GREETING_RE.test(norm);
}

const COMPLEX_MARKERS = [
  /rotina/i,
  /plano de estudos/i,
  /organiz/i,
  /cronograma/i,
  /passo a passo/i,
  /explique detalhad/i,
  /desenvolv/i,
  /escreva/i,
  /texto/i,
  /ensaio/i,
  /compar\w*\s+com/i,
  /analise/i,
  /análise/i,
  /monte/i,
  /elabor/i,
];

export function pickGeneration(messages, generation = config.generation) {
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const text = lastUser?.content?.trim() ?? "";

  let profile = "simple";
  if (text.length <= 60 && isGreeting(text)) {
    profile = "brief";
  } else if (text.length > 400 || COMPLEX_MARKERS.some((re) => re.test(text))) {
    profile = "detailed";
  }

  return {
    ...generation,
    numPredict: generation.profiles?.[profile] ?? generation.numPredict,
    profile,
  };
}
