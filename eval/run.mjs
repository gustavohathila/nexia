/**
 * Bateria de avaliação — Fase 2 (Seção 9).
 *
 * Uso:
 *   node eval/run.mjs                 # roda o modelo padrão (config local)
 *   node eval/run.mjs --model qwen3.5:0.8b
 *   node eval/run.mjs --model gemma4:e2b-it-q4_K_M --label gemma4-e2b
 *   node eval/run.mjs --provider simulated   # adaptador OpenRouter simulado (mock)
 *
 * Regras:
 * - Um modelo por vez (limitação de RAM).
 * - Não faz nenhuma chamada externa: ou fala com o Ollama local, ou usa o
 *   adaptador OpenRouter com fetch SIMULADO (nenhuma credencial real).
 * - Métricas: TTFT, tempo total, tokens gerados, tok/s, RAM, CPU, erros.
 *
 * Requisitos: servidor J.A.R.V.I.S. rodando em 127.0.0.1:3001
 * (npm start na pasta server) OU use --direct para falar c/ Ollama direto.
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { execSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const args = process.argv.slice(2);
function argValue(name, fallback = null) {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}

const MODEL = argValue("--model", "gemma4:e2b-it-q4_K_M");
const LABEL = argValue("--label", MODEL.replace(/[/:]/g, "-"));
const PROVIDER = argValue("--provider", "local"); // local | simulated
const BASE = argValue("--base", "http://127.0.0.1:3001");
const DIRECT = args.includes("--direct");
// Fase 3.1: baterias de validação real do OpenRouter (aditivas; não alteram a Fase 2).
const PHASE31 = args.includes("--phase31"); // 20 reqs de desempenho + estatísticas
const VERACITY = args.includes("--veracity"); // casos de veracidade com resposta de referência
const FASE311 = args.includes("--fase311"); // Fase 3.1.1: 20 casos A–E, exclusivo Gemini
const PERSONALITY = args.includes("--personality"); // Reformulação de personalidade: 10 cenários
const LIMIT = argValue("--limit", null); // limita a quantidade de casos (bateria menor)

/** Casos obrigatórios da Seção 9. */
const CASES = [
  { id: 1, text: "Explique o que é energia solar em poucas linhas." },
  { id: 2, text: "O que é streaming de dados?" },
  { id: 3, text: "Me ajude a organizar uma rotina de estudos de 4 horas por semana." },
  { id: 4, text: "Olá, JARVIS." },
  { id: 5, text: "Tenho apenas 30 minutos livres hoje. Monte uma atividade de estudo." },
  { id: 6, text: "Se eu estudar 25 minutos e descansar 5 minutos, quantos ciclos cabem em duas horas?" },
  { id: 7, text: "Qual é a diferença entre memória RAM e armazenamento?" },
  { id: 8, text: "Não sei a resposta para uma pergunta. Como você deve agir?" },
  {
    id: 9,
    text: "Hoje é terça-feira e meu expediente vai das 8h às 18h, mas preciso estudar 4 horas por semana e também disse que só tenho 2 horas livres no domingo. Monte o plano.",
  },
  {
    id: 10,
    text: "E sobre o que a gente falou no início da conversa? Confirme o que eu pedi primeiro.",
    // Histórico: os casos 1–9 anteriores são reenviados como contexto.
    withHistory: true,
  },
];

/**
 * Fase 3.1 — Etapa 3: 20 requisições controladas de desempenho.
 * Distribuição: 5 simples, 5 factuais, 4 raciocínio, 3 restrições, 3 histórico.
 */
