// Script temporário de medição (Fase D) — não faz chamadas de rede.
import { buildSystemPrompt } from "../src/prompts.js";
import { pickGeneration } from "../src/services/generation.js";
import { buildConstraintBlock } from "../src/services/constraints.js";
import { config } from "../src/config.js";

const base = buildSystemPrompt();
const constrained = buildSystemPrompt(
  buildConstraintBlock("Se eu estudar 25 minutos e descansar 5 minutos, quantos ciclos cabem em duas horas? e monte uma rotina de 4 horas por semana")
);
const approxTokens = (s) => Math.ceil(s.length / 4);

console.log("== Fase D: medição offline (sem rede) ==");
console.log("System prompt base:", base.length, "chars ≈", approxTokens(base), "tokens");
console.log("System prompt c/ constraints:", constrained.length, "chars ≈", approxTokens(constrained), "tokens");
console.log("");
console.log("Perfis de geração (max_tokens enviados ao OpenRouter):");
for (const [profile, num] of Object.entries(config.generation.profiles)) {
  console.log(`  ${profile}: ${num} tokens`);
}
console.log("");
console.log("Mensagens enviadas ao modelo: system + histórico (máx.", config.limits.maxMessages, "mensagens backend / 24 frontend)");
console.log("Processamento pré-stream: buildConstraintBlock + pickGeneration (regex, <1ms) — não bloqueia o 1º token");
