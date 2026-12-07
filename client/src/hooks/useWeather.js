import { useCallback, useEffect, useRef, useState } from "react";
import { getWeather } from "../services/api.js";

/**
 * Dados meteorológicos do painel — Fase 4.1, Etapa C.
 *
 * - Consulta GET /api/weather na montagem (carregamento inicial).
 * - Atualização automática a cada 10 min (alinhado ao TTL do cache do
 *   backend: WEATHER_TTL_MS = 600000 — respeita cache/throttle/single-flight
 *   já existentes, sem chamadas upstream em rajada).
 * - Refresh manual via `refresh()` (mesma proteção contra requisições
 *   simultâneas; dentro do TTL o backend responde do cache).
 * - Guarda anti-concorrência (inFlight), sequência de requisição + AbortController
 *   para ignorar respostas antigas, e limpeza de intervalo/listener/abort na
 *   desmontagem (seguro sob StrictMode).
 * - Nenhuma chamada direta ao Open-Meteo: toda comunicação passa pelo backend.
 */

/** 10 minutos — igual ao TTL do cache do backend. */
export const WEATHER_REFRESH_MS = 10 * 60 * 1000;

/**
 * @returns {{
 *   data: object|null,           // payload de GET /api/weather
 *   phase: "loading"|"ready"|"error",
 *   refreshing: boolean,         // atualização em andamento
 *   error: {code: string, message: string}|null,
 *   refresh: () => Promise<void> // atualização manual
 * }}
 */
export function useWeather() {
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
      const payload = await getWeather({ signal: controller.signal });
      if (!mountedRef.current || seq !== seqRef.current) return; // resposta antiga/cancelada
      setData(payload);
      setPhase("ready");
      setError(null);
    } catch (err) {
      if (!mountedRef.current || seq !== seqRef.current) return;
      if (controller.signal.aborted) return; // cancelamento (desmontagem)
      // Falha sem dados prévios → estado de erro; com dados → mantém os dados
      // e sinaliza o erro, para o dashboard nunca quebrar.
      setError({
        code: err?.code ?? "WEATHER_ERROR",
        message: err?.message ?? "Não foi possível atualizar o clima.",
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

    const timer = setInterval(load, WEATHER_REFRESH_MS);

    // Ao voltar para a aba: só consulta se a última tentativa já tem 10 min.
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastAttemptAtRef.current >= WEATHER_REFRESH_MS) load();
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