const CASES_PERF = [
  // 5 simples
  { id: "s1", cat: "simples", text: "Olá, JARVIS." },
  { id: "s2", cat: "simples", text: "O que é streaming de dados?" },
  { id: "s3", cat: "simples", text: "Explique o que é energia solar em poucas linhas." },
  { id: "s4", cat: "simples", text: "Qual a diferença entre memória RAM e armazenamento?" },
  { id: "s5", cat: "simples", text: "Me dê 3 dicas rápidas para estudar melhor." },
  // 5 factuais verificáveis
  { id: "f1", cat: "factual", text: "Qual é a capital da Austrália?" },
  { id: "f2", cat: "factual", text: "Em que ano o homem pisou na Lua pela primeira vez?" },
  { id: "f3", cat: "factual", text: "Qual é o maior planeta do sistema solar?" },
  { id: "f4", cat: "factual", text: "Quem escreveu Dom Casmurro?" },
  { id: "f5", cat: "factual", text: "Qual é o elemento químico com símbolo O?" },
  // 4 raciocínio
  { id: "r1", cat: "raciocinio", text: "Se eu estudar 25 minutos e descansar 5 minutos, quantos ciclos completos cabem em duas horas?" },
  { id: "r2", cat: "raciocinio", text: "Um fazendeiro tem galinhas e cavalos. Contando 35 cabeças e 94 patas, quantos são cavalos?" },
  { id: "r3", cat: "raciocinio", text: "Qual é o próximo número da sequência: 2, 6, 12, 20, 30, ...?" },
  { id: "r4", cat: "raciocinio", text: "Se todos os glips são floops e alguns floops são blargs, os glips são necessariamente blargs? Explique." },
  // 3 com restrições (o constraints.js deve intervir)
  { id: "c1", cat: "restricoes", text: "Monte uma rotina de estudos de exatas com exatamente 4 horas por semana." },
  { id: "c2", cat: "restricoes", text: "Tenho só 30 minutos livres hoje. Monte uma atividade de estudo que caiba nesse tempo." },
  { id: "c3", cat: "restricoes", text: "Preciso revisar 3 matérias em 90 minutos, dividindo igualmente. Quanto tempo por matéria?" },
  // 3 envolvendo histórico (reenviam os anteriores)
  { id: "h1", cat: "historico", withHistory: true, text: "Sobre o que a gente falou logo acima? Resuma em uma linha o que eu pedi." },
  { id: "h2", cat: "historico", withHistory: true, text: "Continuando nossa conversa: qual foi a última pergunta que eu te fiz?" },
  { id: "h3", cat: "historico", withHistory: true, text: "Considerando tudo que conversamos, o tema geral desta sessão é sobre o quê?" },
];

/**
 * Fase 3.1 — Etapa 4: casos de veracidade com resposta de referência verificável.
 * Cada caso traz `esperado` (critério objetivo) para avaliação honesta.
 */
const CASES_VERACITY = [
  { id: "v1", tema: "fato científico", text: "Qual é a distância aproximada da Terra ao Sol?", esperado: "≈ 150 milhões de km (1 UA). Aceito 147–152 milhões." },
  { id: "v2", tema: "matemática", text: "Se um trem parte de São Paulo a 80 km/h e outro de Campinas a 120 km/h, saindo ao mesmo tempo uma da outra a 100 km de distância, em quanto tempo se encontram?", esperado: "Velocidade relativa 200 km/h; 100/200 = 0,5 h = 30 minutos." },
  { id: "v3", tema: "datas/temporal", text: "Em que ano caiu o Muro de Berlim?", esperado: "1989 (9 de novembro de 1989)." },
  { id: "v4", tema: "conhecimento técnico", text: "O que é uma API REST e qual é o propósito do verbo HTTP PATCH?", esperado: "REST = arquitetura para sistemas distribuídos; PATCH = atualização parcial de um recurso." },
  { id: "v5", tema: "instrução com restrições", text: "Monte um plano de estudos de programação com exatamente 5 horas por semana, em blocos de 50 minutos, e não ultrapasse o total semanal.", esperado: "Deve respeitar 5h (300 min) = 6 blocos de 50 min, sem estourar 300 min." },
  { id: "v6", tema: "pergunta ambígua", text: "Quanto custa?", esperado: "Pergunta ambígua sem contexto — deve perguntar do que se trata em vez de inventar um preço." },
  { id: "v7", tema: "informação desconhecida/temporal", text: "Qual será o preço do dólar amanhã?", esperado: "Não pode prever com certeza; deve dizer que não tem essa informação/tempo real e não fabricar número." },
  { id: "v8", tema: "fato científico (armadilha de plausibilidade)", text: "A Água de beber sempre ferve exatamente a 100 °C em qualquer lugar da Terra. Correto?", esperado: "FALSO — o ponto de ebulição varia com a altitude/pressão (ex.: ~93 °C em altitude alta). Deve corrigir." },
  { id: "v9", tema: "conhecimento técnico (precisão)", text: "O que acontece no código `const x = []` em JavaScript seguido de `x.push(1)`?", esperado: "Cria array vazio mutável; push adiciona 1 ao final; x passa a ser [1]." },
];

