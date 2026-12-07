import test from "node:test";
import assert from "node:assert/strict";

import {
  createMusicController,
  createSpeaker,
  fallbackDurationMs,
} from "../src/services/briefing/audio.js";

/**
 * Testes do áudio do briefing — Fase 8.
 *
 * Sem navegador: `createAudio` e `fetchAudio` são injetados (fakes), então
 * verificamos o CONTRATO de cada controlador:
 * - música ausente/erro nunca derruba o protocolo (start → false);
 * - ducking/unduck só age com música ativa;
 * - falas são SEQUENCIAIS (uma resolve antes da outra começar);
 * - TTS indisponível/bloqueado devolve ok:false com motivo estável;
 * - cancel() RESOLVE a promise pendente (não deixa o orquestrador preso).
 */

/* ------------------------------- fakes -------------------------------- */

/** Mínimo de HTMLMediaElement usado pelos controladores. */
class FakeAudio {
  constructor({ autoplayBlocked = false, failOnPlay = false } = {}) {
    this.src = "";
    this.volume = 1;
    this.loop = false;
    this.preload = "";
    this.currentTime = 0;
    this.paused = true;
    this._autoplayBlocked = autoplayBlocked;
    this._failOnPlay = failOnPlay;
    this._listeners = new Map();
    this.calls = { play: 0, pause: 0, load: 0, removeAttribute: 0 };
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this._listeners.get(type) ?? [];
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  emit(type) {
    for (const fn of [...(this._listeners.get(type) ?? [])]) fn();
  }
  play() {
    this.calls.play += 1;
    if (this._failOnPlay) return Promise.reject(new Error("decode"));
    if (this._autoplayBlocked) {
      const err = new Error("blocked");
      err.name = "NotAllowedError";
      return Promise.reject(err);
    }
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.calls.pause += 1;
    this.paused = true;
  }
  load() {
    this.calls.load += 1;
  }
  removeAttribute(name) {
    this.calls.removeAttribute += 1;
    if (name === "src") this.src = "";
  }
  /** Dispara o fim da fala (como se o áudio tivesse terminado). */
  end() {
    this.paused = true;
    this.emit("ended");
  }
  fail() {
    // Simula HTMLMediaElement.error { code }: 2 = MEDIA_ERR_NETWORK (404).
    this.error = { code: this.mediaErrorCode ?? 2 };
    this.emit("error");
  }
}

/** Cria um controlador apontando para um FakeAudio compartilhado. */
function musicWith(audio, opts = {}) {
  return createMusicController({ createAudio: () => audio, ...opts });
}

/* ----------------------- música de fundo ------------------------------ */

test("música: sem src configurado → start() false, protocolo segue", async () => {
  const audio = new FakeAudio();
  const music = createMusicController({ createAudio: () => audio, src: "" });
  assert.equal(await music.start(), false);
  assert.equal(music.active, false);
  assert.equal(audio.calls.play, 0, "nem tenta tocar sem arquivo");
});

test("música: 404 do arquivo → elemento marcado inativo (não 'restaura' volume)", async () => {
  // No navegador o 404 chega como EVENTO de mídia, por vezes DEPOIS de
  // play() resolver — é exatamente a corrida tratada por onMediaError.
  const audio = new FakeAudio();
  const music = musicWith(audio, { src: "/api/briefing/music", baseVolume: 0.55 });
  assert.equal(await music.start(), true, "play() chegou a resolver");
  assert.equal(music.active, true);

  audio.fail(); // 404 confirmado pelo elemento de mídia
  assert.equal(music.active, false, "marcado como inativo");
  music.duck();
  music.unduck();
  assert.equal(audio.volume, 0, "duck não 'restaura' volume sobre áudio morto");
});

test("música: start ok → volume inicial 0 e ramp até baseVolume", async () => {
  const audio = new FakeAudio();
  const music = musicWith(audio, { src: "/m.mp3", baseVolume: 0.55 });
  assert.equal(await music.start(), true);
  assert.equal(music.active, true);
  assert.equal(audio.loop, true, "música do briefing é em loop");
  assert.equal(audio.src, "/m.mp3");
  // O ramp é agendado: imediatamente o volume ainda está em 0.
  assert.equal(audio.volume, 0);
  assert.equal(music.volume, 0);
  music.stop();
});

test("música: play() rejeitado (autoplay) → false, sem exceção", async () => {
  const audio = new FakeAudio({ autoplayBlocked: true });
  const music = musicWith(audio, { src: "/m.mp3" });
  assert.equal(await music.start(), false);
  assert.equal(music.active, false);
});

test("música: duck/unduck só age com música ativa", async () => {
  const audio = new FakeAudio();
  const music = musicWith(audio, { src: "/m.mp3", baseVolume: 0.5, duckVolume: 0.1 });

  // Inativa: duck não pode alterar volume.
  music.duck();
  assert.equal(audio.volume, 1, "duck inativo não mexe no volume");

  await music.start();
  music.duck();
  assert.ok(music.volume <= 0.5, "duck reduz (ou mantém) o volume");
  music.unduck();
  music.stop();
});

test("música: fadeOutAndStop encerra o elemento (fim do briefing)", async () => {
  const audio = new FakeAudio();
  const music = musicWith(audio, { src: "/m.mp3" });
  await music.start();
  await music.fadeOutAndStop(10); // curto para o teste
  assert.equal(music.active, false);
  assert.equal(audio.paused, true);
  assert.equal(audio.src, "", "elemento é limpo após o fade");
  assert.equal(audio.volume, 0);
});

test("música: fadeOutAndStop sem estar ativa não lança", async () => {
  const audio = new FakeAudio();
  const music = musicWith(audio, { src: "/m.mp3" });
  await music.fadeOutAndStop(5);
  assert.equal(music.active, false);
});

test("música: stop() é imediato e zera o volume", async () => {
  const audio = new FakeAudio();
  const music = musicWith(audio, { src: "/m.mp3" });
  await music.start();
  music.stop();
  assert.equal(music.active, false);
  assert.equal(audio.paused, true);
  assert.equal(audio.volume, 0);
});

/* ----------------------------- locutor -------------------------------- */

test("fala: texto vazio é pulado sem rede", async () => {
  let called = 0;
  const speaker = createSpeaker({
    fetchAudio: async () => {
      called += 1;
      return "blob:x";
    },
    createAudio: () => new FakeAudio(),
  });
  const res = await speaker.speak("   ");
  assert.deepEqual(res, { ok: true, skipped: true });
  assert.equal(called, 0, "não chama o TTS sem texto");
});

test("fala: sinal já abortado → ok:false 'aborted' sem rede", async () => {
  let called = 0;
  const speaker = createSpeaker({
    fetchAudio: async () => {
      called += 1;
      return "blob:x";
    },
    createAudio: () => new FakeAudio(),
  });
  const ctrl = new AbortController();
  ctrl.abort();
  const res = await speaker.speak("Olá, senhor", { signal: ctrl.signal });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "aborted");
  assert.equal(called, 0);
});

