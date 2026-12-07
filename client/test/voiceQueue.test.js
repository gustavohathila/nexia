import test from "node:test";
import assert from "node:assert/strict";

import { createVoiceController } from "../src/services/voice/queue.js";
import { readVoicePref, writeVoicePref } from "../src/services/voice/prefs.js";

/**
 * Testes da fila de áudio (Fase 7) — controller puro, 100% offline.
 * fetchAudio e player são injetados: nenhum crédito real é consumido.
 *
 * Cobre os 12 itens obrigatórios do frontend: desativada, autoplay,
 * persistência, pausar, continuar, interromper, desativar em reprodução,
 * nova resposta cancela a anterior, teto da fila, falha de áudio,
 * flush no finish e duas respostas consecutivas sem mistura.
 */

// Trechos ≥ 60 chars terminando em "." — o espaço é acrescentado no push
// (a fronteira exige espaço após o ponto-final para emitir durante o stream).
const S1 = "Bom dia, senhor. O sistema está pronto para começar o expediente de hoje.";
const S2 = "A previsão do tempo mostra um dia ensolarado e agradável para a tarde.";
const S3 = "Sua agenda interna está livre pela manhã, então o tempo é seu para estudar.";
const S4 = "Quando quiser, é só pedir que eu organize as tarefas por ordem de prioridade.";
const S5 = "Estou encerrando por aqui, senhor, mas permaneço à disposição para o que precisar.";

function makeHarness({ enabled = false, failTexts = null, failCode = "TTS_ERROR", gated = false, maxPending = 40 } = {}) {
  const calls = [];
  const revoked = [];
  const players = [];
  const gates = [];
  const metrics = { maxPendingSeen: 0 };
  let seq = 0;

  const fetchAudio = (text, { signal } = {}) => {
    calls.push(text);
    if (failTexts && failTexts.has(text)) {
      const err = new Error("Falha simulada de síntese.");
      err.code = failCode;
      return Promise.reject(err);
    }
    if (gated) {
      return new Promise((resolve, reject) => {
        gates.push(() => resolve(`blob:audio-${++seq}`));
        signal?.addEventListener("abort", () => {
          const err = new Error("abortado");
          err.name = "AbortError";
          reject(err);
        });
      });
    }
    return Promise.resolve(`blob:audio-${++seq}`);
  };

  const createPlayer = ({ onEnded, onError }) => {
    const p = {
      sources: [],
      stopCalls: 0,
      playCalls: 0,
      pauseCalls: 0,
      _src: "",
      handlers: { onEnded, onError },
    };
    Object.defineProperty(p, "src", {
      get() {
        return p._src;
      },
      set(value) {
        p._src = value;
        p.sources.push(value);
      },
    });
    p.play = () => {
      p.playCalls += 1;
      return Promise.resolve();
    };
    p.pause = () => {
      p.pauseCalls += 1;
    };
    p.stop = () => {
      p.stopCalls += 1;
      p._src = "";
    };
    // Simula o fim natural do áudio (evento "ended").
    p.end = () => p.handlers.onEnded?.();
    players.push(p);
    return p;
  };

  const ctrl = createVoiceController({
    fetchAudio,
    createPlayer,
    onStateChange: (snap) => {
      for (const r of Object.values(snap.responses)) {
        if (r.pending > metrics.maxPendingSeen) metrics.maxPendingSeen = r.pending;
      }
    },
    revokeUrl: (url) => {
      revoked.push(url);
    },
    initialEnabled: enabled,
    maxPending,
  });

  async function settle() {
    for (let i = 0; i < 12; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  return { ctrl, player: players[0], calls, revoked, gates, metrics, settle };
}

// ---------------------------------------------------------------------------
// 1. Desativada: nada é buscado nem reproduzido
// ---------------------------------------------------------------------------

test("voz: desativada — nenhum áudio é buscado e o status fica off", async () => {
  const h = makeHarness({ enabled: false });

  h.ctrl.start("r1");
  h.ctrl.push("r1", `${S1} `);
  h.ctrl.finish("r1");
  await h.settle();

  assert.equal(h.calls.length, 0, "nenhuma chamada à API de voz");
  assert.equal(h.player.playCalls, 0, "player intocado");

  const s = h.ctrl.getState();
  assert.equal(s.enabled, false);
  assert.equal(s.status, "off");
  assert.deepEqual(s.responses, {}, "sem resposta registrada");
});

// ---------------------------------------------------------------------------
// 2. Ativada: busca e reproduz o primeiro trecho (autoplay)
// ---------------------------------------------------------------------------

test("voz: ativada — busca e toca o primeiro trecho automaticamente", async () => {
  const h = makeHarness({ enabled: true });

  h.ctrl.start("r1");
  h.ctrl.push("r1", `${S1} `);
  await h.settle();

  assert.equal(h.calls.length, 1, "uma única busca por trecho");
  assert.equal(h.calls[0], S1, "texto íntegro enviado (sem corte no meio)");

  const s = h.ctrl.getState();
  assert.equal(s.status, "playing");
  assert.equal(s.responses.r1.status, "playing");
  assert.equal(h.player.sources[0], "blob:audio-1", "primeiro áudio no player");
  assert.equal(h.player.playCalls, 1, "reprodução iniciada");
});

// ---------------------------------------------------------------------------
// 3. Persistência da preferência (localStorage)
// ---------------------------------------------------------------------------

test("voz: preferência 'Resposta por voz' persiste e tolera storage quebrado", () => {
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, v),
  };

  assert.equal(readVoicePref(storage), false, "padrão: desativada");
  writeVoicePref(true, storage);
  assert.equal(storage.getItem("jarvis:voice"), "true", "gravado no padrão do projeto");
  assert.equal(readVoicePref(storage), true, "reativada após recarregar");
  writeVoicePref(false, storage);
  assert.equal(readVoicePref(storage), false, "desativada persiste também");

  const broken = {
    getItem() {
      throw new Error("sem acesso");
    },
    setItem() {
      throw new Error("sem acesso");
    },
  };
  assert.equal(readVoicePref(broken), false, "falha de leitura vira desativada");
  assert.doesNotThrow(() => writeVoicePref(true, broken), "gravação não propaga erro");
});