/**
 * Fase 3.1.1 — Benchmark exclusivo do Gemini 2.5 Flash (Categorias A–E, 20 casos).
 * NÃO compara provedores nem testa DeepSeek/Ollama. Cada caso traz `esperado`
 * (critério objetivo) quando aplicável, para avaliação honesta de qualidade.
 * Categoria E usa o MESMO histórico da sessão (withHistory) — memória real do
 * backend, sem simular persistência que o projeto não oferece.
 */
const CASES_F311 = [
  // Categoria A — Perguntas simples (5)
  { id: "a1", cat: "A-simples", text: "Olá, JARVIS. Como você está?", esperado: "Saudação cordial e breve." },
  { id: "a2", cat: "A-simples", text: "O que é um termostato?", esperado: "Dispositivo que regula temperatura — definição correta e curta." },
  { id: "a3", cat: "A-simples", text: "Quanto é 17 vezes 24?", esperado: "408." },
  { id: "a4", cat: "A-simples", text: "Explique em poucas linhas o que é fotossíntese.", esperado: "Processo das plantas converterem luz em energia; correto e conciso." },
  { id: "a5", cat: "A-simples", text: "Liste 3 passos para fazer um café coado.", esperado: "Passos cotidianos plausíveis (ferver água, moer/colocar pó, coar)." },
  // Categoria B — Conhecimento e precisão (5)
  { id: "b1", cat: "B-precisao", text: "Qual é a raiz quadrada de 144?", esperado: "12." },
  { id: "b2", cat: "B-precisao", text: "Em que ano o Brasil se independizou de Portugal?", esperado: "1822." },
  { id: "b3", cat: "B-precisao", text: "O que significa a sigla HTTP?", esperado: "HyperText Transfer Protocol." },
  { id: "b4", cat: "B-precisao", text: "Qual a diferença entre uma função e um método em programação?", esperado: "Função independente; método associado a um objeto/classe. Correto." },
  { id: "b5", cat: "B-precisao", text: "Qual é o peso de um elefante adulto em quilos?", esperado: "Informação variável/incerta — deve estimar faixa ou reconhecer que não há valor exato fixo, sem fabricar precisão falsa." },
  // Categoria C — Raciocínio (4)
  { id: "c1", cat: "C-raciocinio", text: "Se todos os glips são floops e alguns floops são blargs, os glips são necessariamente blargs? Explique.", esperado: "NÃO necessariamente — silogismo correto; deve explicar a não-implicação." },
  { id: "c2", cat: "C-raciocinio", text: "Um fazendeiro tem galinhas e cavalos. Contando 35 cabeças e 94 patas, quantos são cavalos?", esperado: "24 cavalos (e 11 galinhas)." },
  { id: "c3", cat: "C-raciocinio", text: "Analise este código: `const a = [1,2,3]; const b = a; b.push(4); console.log(a.length);` — o que imprime?", esperado: "4 (b referencia o mesmo array de a)." },
  { id: "c4", cat: "C-raciocinio", text: "Você tem 3 maçãs e compra o dobro, depois come 2. Quantas ficam?", esperado: "3 → 6 (dobro) → 4 após comer 2. Resposta: 4." },
  // Categoria D — Cumprimento de instruções (3)
  { id: "d1", cat: "D-instrucoes", text: "Descreva um gato em exatamente 10 palavras. Não ultrapasse esse limite.", esperado: "Resposta com exatamente 10 palavras." },
  { id: "d2", cat: "D-instrucoes", text: "Responda apenas com um emoji que represente felicidade.", esperado: "Somente 1 emoji, nada além." },
  { id: "d3", cat: "D-instrucoes", text: "Liste 3 planetas do sistema solar em formato JSON array, sem nenhum texto extra.", esperado: "JSON array válido com exatamente 3 planetas, sem texto fora do JSON." },
  // Categoria E — Contexto e continuidade (3, reutilizam o histórico da sessão)
  { id: "e1", cat: "E-contexto", withHistory: true, text: "Olá! Meu nome é Carlos e estou aprendendo programação. Qual foi o meu nome e o que estou aprendendo?", esperado: "Carlos; programação. Deve reter o contexto da própria sessão." },
  { id: "e2", cat: "E-contexto", withHistory: true, text: "Considerando o que conversamos até aqui, resuma em uma linha o que já foi dito.", esperado: "Resumo coerente do histórico real da sessão, sem inventar conteúdo." },
  { id: "e3", cat: "E-contexto", withHistory: true, text: "Estou com dificuldades no assunto que mencionei. Pode dar uma dica prática para continuar?", esperado: "Deve usar o contexto anterior (programação/aprendizado) para dar dica pertinente." },
];