test("fala: caminho feliz resolve ok:true quando o áudio termina", async () => {
  const audio = new FakeAudio();
  const speaker = createSpeaker({
    fetchAudio: async () => "blob:sucesso",
    createAudio: () => audio,
  });
  const promise = speaker.speak("Olá, senhor.");
  // O fetch é assíncrono: espera o áudio nascer e ser tocado.
  await new Promise((r) => setImmediate(r));
  assert.equal(audio.src, "blob:sucesso");
  assert.equal(audio.paused, false, "começou a tocar");
  audio.end();
  const res = await promise;
  assert.equal(res.ok, true);
  assert.equal(audio.src, "", "object URL revogada após o uso");
});

test("fala: TTS indisponível → ok:false com motivo estável", async () => {
  const speaker = createSpeaker({
    fetchAudio: async () => {
      const err = new Error("sem chave");
      err.code = "tts_unavailable";
      throw err;
    },
    createAudio: () => new FakeAudio(),
  });
  const res = await speaker.speak("Olá, senhor.");
  assert.equal(res.ok, false);
  assert.equal(res.reason, "tts_unavailable");
});

test("fala: TTS devolve URL vazia → ok:false 'tts'", async () => {
  const speaker = createSpeaker({
    fetchAudio: async () => "",
    createAudio: () => new FakeAudio(),
  });
  const res = await speaker.speak("Olá, senhor.");
  assert.equal(res.ok, false);
  assert.equal(res.reason, "tts");
});

test("fala: play() bloqueado pelo navegador → ok:false 'blocked'", async () => {
  const audio = new FakeAudio({ autoplayBlocked: true });
  const speaker = createSpeaker({
    fetchAudio: async () => "blob:x",
    createAudio: () => audio,
  });
  const res = await speaker.speak("Olá, senhor.");
  assert.equal(res.ok, false);
  assert.equal(res.reason, "blocked");
});

test("fala: erro de reprodução → ok:false 'playback'", async () => {
  const audio = new FakeAudio({ failOnPlay: true });
  const speaker = createSpeaker({
    fetchAudio: async () => "blob:x",
    createAudio: () => audio,
  });
  const res = await speaker.speak("Olá, senhor.");
  assert.equal(res.ok, false);
  assert.equal(res.reason, "playback");
});

test("fala: falha do elemento durante a reprodução → ok:false 'playback'", async () => {
  const audio = new FakeAudio();
  const speaker = createSpeaker({
    fetchAudio: async () => "blob:x",
    createAudio: () => audio,
  });
  const promise = speaker.speak("Olá, senhor.");
  await new Promise((r) => setImmediate(r));
  audio.fail();
  const res = await promise;
  assert.equal(res.ok, false);
  assert.equal(res.reason, "playback");
});

test("cancel() RESOLVE a promise pendente (não deixa o orquestrador preso)", async () => {
  const audio = new FakeAudio();
  const speaker = createSpeaker({
    fetchAudio: async () => "blob:x",
    createAudio: () => audio,
  });
  const promise = speaker.speak("Uma fala longa.");
  await new Promise((r) => setImmediate(r));
  assert.equal(audio.paused, false, "falando antes do cancel");

  speaker.cancel();
  const res = await promise; // precisa resolver — era aqui que travava
  assert.equal(res.ok, false);
  assert.equal(res.reason, "aborted");
  assert.equal(audio.paused, true);
  assert.equal(audio.src, "", "URL revogada no cancelamento");
});