// ---------------------------------------------------------------------------
// 4–5. Pausar e continuar
// ---------------------------------------------------------------------------

test("voz: pausar durante reprodução muda o status para paused", async () => {
  const h = makeHarness({ enabled: true });
  h.ctrl.start("r1");
  h.ctrl.push("r1", `${S1} `);
  await h.settle();
  assert.equal(h.ctrl.getState().status, "playing");

  h.ctrl.pause();

  const s = h.ctrl.getState();
  assert.equal(s.status, "paused");
  assert.equal(s.responses.r1.status, "paused");
  assert.equal(h.player.pauseCalls, 1, "player pausado");
});

test("voz: continuar após a pausa retoma a reprodução", async () => {
  const h = makeHarness({ enabled: true });
  h.ctrl.start("r1");
  h.ctrl.push("r1", `${S1} `);
  await h.settle();
  h.ctrl.pause();
  assert.equal(h.ctrl.getState().status, "paused");

  h.ctrl.resume();
  await h.settle();

  const s = h.ctrl.getState();
  assert.equal(s.status, "playing");
  assert.equal(s.responses.r1.status, "playing");
  assert.equal(h.player.playCalls, 2, "play chamado de novo");
});

// ---------------------------------------------------------------------------
// 6. Interromper: para, revoga URLs prontas e mantém a que está tocando
// ---------------------------------------------------------------------------

test("voz: interromper para a reprodução e libera os áudios prontos da fila", async () => {
  const h = makeHarness({ enabled: true });
  h.ctrl.start("r1");
  h.ctrl.push("r1", `${S1} `);
  await h.settle(); // S1 tocando
  h.ctrl.push("r1", `${S2} `);
  await h.settle(); // S2 pronto, aguardando

  h.ctrl.stop();

  const s = h.ctrl.getState();
  assert.equal(h.player.stopCalls, 1, "player parado");
  assert.equal(s.status, "idle", "sem reprodução nem fila ativa");
  assert.equal(s.responses.r1.status, "idle");
  assert.ok(h.revoked.includes("blob:audio-2"), "URL pronta revogada (memória liberada)");
  assert.ok(!h.revoked.includes("blob:audio-1"), "URL em reprodução mantida");
});

