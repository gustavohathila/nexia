import { useCallback, useEffect, useRef, useState } from "react";
import { getNews } from "../services/api.js";

/**
 * Notícias do Information Center — Fase 4.2, Etapa C.
 *
 * Espelho de `useWeather` (Fase 4.1): a lógica de atualização é idêntica,
 * apenas com o endpoint e o intervalo próprios.
 *
 * - Consulta GET /api/news na montagem (carregamento inicial).
 * - Atualização automática a cada 15 min (alinhado ao TTL do cache do
 *   backend: NEWS_TTL_MS = 900000 — respeita cache/throttle/single-flight
 *   por fonte, sem requisições upstream em rajada).
 * - Refresh manual via `refresh()` (mesma proteção contra requisições
 *   simultâneas; dentro do TTL o backend responde do cache).
 * - Guarda anti-concorrência (inFlight), sequência de requisição +
 *   AbortController para ignorar respostas antigas e limpeza completa na
 *   desmontagem (seguro sob StrictMode).
 * - Nenhuma chamada direta a feeds: toda comunicação passa pelo backend.
 */

/** 15 minutos — igual ao TTL do cache do backend (por fonte). */
export const NEWS_REFRESH_MS = 15 * 60 * 1000;

/**
 * @returns {{
 *   data: object|null,           // payload de GET /api/news
 *   phase: "loading"|"ready"|"error",
 *   refreshing: boolean,         // atualização em andamento
 *   error: {code: string, message: string}|null,
 *   refresh: () => Promise<void> // atualização manual
 * }}
 */
export function useNews() {
  const [data, setData] = useState(null);
  const [phase, setPhase] = useState("loading");
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);

  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const seqRef = useRef(0);
  const abortRef = useRef(null);
  const lastAttemptAtRef = useRef(0);

  const load = useCallback(async () => {
    if (inFlightRef.current) return; // nunca duas requisições simultâneas
    inFlightRef.current = true;
    lastAttemptAtRef.current = Date.now();
    const seq = ++seqRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    setRefreshing(true);

    try {
      const payload = await getNews({ signal: controller.signal });
      if (!mountedRef.current || seq !== seqRef.current) return; // resposta antiga/cancelada
      setData(payload);
      setPhase("ready");
      setError(null);
    } catch (err) {
      if (!mountedRef.current || seq !== seqRef.current) return;
      if (controller.signal.aborted) return; // cancelamento (desmontagem)
      // Falha sem dados prévios → estado de erro; com dados → mantém os dados
      // e sinaliza o erro, para o card nunca quebrar (sucesso parcial é 200).
      setError({
        code: err?.code ?? "NEWS_ERROR",
        message: err?.message ?? "Não foi possível atualizar as notícias.",
      });
      setPhase((current) => (current === "loading" ? "error" : current));
    } finally {
      if (seq === seqRef.current) {
        inFlightRef.current = false;
        abortRef.current = null;
        if (mountedRef.current) setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    // Carga inicial adiada em 1 tick: evita setState síncrono dentro do
    // effect (regra react/set-state-in-effect) e segue cancelável se o
    // componente for desmontado antes de disparar.
    const boot = setTimeout(load, 0);

    const timer = setInterval(load, NEWS_REFRESH_MS);

    // Ao voltar para a aba: só consulta se a última tentativa já tem 15 min.
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastAttemptAtRef.current >= NEWS_REFRESH_MS) load();
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      mountedRef.current = false;
      seqRef.current += 1; // invalida respostas em voo desta montagem
      clearTimeout(boot);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      abortRef.current?.abort();
      inFlightRef.current = false;
    };
  }, [load]);

  return { data, phase, refreshing, error, refresh: load };
}
