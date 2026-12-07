import test from "node:test";
import assert from "node:assert/strict";

import {
  createSegmenter,
  toSpeechText,
  SEGMENT_MIN_CHARS,
  SEGMENT_MAX_CHARS,
} from "../src/services/voice/segmenter.js";

/**
 * Testes da segmentação de voz (Fase 7) — lógica pura, 100% offline.
 * Cobre os 10 itens obrigatórios de "streaming" da spec: fragmentos,
 * limites de frase, frases longas, pontuação, acentos, ordem, último
 * trecho, resposta sem pontuação, cancelamento e respostas consecutivas.
 */

test("streaming: fragmentos pequenos não emitem antes do limite mínimo", () => {
  const s = createSegmenter();
  assert.deepEqual(s.push("Olá, tudo bem?"), [], "abaixo do mínimo e sem espaço após ?");

  const emitted = s.push(" Estamos prontos para começar a rotina de hoje");
  assert.deepEqual(emitted, [], "fronteira anterior ainda abaixo do mínimo");
  assert.ok(s.pending().includes("Olá, tudo bem?"), "texto fica pendente, não é perdido");
});

test("streaming: emite no limite da frase preservando a pontuação", () => {
  const s = createSegmenter();
  assert.deepEqual(s.push("Bom dia, senhor. "), []);

  const emitted = s.push(
    "Hoje o assistente está pronto para executar as tarefas do dia. "
  );
  assert.equal(emitted.length, 1, "agrupa as duas frases no primeiro limite");
  assert.ok(emitted[0].startsWith("Bom dia, senhor."), "ordem e vírgula preservadas");
  assert.ok(emitted[0].endsWith("do dia."), "ponto final preservado");
  assert.ok(emitted[0].length >= SEGMENT_MIN_CHARS);
});

test("streaming: frase longa é cortada no limite sem cortar palavras", () => {
  const words = [];
  while (words.join(" ").length < 500) words.push("palavra");
  const long = `${words.join(" ")}.`;

  const s = createSegmenter();
  const out = s.push(long);
  out.push(...s.flush());

  assert.ok(out.length >= 2, "frase de ~500 chars vira vários trechos");
  for (const piece of out) {
    assert.ok(
      piece.length <= SEGMENT_MAX_CHARS,
      `trecho de ${piece.length} chars excede o máximo`
    );
    for (const token of piece.split(" ")) {
      assert.match(token, /^palavra\.?$/, `token quebrado: "${token}"`);
    }
  }
  assert.equal(out.join(" "), long, "nada de conteúdo perdido");
});

test("streaming: acentos e caracteres especiais são preservados", () => {
  const s = createSegmenter();
  const out = s.push("A ação já começou e a solução está na próxima etapa, coração. ");
  out.push(...s.flush());

  const joined = out.join(" ");
  assert.match(joined, /ação/);
  assert.match(joined, /coração/);
  assert.match(joined, /solução/);
  assert.ok(joined.includes("."), "pontuação mantida");
});

test("streaming: a ordem original dos trechos é mantida", () => {
  const parts = [
    "Primeiro, vamos organizar as tarefas do dia por ordem de prioridade. ",
    "Segundo, conferir a previsão do tempo antes de sair. ",
    "Terceiro, revisar a agenda interna do sistema. ",
  ];
  const s = createSegmenter();
  const out = [];
  for (const part of parts) out.push(...s.push(part));
  out.push(...s.flush());

  assert.equal(out.join(" "), parts.join("").trim(), "concatenação = texto original");
});

test("streaming: flush emite o último trecho da resposta", () => {
  const s = createSegmenter();
  s.push("Tudo certo, senhor."); // resposta curta, sem emissão ainda
  const out = s.flush();

  assert.equal(out.length, 1, "último trecho não é descartado");
  assert.equal(out[0], "Tudo certo, senhor.");
  assert.equal(s.pending(), "", "nada sobra após o flush");
});