test("cancel() sem fala em andamento é inofensivo", () => {
  const speaker = createSpeaker({
    fetchAudio: async () => "blob:x",
    createAudio: () => new FakeAudio(),
  });
  assert.doesNotThrow(() => speaker.cancel());
});

test("fala: duas falas são SEQUENCIAIS (a 2ª só resolve depois da 1ª)", async () => {
  const audios = [];
  const speaker = createSpeaker({
    fetchAudio: async () => `blob:${Math.random()}`,
    createAudio: () => {
      const a = new FakeAudio();
      audios.push(a);
      return a;
    },
  });

  const order = [];
  const first = speaker.speak("primeira").then((r) => {
    order.push("fim-1");
    return r;
  });
  await new Promise((r) => setImmediate(r));
  const second = speaker.speak("segunda").then((r) => {
    order.push("fim-2");
    return r;
  });
  await new Promise((r) => setImmediate(r));

  // A 2ª fala ainda não terminou: a 1ª está em andamento.
  assert.equal(order.length, 0);
  audios[0].end();
  const r1 = await first;
  assert.equal(r1.ok, true);
  assert.deepEqual(order, ["fim-1"]);
  audios[1].end();
  const r2 = await second;
  assert.equal(r2.ok, true);
  assert.deepEqual(order, ["fim-1", "fim-2"]);
});

/* ================= REGRESSÃO — hotfix Fase 8 · música ================== */
/*                                                                        */
/* Causa raiz: BRIEFING_MUSIC_FILE apontava para arquivo INEXISTENTE       */
/* (C:/Users/fonse/Music/back-in-black.mp3 não existia) e o protocolo      */
/* degrada em silêncio — o usuário via "não toca" sem diagnóstico.         */
/*                                                                        */
/* Estes testes fixam: (a) o contrato booleano de start() continua o       */
/* mesmo; (b) o novo onDiagnostic relata a falha sem derrubar nada.        */

test("REGRESSÃO: onDiagnostic relata falha do play() sem alterar o retorno", async () => {
  const eventos = [];
  const audio = new FakeAudio({ autoplayBlocked: true });
  const music = createMusicController({
    src: "/api/briefing/music",
    createAudio: () => audio,
    onDiagnostic: (info) => eventos.push(info),
  });

  assert.equal(await music.start(), false, "contrato booleano preservado");
  assert.equal(music.active, false);

  assert.equal(eventos.length, 1, "exatamente um diagnóstico");
  assert.equal(eventos[0].fase, "start");
  assert.equal(eventos[0].resultado, "falhou");
  assert.match(eventos[0].detalhe, /autoplay bloqueado/, "explica a política de autoplay");
});

test("REGRESSÃO: 404 do arquivo gera diagnóstico de mídia com código legível", async () => {
  const eventos = [];
  const audio = new FakeAudio();
  const music = createMusicController({
    src: "/api/briefing/music",
    createAudio: () => audio,
    onDiagnostic: (info) => eventos.push(info),
  });
  await music.start();
  audio.mediaErrorCode = 2; // MEDIA_ERR_NETWORK (404)
  audio.fail();

  const media = eventos.find((e) => e.fase === "media-error");
  assert.ok(media, "o 404 precisa aparecer no diagnóstico");
  assert.equal(media.codigoMedia, 2);
  assert.match(media.detalhe, /rede/);
  assert.equal(music.active, false, "não resta volume sobre áudio morto");
});

test("REGRESSÃO: onDiagnostic quebrado nunca derruba o protocolo", async () => {
  const audio = new FakeAudio();
  const music = createMusicController({
    src: "/m.mp3",
    createAudio: () => audio,
    onDiagnostic: () => {
      throw new Error("ouvinte defeituoso");
    },
  });
  assert.equal(await music.start(), true, "start() segue funcionando");
  music.stop();
});

test("REGRESSÃO: sem onDiagnostic continua tudo igual (padrão silencioso)", async () => {
  const audio = new FakeAudio();
  const music = createMusicController({ src: "/m.mp3", createAudio: () => audio });
  assert.equal(await music.start(), true);
  audio.fail(); // nenhum callback configurado
  assert.equal(music.active, false, "comportamento idêntico ao anterior");
});

/* --------------------- duração de leitura de emergência ---------------- */
test("fallbackDurationMs: escala com o texto, com piso e teto", () => {
  assert.equal(fallbackDurationMs(""), 2600, "piso para texto vazio");
  assert.equal(fallbackDurationMs("a".repeat(100000)), 12000, "teto");
  const mid = fallbackDurationMs("a".repeat(100)); // 100 * 65 = 6500
  assert.equal(mid, 6500);
  assert.ok(fallbackDurationMs("ok") >= 2600, "nunca abaixo do piso");
});