// ---------------------------------------------------------------------------
// 7. Desativar durante reprodução: interrompe na hora e bloqueia novos áudios
// ---------------------------------------------------------------------------

test("voz: desativar durante reprodução interrompe tudo e impede novos áudios", async () => {
  const h = makeHarness({ enabled: true });
  h.ctrl.start("r1");
  h.ctrl.push("r1", `${S1} `);
  await h.settle();
  assert.equal(h.ctrl.getState().status, "playing");

  h.ctrl.setEnabled(false);

  let s = h.ctrl.getState();
  assert.equal(s.enabled, false);
  assert.equal(s.status, "off");
  assert.deepEqual(s.responses, {}, "fila limpa");
  assert.ok(h.player.stopCalls >= 1, "áudio em reprodução parado imediatamente");

  const before = h.calls.length;
  h.ctrl.start("r2");
  h.ctrl.push("r2", `${S2} `);
  h.ctrl.finish("r2");
  await h.settle();

  s = h.ctrl.getState();
  assert.equal(h.calls.length, before, "nenhuma nova chamada com a voz desativada");
  assert.equal(s.status, "off");
  assert.equal(h.player.playCalls, 1, "nada foi reproduzido depois");
});

// ---------------------------------------------------------------------------
// 8. Nova resposta cancela a anterior
// ---------------------------------------------------------------------------

test("voz: nova resposta invalida a anterior (para, revoga e não mistura)", async () => {
  const h = makeHarness({ enabled: true });
  h.ctrl.start("r1");
  h.ctrl.push("r1", `${S1} `);
  await h.settle(); // r1 tocando
  const stopBefore = h.player.stopCalls;

  h.ctrl.start("r2"); // nova pergunta do usuário
  h.ctrl.push("r2", `${S2} `);
  await h.settle();

  const s = h.ctrl.getState();
  assert.ok(h.player.stopCalls > stopBefore, "áudio anterior parado");
  assert.ok(h.revoked.includes("blob:audio-1"), "URL da resposta anterior revogada");
  assert.deepEqual(Object.keys(s.responses), ["r2"], "só a resposta nova fica registrada");
  assert.equal(s.responses.r2.status, "playing");
  assert.deepEqual(h.player.sources, ["blob:audio-1", "blob:audio-2"], "ordem preservada, sem sobreposição");
  assert.deepEqual(h.calls, [S1, S2], "cada resposta busca só o seu texto");
});

// ---------------------------------------------------------------------------
// 9. Teto da fila
// ---------------------------------------------------------------------------

test("voz: fila respeita o teto — buscas simultâneas limitadas, excesso descartado", async () => {
  const h = makeHarness({ enabled: true, gated: true, maxPending: 2 });
  h.ctrl.start("r1");
  for (const text of [S1, S2, S3, S4, S5]) h.ctrl.push("r1", `${text} `);
  await h.settle();

  assert.equal(h.calls.length, 2, "apenas 2 buscas em paralelo (gated)");
  assert.ok(!h.calls.includes(S3), "terceiro trecho nunca foi à API");
  assert.ok(!h.calls.includes(S4) && !h.calls.includes(S5), "demais também segurados");

  const s = h.ctrl.getState();
  assert.ok(s.responses.r1.pending <= 2, `pendentes = ${s.responses.r1.pending} ≤ 2`);
  assert.ok(h.metrics.maxPendingSeen <= 2, "nenhum snapshot excedeu o teto");

  h.ctrl.cancelAll(); // aborta as buscas presas
});

// ---------------------------------------------------------------------------
// 10. Falha de áudio não trava a fila
// ---------------------------------------------------------------------------

test("voz: falha num trecho não trava a fila — o próximo continua tocando", async () => {
  const h = makeHarness({ enabled: true, failTexts: new Set([S1]) });
  h.ctrl.start("r1");
  h.ctrl.push("r1", `${S1} `);
  await h.settle();

  let s = h.ctrl.getState();
  assert.equal(s.error?.code, "TTS_ERROR", "erro visível no estado");
  assert.ok(s.responses.r1.error, "erro anexado à resposta");
  assert.equal(s.responses.r1.status, "error");

  h.ctrl.push("r1", `${S2} `);
  await h.settle();

  s = h.ctrl.getState();
  assert.equal(s.status, "playing", "fila seguiu para o próximo trecho");
  assert.equal(s.responses.r1.status, "playing");
  // S1 falhou antes de gerar URL (contador não avança): S2 é o audio-1.
  assert.deepEqual(h.player.sources, ["blob:audio-1"], "só o trecho válido tocou");
});