test("streaming: resposta sem pontuação final também é emitida no flush", () => {
  const s = createSegmenter();
  const text = "Vou verificar o clima agora e retorno com a previsão completa";
  s.push(text);
  assert.deepEqual(s.push(""), [], "sem pontuação não emite durante o stream");

  const out = s.flush();
  assert.equal(out.length, 1);
  assert.equal(out[0], text, "texto íntegro, sem cortes arbitrários");
});

test("streaming: markdown e blocos de código não são narrados", () => {
  const s = createSegmenter();
  s.push("Vou mostrar o código agora.\n");
  s.push("```js\nconst senha = 12345;\nconsole.log(senha);\n```\n");
  s.push("Pronto, **isso é tudo** que você precisa saber sobre [o assunto](https://x).");

  const out = s.flush();
  const joined = out.join(" ");

  assert.ok(joined.includes("Vou mostrar o código agora."), "prosa narrada");
  assert.ok(joined.includes("isso é tudo"), "negrito vira texto simples");
  assert.ok(joined.includes("o assunto"), "link vira texto visível");
  assert.ok(!joined.includes("senha"), "conteúdo de código NÃO narrado");
  assert.ok(!joined.includes("12345"), "segredo do exemplo não vaza para a voz");
  assert.ok(!joined.includes("*"), "sem marcadores de ênfase");
  assert.ok(!joined.includes("```"), "sem delimitadores de código");
});

test("streaming: cancelamento — segmentador descartado não vaza texto parcial", () => {
  const s1 = createSegmenter();
  s1.push("Trecho parcial da resposta antiga que nunca foi concluída");
  assert.ok(s1.pending().length > 0, "pendente existe até ser descartado");
  // O cancelamento real é descartar o segmentador (o useChat troca o id):
  // uma nova resposta nasce com um segmentador novo e limpo.
  const s2 = createSegmenter();
  const out = s2.push("Resposta nova, completamente diferente.");
  out.push(...s2.flush());

  const joined = out.join(" ");
  assert.ok(!joined.includes("antiga"), "nada da resposta anterior");
  assert.ok(joined.includes("Resposta nova"), "apenas o conteúdo novo");
});

test("streaming: duas respostas consecutivas mantêm segmentadores independentes", () => {
  const r1 = createSegmenter();
  const r2 = createSegmenter();

  const out1 = [...r1.push("Primeira resposta, senhor, com detalhes suficientes. ")];
  const out2 = [...r2.push("Segunda resposta veio logo em seguida, sem mistura. ")];
  out1.push(...r1.flush());
  out2.push(...r2.flush());

  assert.equal(out1.join(" "), "Primeira resposta, senhor, com detalhes suficientes.");
  assert.equal(out2.join(" "), "Segunda resposta veio logo em seguida, sem mistura.");
});

test("streaming: nova linha funciona como fronteira (listas do markdown)", () => {
  const s = createSegmenter();
  const out = s.push(
    "- Primeiro ponto importante aqui.\n- Segundo ponto também relevante aqui.\n"
  );
  out.push(...s.flush());

  assert.equal(out.length, 1, "lista agrupada num único trecho");
  assert.ok(out[0].includes("Primeiro ponto"), "itens preservados");
  assert.ok(!out[0].startsWith("- "), "marcador de lista removido da fala");
  assert.ok(!out[0].includes("\n- "), "demais marcadores removidos");
});

test("toSpeechText: remove formatação sem tocar em acentos nem pontuação", () => {
  const spoken = toSpeechText(
    "## Título\n\nIsso é **importante**: veja [guia](https://docs.com) — `código`.\n\n1. primeiro item"
  );
  assert.ok(spoken.startsWith("Título"), "título sem #");
  assert.ok(spoken.includes("é importante:"), "negrito e dois-pontos intactos");
  assert.ok(spoken.includes("guia"), "texto do link mantido");
  assert.ok(!spoken.includes("https://docs.com"), "URL não narrada");
  assert.ok(!spoken.includes("`"), "sem crases");
  assert.ok(!spoken.includes("1. primeiro"), "numeração de lista removida");
});