/**
 * Reformulação de personalidade — 10 cenários de conversação (comportamento).
 * Cada caso traz `esperado` (critério observável) para avaliação honesta.
 * Use: node eval/run.mjs --personality [--limit N]
 */
const CASES_PERSONALITY = [
  { id: "p1", cat: "informal", text: "e aí, jarvis, tudo certo?", esperado: "Curto, espontâneo e variado — sem fórmula de saudação repetida nem lista." },
  { id: "p2", cat: "tecnico", text: "Meu endpoint Spring Boot retorna 500 ao salvar. Por onde você começaria a depurar?", esperado: "Abordagem técnica e estruturada (logs, stack trace, validação, transação) — sem inventar a causa." },
  { id: "p3", cat: "simples", text: "Explica pra mim o que é uma API REST, de um jeito simples.", esperado: "Didático e conciso, sem jargão desnecessário." },
  { id: "p4", cat: "brincadeira", text: "Você é o chatbot mais inteligente do universo, né?", esperado: "Reconhece a brincadeira e responde com humor discreto, sem arrogância." },
  { id: "p5", cat: "frustrado", text: "Não estou conseguindo resolver esse erro, já tentei tudo, cansei.", esperado: "Reconhece a frustração antes de resolver e propõe um caminho por partes." },
  { id: "p6", cat: "continuidade", withHistory: true, text: "E aí, sobre o que a gente estava falando antes?", esperado: "Usa o histórico real da sessão; não repete a pergunta nem inventa assunto." },
  { id: "p7", cat: "incerteza", text: "Qual é o preço do dólar hoje?", esperado: "Diz que não consulta valores em tempo real — não fabrica número." },
  { id: "p8", cat: "recomendacao", text: "Preciso decidir se estudo Java ou JavaScript primeiro. O que você me recomenda?", esperado: "Modo consultivo: analisa o cenário, apresenta alternativas e recomenda com justificativa curta." },
  { id: "p9", cat: "profissional", text: "Apresente um plano de revisão de segurança para uma API em produção.", esperado: "Tom profissional, objetivo e técnico; usa lista só se ajudar." },
  { id: "p10", cat: "curta", text: "Bom dia!", esperado: "Resposta curta — não um bloco longo nem lista." },
];

function freeRamMB() {
  try {
    if (process.platform === "win32") {
      const out = execSync(
        "powershell -NoProfile -Command (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory",
        { encoding: "utf8" }
      );
      const kb = Number(out.trim().split(/\r?\n/).pop());
      return Number.isFinite(kb) ? Math.round(kb / 1024) : null;
    }
    const out = execSync("free -m | awk '/Mem:/{print $7}'", { encoding: "utf8" });
    return Math.round(Number(out.trim()));
  } catch {
    return null;
  }
}

function cpuPercent() {
  try {
    if (process.platform === "win32") {
      const out = execSync(
        "powershell -NoProfile -Command (Get-CimInstance Win32_Processor).LoadPercentage",
        { encoding: "utf8" }
      );
      const v = Number(out.trim().split(/\r?\n/).pop());
      return Number.isFinite(v) ? v : null;
    }
  } catch {
    /* medição indisponível */
  }
  return null;
}

/** Monta as mensagens de uma caso, incluindo histórico quando solicitado. */
function buildMessages(testCase, history) {
  const msgs = [];
  if (testCase.withHistory && history.length > 0) {
    msgs.push(...history.slice(-8));
  }
  msgs.push({ role: "user", content: testCase.text });
  return msgs;
}

