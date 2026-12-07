import { useCallback, useEffect, useRef, useState } from "react";
import { createMusicController, createSpeaker, fallbackDurationMs } from "../services/briefing/audio.js";
import {
  GREETING_TEXT,
  CLOSING_TEXT,
  buildAgendaScript,
  buildWeatherScript,
  selectBriefingNews,
  newsItemsFrom,
} from "../services/briefing/briefingModel.js";
import { translateNewsItem, newsSpeechScript } from "../services/briefing/newsTranslation.js";
import { todayIso } from "../components/Agenda/agendaModel.js";

/**
 * Fase 8 — orquestrador do protocolo de inicialização.
 *
 * Máquina de fases do App: "boot" (1ª tela) → "briefing" (sequência
 * cinematográfica) → "fading" (transição) → "ready" (interface completa).
 *
 * Garantias:
 * - Estágios estritamente SEQUENCIAIS: cada etapa só começa quando a fala
 *   anterior terminou (nenhuma sobreposição de duas falas).
 * - Cancelamento seguro: `runId` invalida todo o código em voo; timers,
 *   requisições TTS e áudio são encerrados em `skipNow()`/desmontagem.
 * - Anti-clique-duplo síncrono (`startedRef`), independente do React.
 * - Degradação total: falha de TTS, música, clima, agenda ou notícias nunca
 *   impede a abertura da interface.
 * - Consultas NÃO são repetidas: os hooks useWeather/useAgenda/useNews já
 *    rodam desde a montagem do App; aqui só esperamos e lemos.
 */

/** URL da música local (rota criada nesta fase; sem música → 404 tratado). */
export const BRIEFING_MUSIC_URL = "/api/briefing/music";

/** Diagnóstico ativável por `localStorage["nexia:bootDebug"]="1"` ou `?bootDebug=1`. */
function bootDebugEnabled() {
  try {
    return (
      (typeof localStorage !== "undefined" && localStorage.getItem("nexia:bootDebug") === "1") ||
      (typeof location !== "undefined" && /[?&]bootDebug=1/.test(location.search))
    );
  } catch {
    return false;
  }
}

/** Loga metadados de diagnóstico quando ativado; nunca lança. */
function bootLog(scope, payload) {
  if (!bootDebugEnabled()) return;
  try {
    console.info(`[briefing][${scope}]`, payload);
  } catch {
    /* diagnóstico nunca quebra o protocolo */
  }
}

/**
 * Diagnóstico da ETAPA 4 (hotfix Fase 8) — loga no console do navegador
 * APENAS metadados de depuração: quantidades, campos de data encontrados e a
 * notícia escolhida. Nenhum texto de notícia completo, nenhuma chave, nenhum
 * caminho, nenhum dado da agenda.
 *
 * Silencioso por padrão: ative com `localStorage["nexia:bootDebug"] === "1"`
 * (ou `?bootDebug=1` na URL) para não poluir o console em uso normal.
 */
function logNewsDiagnostics(state, items, picked) {
  try {
    const list = Array.isArray(items) ? items : [];
    const dateFields = new Set();
    for (const item of list.slice(0, 50)) {
      if (item && typeof item === "object") {
        for (const key of Object.keys(item)) {
          if (/date|time|pub|published|updated/i.test(key)) dateFields.add(key);
        }
      }
    }
    const withTitle = list.filter((i) => typeof i?.title === "string" && i.title.trim() !== "").length;
    const withDate = list.filter((i) => Number.isFinite(Date.parse(i?.publishedAt))).length;

    bootLog("noticias", {
      fase: state.phase ?? "desconhecida",
      erro: state.error ?? null,
      recebidas: list.length,
      camposDeData: [...dateFields],
      comTituloUtil: withTitle,
      comDataValida: withDate,
      selecionada: picked.item?.title ? `${picked.item.title.slice(0, 70)}…` : null,
      publicadaEm: picked.item?.publishedAt ?? null,
      ehDeHoje: picked.isToday,
      motivoDescarte: picked.item
        ? picked.isToday
          ? "nenhuma (selecionada: publicada hoje)"
          : "nenhuma publicada hoje; usada a mais recente com data declarada"
        : state.error
          ? "consulta de notícias falhou"
          : list.length === 0
            ? "lista vazia"
            : "nenhuma notícia com título e data publicada utilizáveis",
    });
  } catch {
    /* diagnostico nunca pode quebrar o protocolo */
  }
}

/** Teto de espera pelos dados que ainda estão em voo (ms). */
const DATA_WAIT_MS = 6000;
const DATA_POLL_MS = 200;
/** Pausa entre uma fala e a próxima etapa (ms). */
const STAGE_PAUSE_MS = 550;
/** Duração do fade final para a interface principal (ms). */
const EXIT_FADE_MS = 450;
/** Tempo para a legenda assentar antes de começar a falar (ms). */
const CAPTION_LEAD_MS = 300;