// ---------------------------------------------------------------------------
// 11. Flush no finish emite o último (e único) trecho de resposta curta
// ---------------------------------------------------------------------------

test("voz: finish faz flush — resposta curta menor que o mínimo é narrada", async () => {
  const h = makeHarness({ enabled: true });
  h.ctrl.start("r1");
  h.ctrl.push("r1", "Tudo certo."); // < 60 chars, sem fronteira durante o stream
  await h.settle();
  assert.equal(h.calls.length, 0, "nada emitido antes do finish");

  h.ctrl.finish("r1");
  await h.settle();

  assert.equal(h.calls.length, 1, "flush emitiu o trecho final");
  assert.equal(h.calls[0], "Tudo certo.", "texto íntegro, sem perdas");
  const s = h.ctrl.getState();
  assert.equal(s.status, "playing");
  assert.equal(h.player.sources[0], "blob:audio-1");
});

// ---------------------------------------------------------------------------
// 12. Duas respostas consecutivas sem mistura
// ---------------------------------------------------------------------------

test("voz: duas respostas consecutivas mantêm áudios e estados separados", async () => {
  const h = makeHarness({ enabled: true });

  h.ctrl.start("r1");
  h.ctrl.push("r1", `${S1} `);
  h.ctrl.finish("r1");
  await h.settle();
  assert.equal(h.ctrl.getState().responses.r1.status, "playing");
  h.player.end(); // primeira resposta termina de tocar
  assert.equal(h.ctrl.getState().responses.r1.status, "done");

  h.ctrl.start("r2");
  h.ctrl.push("r2", `${S2} `);
  h.ctrl.finish("r2");
  await h.settle();

  const s = h.ctrl.getState();
  assert.deepEqual(Object.keys(s.responses), ["r2"], "r1 encerrada some do estado ativo");
  assert.equal(s.responses.r2.status, "playing");
  assert.deepEqual(h.calls, [S1, S2], "cada resposta narra só o próprio texto");
  assert.deepEqual(h.player.sources, ["blob:audio-1", "blob:audio-2"], "sem duplicação nem mistura");
});

// ---------------------------------------------------------------------------
// 13. Erro de conta (HTTP 402 → TTS_PLAN/TTS_CREDITS): descarta pendentes
// ---------------------------------------------------------------------------

test("voz: erro de conta descarta os pendentes sem novas buscas (texto intacto)", async () => {
  // O primeiro trecho falha com o erro de conta vindo do backend (402);
  // os demais trechos da resposta NÃO devem ir para a API.
  const h = makeHarness({ enabled: true, failTexts: new Set([S1]), failCode: "TTS_PLAN" });

  h.ctrl.start("r1");
  for (const text of [S1, S2, S3, S4, S5]) h.ctrl.push("r1", `${text} `);
  h.ctrl.finish("r1");
  await h.settle();

  const s = h.ctrl.getState();
  assert.equal(s.error?.code, "TTS_PLAN", "erro de conta visível no estado");
  assert.equal(s.responses.r1.error, s.error.message, "erro anexado à resposta");
  assert.ok(!h.calls.includes(S3), "terceiro trecho nunca foi à API");
  assert.ok(!h.calls.includes(S4) && !h.calls.includes(S5), "demais pendentes descartados");
  assert.equal(s.responses.r1.pending, 0, "nenhum pendente restante");
  assert.ok(h.player.playCalls === 0 || h.player.sources.length <= 1, "sem nova reprodução em massa");

  // Novos trechos da MESMA resposta após o bloqueio também não vão à API.
  const before = h.calls.length;
  h.ctrl.push("r1", `${S2} `);
  await h.settle();
  assert.equal(h.calls.length, before, "segmento novo pós-erro não dispara busca");
});