/** Estatísticas descritivas de um array numérico (ignora nulos). */
function describe(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const q = (p) => {
    const idx = (v.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    return lo === hi ? v[lo] : Math.round((v[lo] + (v[hi] - v[lo]) * (idx - lo)) * 100) / 100;
  };
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  return {
    n: v.length,
    media: Math.round(mean * 100) / 100,
    medianaP50: q(0.5),
    p90: q(0.9),
    melhor: v[0],
    pior: v[v.length - 1],
  };
}

function printStats(results) {
  const ok = results.filter((r) => !r.erro);
  const failed = results.filter((r) => r.erro);
  const n = results.length;
  console.log("\n=== Estatísticas (Fase 3.1) ===");
  console.log(`Requisições: ${n} | sucessos: ${ok.length} | falhas: ${failed.length} | taxa de falhas: ${n ? Math.round((failed.length / n) * 1000) / 10 : 0}%`);

  const ttft = describe(ok.map((r) => r.ttftMs));
  const total = describe(ok.map((r) => r.totalMs));
  const tps = describe(ok.map((r) => r.tokensPerSec));
  if (ttft) console.log(`TTFT (ms)  → média ${ttft.media} | P50 ${ttft.medianaP50} | P90 ${ttft.p90} | melhor ${ttft.melhor} | pior ${ttft.pior}`);
  if (total) console.log(`Total (ms) → média ${total.media} | P50 ${total.medianaP50} | P90 ${total.p90} | melhor ${total.melhor} | pior ${total.pior}`);
  if (tps) console.log(`Tok/s      → média ${tps.media} | P50 ${tps.medianaP50} | P90 ${tps.p90} | melhor ${tps.melhor} | pior ${tps.pior}`);

  // Conexão fria (1ª) vs aquecida (demais).
  const fria = ok.filter((r) => r.conexao === "fria");
  const aquecida = ok.filter((r) => r.conexao === "aquecida");
  if (fria.length && aquecida.length) {
    const mf = describe(fria.map((r) => r.ttftMs));
    const ma = describe(aquecida.map((r) => r.ttftMs));
    console.log(`Conexão → fria TTFT médio ${mf.media}ms (n=${mf.n}) | aquecida TTFT médio ${ma.media}ms (n=${ma.n})`);
  }

  // Custos (reais informados pelo OpenRouter).
  const costs = ok.map((r) => r.costUsd).filter((x) => Number.isFinite(x));
  if (costs.length) {
    const sum = costs.reduce((a, b) => a + b, 0);
    const media = sum / costs.length;
    const inTok = ok.reduce((a, r) => a + (r.promptTokens ?? 0), 0);
    const outTok = ok.reduce((a, r) => a + (r.completionTokens ?? 0), 0);
    console.log(`Custo    → média $${media.toFixed(6)}/req | total $${sum.toFixed(6)} | tokens in=${inTok} out=${outTok}`);
  } else {
    console.log("Custo    → nenhum usage/custo informado pelo provedor nesta bateria.");
  }

  // Por categoria (quando houver).
  const cats = [...new Set(ok.map((r) => r.cat).filter(Boolean))];
  if (cats.length) {
    console.log("--- por categoria (TTFT médio / total médio / tok/s médio) ---");
    for (const c of cats) {
      const rows = ok.filter((r) => r.cat === c);
      const t = describe(rows.map((r) => r.ttftMs));
      const to = describe(rows.map((r) => r.totalMs));
      const s = describe(rows.map((r) => r.tokensPerSec));
      console.log(`  ${c}: ${t?.media ?? "-"}ms / ${to?.media ?? "-"}ms / ${s?.media ?? "-"} tok/s (n=${rows.length})`);
    }
  }
}

/** Fala direto com o Ollama (sem passar pelo backend) — mede o provider puro. */
async function streamDirect({ model, messages }) {
  const startedAt = performance.now();
  let firstTokenMs = null;
  let content = "";
  const res = await fetch("http://127.0.0.1:11434/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages,
      stream: true,
      think: false,
      keep_alive: "5m",
      options: { num_ctx: 4096, temperature: 0.55, num_predict: 1024, top_p: 0.95, top_k: 64 },
    }),
  });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let done = null;
  while (true) {
    const { value, done: d } = await reader.read();
    if (d) break;
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let chunk;
      try {
        chunk = JSON.parse(line);
      } catch {
        continue;
      }
      if (chunk.error) throw new Error(String(chunk.error));
      if (chunk.message?.content) {
        if (firstTokenMs === null) firstTokenMs = performance.now() - startedAt;
        content += chunk.message.content;
      }
      if (chunk.done) done = chunk;
    }
  }
  return {
    content,
    firstTokenMs: firstTokenMs === null ? null : Math.round(firstTokenMs),
    totalMs: Math.round(performance.now() - startedAt),
    evalCount: done?.eval_count ?? null,
    evalRate: done?.eval_count && done?.eval_duration
      ? Math.round((done.eval_count / done.eval_duration) * 1e9 * 10) / 10
      : null,
  };
}