export function useBootSequence({ weather, news, agenda }) {
  const [phase, setPhase] = useState("boot"); // boot | briefing | fading | ready
  const [stage, setStage] = useState("standby");
  const [caption, setCaption] = useState("");
  const [coreState, setCoreState] = useState("STANDBY");
  const [musicOn, setMusicOn] = useState(false);
  // Indicador discreto de voz do briefing: último mecanismo que respondeu
  // ("edge" | "elevenlabs" | "cache") ou null quando TODOS falharam
  // (o overlay mostra "voz indisponível" — o fluxo continua normalmente).
  const [voiceProvider, setVoiceProvider] = useState(null);
  const [voiceDown, setVoiceDown] = useState(false);

  // Guarda SÍNCRONA: dois cliques no mesmo turno não disparam dois briefings.
  const startedRef = useRef(false);
  // runId: qualquer etapa de um run antigo é ignorada após um novo valor.
  const runRef = useRef(0);
  const mountedRef = useRef(true);
  const timersRef = useRef(new Set());
  const sleepsRef = useRef(new Set());
  const abortRef = useRef(null);

  // Últimos dados dos hooks, lidos no momento de cada etapa (padrão do
  // projeto: useRef + useEffect, igual a useChat com as ações de voz).
  const liveRef = useRef({ weather, news, agenda });
  useEffect(() => {
    liveRef.current = { weather, news, agenda };
  });

  // Criados UMA vez por montagem (mesmo padrão do useVoice).
  const [music] = useState(() =>
    createMusicController({
      src: BRIEFING_MUSIC_URL,
      // Diagnóstico da música (hotfix Fase 8): silencioso sem bootDebug.
      onDiagnostic: (info) => bootLog("musica", info),
    })
  );
  const [speaker] = useState(() => createSpeaker());

  /* ----------------------------- utilitários ----------------------------- */

  const addTimer = useCallback((id) => {
    timersRef.current.add(id);
    return id;
  }, []);

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) clearTimeout(id);
    timersRef.current.clear();
  }, []);

  /** Sleep cancelável: ao ser cancelado, resolve para o código verificar `alive()`. */
  const sleep = useCallback((ms) => {
    return new Promise((resolve) => {
      const entry = { id: null, resolve };
      entry.id = setTimeout(() => {
        sleepsRef.current.delete(entry);
        resolve();
      }, ms);
      sleepsRef.current.add(entry);
      addTimer(entry.id);
    });
  }, [addTimer]);

  const cancelSleeps = useCallback(() => {
    for (const entry of sleepsRef.current) {
      clearTimeout(entry.id);
      entry.resolve();
    }
    sleepsRef.current.clear();
  }, []);

  /** Interrompe TUDO o que estiver em voo (skip ou desmontagem). */
  const halt = useCallback(() => {
    runRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    cancelSleeps();
    clearTimers();
    speaker.cancel();
  }, [cancelSleeps, clearTimers, speaker]);

  /* ------------------------------ saída --------------------------------- */

  const finish = useCallback(() => {
    if (!mountedRef.current) return;
    setCaption("");
    setPhase("fading");
    addTimer(
      setTimeout(() => {
        if (!mountedRef.current) return;
        setPhase("ready");
      }, EXIT_FADE_MS)
    );
  }, [addTimer]);

  /* --------------------------- sequência -------------------------------- */

  const runBriefing = useCallback(
    async () => {
      const run = ++runRef.current;
      const alive = () => mountedRef.current && runRef.current === run;
      const controller = new AbortController();
      abortRef.current = controller;

      /** Espera os dados que ainda estão carregando (teto DATA_WAIT_MS). */
      const awaitData = async (isReady) => {
        const deadline = Date.now() + DATA_WAIT_MS;
        while (alive() && Date.now() < deadline) {
          if (isReady(liveRef.current)) return true;
          await sleep(DATA_POLL_MS);
        }
        return alive() && isReady(liveRef.current);
      };

      /** Troca de etapa: legenda nova só depois (evita texto da etapa anterior). */
      const goStage = (next) => {
        if (!alive()) return;
        setStage(next);
        setCaption("");
        setCoreState("BRIEFING");
      };

      /**
       * Mostra a legenda, fala e avança. Degrada para leitura cronometrada.
       *
       * @param {string} text
       * @param {object] [opts]
       * @param {boolean} [opts.cache] frase FIXA (saudação/encerramento) →
       *   o backend pode servir do cache de falas essenciais. Conteúdo
       *   dinâmico (clima/agenda/notícias) NUNCA usa cache.
       */
      const say = async (text, { cache = false } = {}) => {
        if (!alive() || !text) return;
        setCoreState("SPEAKING");
        setCaption(text);
        await sleep(CAPTION_LEAD_MS);
        if (!alive()) return;

        music.duck();
        const result = await speaker.speak(text, { signal: controller.signal, cache });
        music.unduck();
        if (!alive()) return;

        // Indicador discreto do mecanismo ativo (edge|elevenlabs|cache).
        // Falha em TODOS os provedores → sinaliza visualmente (badge no
        // overlay) e a legenda cumpre o papel da fala: o briefing NUNCA trava.
        if (result.ok && result.provider) {
          setVoiceProvider(result.provider);
          setVoiceDown(false);
        } else if (!result.ok && result.reason !== "aborted") {
          setVoiceProvider(null);
          setVoiceDown(true);
        }

        // TTS indisponível/bloqueado → a legenda cumpre o papel da fala.
        if (!result.ok && result.reason !== "aborted") {
          await sleep(fallbackDurationMs(text));
        }
        if (!alive()) return;

        setCoreState("BRIEFING");
        await sleep(STAGE_PAUSE_MS);
      };

      // ------------------------- ETAPA 1 · saudação ----------------------
      goStage("greeting");
      await say(GREETING_TEXT, { cache: true });
      if (!alive()) return;

      // ------------------------- ETAPA 2 · clima -------------------------
      goStage("weather");
      await awaitData((d) => Boolean(d.weather?.data) || d.weather?.phase === "error");
      if (!alive()) return;
      await say(buildWeatherScript(liveRef.current.weather?.data ?? null));
      if (!alive()) return;

      // ------------------------- ETAPA 3 · agenda ------------------------
      // CORREÇÃO 3 (notícia em inglês): a notícia é localizada e TRADUZIDA
      // ENQUANTO a etapa 3 fala — a tradução fica pronta antes da etapa 4,
      // sem silêncio extra, e o texto em inglês nunca chega ao TTS. Se a
      // tradução falhar, `newsSpeechScript` fala uma frase curta em pt-BR
      // (o briefing segue normalmente; nada aqui rejeita a promessa).
      const newsWork = (async () => {
        await awaitData((d) => d.news?.phase === "ready" || d.news?.phase === "error");
        if (!alive()) return null;
        const st = liveRef.current.news ?? {};
        // useNews devolve { data, phase, error }: os itens ficam em
        // `data.items`. `newsItemsFrom` cobre as duas formas (hotfix Fase 8).
        const items = newsItemsFrom(st);
        const picked = st.error
          ? { item: null, isToday: false }
          : selectBriefingNews(items, todayIso());
        logNewsDiagnostics(st, items, picked);
        let translation = null;
        if (!st.error && picked.item) {
          translation = await translateNewsItem(picked.item, { signal: controller.signal });
        }
        if (!alive()) return null;
        return { picked, translation, error: st.error ?? null };
      })();

      goStage("agenda");
      await awaitData(
        (d) => d.agenda?.phase === "ready" || d.agenda?.phase === "error"
      );
      if (!alive()) return;
      const agendaData = liveRef.current.agenda ?? {};
      await say(
        buildAgendaScript({
          events: agendaData.events,
          upcoming: agendaData.upcoming,
          status: agendaData.status,
          today: todayIso(),
        })
      );
      if (!alive()) return;

      // ------------------------- ETAPA 4 · notícia -----------------------
      goStage("news");
      // A espera/tradução já rodaram em paralelo com a etapa 3 (newsWork).
      const work = await newsWork;
      if (!alive() || !work) return;
      await say(
        newsSpeechScript({
          picked: work.picked,
          error: work.error,
          translation: work.translation,
        })
      );
      if (!alive()) return;

      // ------------------------- ETAPA 5 · encerramento ------------------
      goStage("closing");
      await say(CLOSING_TEXT, { cache: true });
      if (!alive()) return;

      setCaption("");
      setCoreState("BRIEFING");
      await music.fadeOutAndStop(900);
      if (!alive()) return;
      finish();
    },
    [finish, music, sleep, speaker]
  );

  /* ------------------------------ ações --------------------------------- */

  /** Chamado pelo botão INICIAR NexIA (dentro do gesto do usuário). */
  const start = useCallback(
    (skip) => {
      if (startedRef.current || !mountedRef.current) return;
      startedRef.current = true;

      if (skip) {
        // Pular animação: sem música, sem falas, direto para a interface.
        halt();
        setPhase("ready");
        return;
      }

      // A música precisa começar DENTRO do clique (política de autoplay).
      Promise.resolve(music.start())
        .then((ok) => {
          if (mountedRef.current) setMusicOn(ok);
        })
        .catch(() => {
          if (mountedRef.current) setMusicOn(false);
        });

      setPhase("briefing");
      setCoreState("BRIEFING");
      void runBriefing();
    },
    [halt, music, runBriefing]
  );

  /** Interrompe o briefing a qualquer momento e abre a interface. */
  const skipNow = useCallback(() => {
    if (!mountedRef.current) return;
    startedRef.current = true;
    halt();
    setMusicOn(false);
    void music.fadeOutAndStop(350);
    finish();
  }, [finish, halt, music]);

  /* --------------------------- desmontagem ------------------------------ */

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      halt();
      music.stop();
    };
  }, [halt, music]);

  return { phase, stage, caption, coreState, musicOn, voiceProvider, voiceDown, start, skipNow };
}
