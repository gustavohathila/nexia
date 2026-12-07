// Etapa 2 — teste único de conectividade via streaming (real).
// Consome /api/chat do backend local e verifica eventos NDJSON.
// Não lê nem imprime a API Key (o backend faz as chamadas).
import { performance } from "node:perf_hooks";

const BASE = "http://127.0.0.1:3001";
const PROMPT = "Responda apenas com a palavra: funcional";

const startedAt = performance.now();
let firstDeltaMs = null;
let content = "";
const events = [];
let evStart = null;
let evDone = null;
let evError = null;

const res = await fetch(`${BASE}/api/chat`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ messages: [{ role: "user", content: PROMPT }] }),
});

if (!res.ok) {
  let detail = "";
  try { detail = JSON.stringify(await res.json()); } catch { /* sem JSON */ }
  console.log(`HTTP ${res.status} — ${detail}`);
  process.exit(1);
}

const reader = res.body.getReader();
const decoder = new TextDecoder();
let buffer = "";
while (true) {
  const { value, done } = await reader.read();
  if (done) break;
  buffer += decoder.decode(value, { stream: true });
  let nl;
  while ((nl = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    events.push(ev.type);
    if (ev.type === "start") evStart = ev;
    if (ev.type === "delta") {
      if (firstDeltaMs === null) firstDeltaMs = Math.round(performance.now() - startedAt);
      content += ev.content;
    }
    if (ev.type === "done") evDone = ev;
    if (ev.type === "error") evError = ev;
  }
}

const totalMs = Math.round(performance.now() - startedAt);

if (evError) {
  console.log(`ERRO no stream: code=${evError.code} message=${evError.message}`);
  process.exit(2);
}

console.log("=== ETAPA 2 — requisição real única (streaming) ===");
console.log(`evento start: model=${evStart?.model} provider=${evStart?.provider}`);
console.log(`eventos recebidos: ${events.join(", ")}`);
console.log(`TTFT (1º delta): ${firstDeltaMs} ms`);
console.log(`tempo total: ${totalMs} ms`);
console.log(`resposta: ${JSON.stringify(content.trim())}`);
console.log(`métricas done: ${JSON.stringify(evDone?.metrics ?? null)}`);
const ok =
  events.includes("start") && events.includes("delta") && events.includes("done") &&
  evStart?.provider === "openrouter" && content.trim().length > 0;
console.log(`resultado: ${ok ? "STREAMING REAL CONFIRMADO" : "FALHA NA VERIFICAÇÃO"}`);
process.exit(ok ? 0 : 3);