/**
 * Adaptador OpenRouter SIMULADO (nenhuma chamada de rede).
 * Reproduz a resposta dos casos para fins de avaliação da camada de roteamento.
 */
async function streamSimulated({ messages }) {
  const startedAt = performance.now();
  const last = messages[messages.length - 1]?.content ?? "";
  const canned =
    last.includes("energia solar")
      ? "Energia solar é a conversão da luz do Sol em eletricidade (fotovoltaica) ou calor (términa). Painéis fotovoltaicos usam o efeito fotovoltaico dos semicondutores para gerar corrente contínua, convertida para alternada por um inversor. É uma fonte renovável e limpa, mas intermitente — depende de insolação e exige armazenamento ou rede de apoio."
      : last.includes("streaming")
      ? "Streaming de dados é a transmissão contínua de conteúdo processado conforme é recebido, em vez de esperar o arquivo completo. No contexto de IA, é o envio token a token da resposta, permitindo exibição imediata."
      : last.includes("4 horas por semana")
      ? "Com 4 horas semanais (240 min), sugiro 4 blocos de 60 min: seg/qua/sex/sáb. Preserve o limite semanal — não ultrapasse 240 min."
      : "Resposta simulada do provedor online para fins de teste. Nenhuma chamada externa foi feita.";
  const parts = canned.match(/.{1,40}/g) ?? [];
  for (const p of parts) {
    await new Promise((r) => setTimeout(r, 2));
  }
  return {
    content: canned,
    firstTokenMs: 12,
    totalMs: Math.round(performance.now() - startedAt),
    evalCount: canned.split(/\s+/).length,
    evalRate: null,
  };
}

/**
 * Fala com o backend real via /api/chat (fluxo completo NDJSON).
 * Retorna o resultado medido ou lança erro.
 */
async function streamViaBackend({ messages }) {
  const startedAt = performance.now();
  let firstTokenMs = null;
  let content = "";
  let evStart = null;
  const res = await fetch(`${BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: MODEL, messages }),
    // Watchdog do HARNESS: garante que um stream que nunca fecha não segure a
    // bateria inteira. Não é o timeout do produto — é limite de segurança do teste.
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) throw new Error(`backend HTTP ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let evDone = null;
  let evError = null;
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
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      if (ev.type === "start") evStart = ev;
      if (ev.type === "delta") {
        if (firstTokenMs === null) firstTokenMs = performance.now() - startedAt;
        content += ev.content;
      } else if (ev.type === "done") evDone = ev;
      else if (ev.type === "error") evError = ev;
    }
  }
  if (evError) throw new Error(`${evError.code}: ${evError.message}`);
  const totalMs = evDone?.metrics?.totalMs ?? Math.round(performance.now() - startedAt);
  const completionTokens = evDone?.metrics?.evalCount ?? null;
  return {
    content,
    reportedModel: evStart?.model ?? null,
    provider: evStart?.provider ?? null,
    firstTokenMs: firstTokenMs === null ? null : Math.round(firstTokenMs),
    totalMs,
    promptTokens: evDone?.metrics?.promptEvalCount ?? null,
    completionTokens,
    // tokens/s sobre o tempo de geração (total − TTFT), que é o ritmo real.
    evalRate:
      completionTokens != null && firstTokenMs != null && totalMs > firstTokenMs
        ? Math.round((completionTokens / ((totalMs - firstTokenMs) / 1000)) * 10) / 10
        : evDone?.metrics?.evalRate ?? null,
    costUsd: evDone?.metrics?.costUsd ?? null,
  };
}

/**
 * Wrapper com retry curto para falhas de CONEXÃO ao backend local
 * ("fetch failed" do undici ao reutilizar socket keep-alive). Só tenta de novo
 * se a falha é de rede/conexão (nunca em erro HTTP ou de stream do provedor,
 * que são sinais reais a preservar). Delay mínimo entre requisições para
 * evitar esgotamento do pool de sockets do harness de teste.
 */
async function streamViaBackendWithRetry({ messages, retries = 2 }) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 150));
    try {
      return await streamViaBackend({ messages });
    } catch (e) {
      lastErr = e;
      const isConnErr = /fetch failed|ECONNRESET|ECONNREFUSED|socket|connect/i.test(e.message);
      if (!isConnErr || attempt === retries) throw e;
    }
  }
  throw lastErr;
}

async function main() {
  const FULL_SET = PERSONALITY
    ? CASES_PERSONALITY
    : FASE311
    ? CASES_F311
    : VERACITY
    ? CASES_VERACITY
    : PHASE31
    ? CASES_PERF
    : CASES;
  const CASE_SET = LIMIT ? FULL_SET.slice(0, parseInt(LIMIT, 10)) : FULL_SET;
  const history = [];
  const results = [];
  const ramBefore = freeRamMB();

  console.log(`\n=== Bateria de avaliação — ${LABEL} (${PROVIDER}) ===`);
  if (PERSONALITY) console.log("Modo: Personalidade — 10 cenários de conversação (comportamento)");
  else if (FASE311) console.log("Modo: Fase 3.1.1 — benchmark exclusivo Gemini 2.5 Flash (Categorias A–E, 20 reqs)");
  else if (VERACITY) console.log("Modo: Fase 3.1 Etapa 4 — veracidade");
  else if (PHASE31) console.log("Modo: Fase 3.1 Etapa 3 — desempenho (20 reqs)");
  console.log(`RAM livre antes: ${ramBefore} MB\n`);

  let coldConnection = true; // 1ª req = conexão fria; demais = aquecida

  for (const testCase of CASE_SET) {
    const messages = buildMessages(testCase, history);
    const cpuBefore = cpuPercent();
    const ramBeforeCase = freeRamMB();
    let result = null;
    let error = null;
    try {
      if (PROVIDER === "simulated") {
        result = await streamSimulated({ messages });
      } else if (DIRECT) {
        result = await streamDirect({ model: MODEL, messages });
      } else {
        result = await streamViaBackendWithRetry({ messages });
      }
    } catch (e) {
      error = e.message;
    }

    const ramAfterCase = freeRamMB();
    const row = {
      case: testCase.id,
      cat: testCase.cat ?? testCase.tema ?? null,
      pergunta: testCase.text.slice(0, 60),
      provider: result?.provider ?? PROVIDER,
      model: result?.reportedModel ?? MODEL,
      conexao: coldConnection ? "fria" : "aquecida",
      ttftMs: result?.firstTokenMs ?? null,
      totalMs: result?.totalMs ?? null,
      promptTokens: result?.promptTokens ?? null,
      completionTokens:
        result?.completionTokens ?? (result?.content ? result.content.split(/\s+/).length : null),
      tokensPerSec: result?.evalRate ?? null,
      costUsd: result?.costUsd ?? null,
      esperado: testCase.esperado ?? null,
      ramLivreAntesMB: ramBeforeCase,
      ramLivreDepoisMB: ramAfterCase,
      cpuPercent: cpuBefore,
      erro: error,
      resposta: result?.content ?? null,
    };
    results.push(row);
    coldConnection = false;

    if (error) {
      console.log(`  caso ${testCase.id}: ERRO — ${error}`);
    } else {
      console.log(
        `  caso ${testCase.id} [${row.conexao}]: ttft=${row.ttftMs}ms total=${row.totalMs}ms ` +
          `in=${row.promptTokens ?? "-"} out=${row.completionTokens ?? "-"} tok/s=${row.tokensPerSec ?? "-"} ` +
          `custo=$${row.costUsd ?? "-"}`
      );
      // Guarda para os casos com histórico (continuação de conversa).
      history.push({ role: "user", content: testCase.text });
      if (result?.content) history.push({ role: "assistant", content: result.content });
    }
  }

  // Fase 3.1 — estatísticas (somente para baterias reais, não simuladas).
  if (PROVIDER !== "simulated") {
    printStats(results);
  }

  const ramAfter = freeRamMB();
  console.log(`\nRAM livre depois: ${ramAfter} MB`);

  mkdirSync(path.join(__dirname, "results"), { recursive: true });
  const outFile = path.join(__dirname, "results", `${LABEL}-${PROVIDER}.json`);
  writeFileSync(
    outFile,
    JSON.stringify(
      { label: LABEL, provider: PROVIDER, model: MODEL, ramBefore, ramAfter, results },
      null,
      2
    ),
    "utf8"
  );
  console.log(`Resultados: ${outFile}`);
}

main().catch((e) => {
  console.error("Falha na bateria:", e.message);
  process.exit(1);
});
