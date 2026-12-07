import { useCallback, useEffect, useRef, useState } from "react";
import { getAgendaStatus, listAgendaEvents } from "../services/api.js";
import { onAgendaChanged } from "../services/agendaEvents.js";
import { todayIso } from "../components/Agenda/agendaModel.js";

/**
 * Fonte única de dados da agenda no frontend (Fase 6) — espelho do clima
 * (useWeather) e das notícias (useNews): uma única consulta/intervalo para
 * painel + sidebar, sem prop drilling.
 *
 * Carrega em paralelo:
 * - GET /api/agenda/status  → estatísticas/categorias (fonte de verdade);
 * - GET /api/agenda/events  → eventos do mês visível + próximos compromissos.
 *
 * Auto-atualização: re-consulta quando o chat confirma/cancela uma operação
 * (evento `nexia:agenda-changed`) — marcadores e contagens mudam na hora.
 */
export function useAgenda() {
  const [phase, setPhase] = useState("loading"); // loading | ready | error
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState(null);
  const [events, setEvents] = useState([]);
  const [upcoming, setUpcoming] = useState([]);
  // Mês visível no calendário (0-based), controlado pelo widget.
  const [cursor, setCursor] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const requestId = useRef(0);
  const mounted = useRef(true);

  const load = useCallback(async ({ silent = false } = {}) => {
    const id = ++requestId.current;
    if (silent) setRefreshing(true);

    const today = todayIso();
    const pad = (n) => String(n).padStart(2, "0");
    const { year, month } = cursor;
    const from = `${year}-${pad(month + 1)}-01`;
    // Último dia real do mês: new Date(year, month + 1, 0) → dia 0 do mês
    // seguinte equivale ao último dia do mês atual (resolve anos bissextos).
    const lastDay = new Date(year, month + 1, 0).getDate();
    const to = `${year}-${pad(month + 1)}-${pad(lastDay)}`;

    try {
      const [statusRes, eventsRes, upcomingRes] = await Promise.all([
        getAgendaStatus(),
        listAgendaEvents({ from, to }),
        listAgendaEvents({ period: "upcoming", limit: 5, from: today }),
      ]);
      if (id !== requestId.current || !mounted.current) return;
      setStatus(statusRes ?? null);
      setEvents(eventsRes?.events ?? []);
      setUpcoming(upcomingRes?.events ?? []);
      setError(null);
      setPhase("ready");
    } catch (err) {
      if (id !== requestId.current || !mounted.current) return;
      // Mantém os dados antigos (como o clima): só sinaliza a falha.
      setError(err ?? null);
      setPhase((prev) => (prev === "ready" ? "ready" : "error"));
    } finally {
      if (id === requestId.current && mounted.current) setRefreshing(false);
    }
  }, [cursor]);

  // Carga inicial + recarga ao mudar o mês visível.
  useEffect(() => {
    mounted.current = true;
    load();
    return () => {
      mounted.current = false;
    };
    // `load` muda com cursor: recarrega ao navegar o calendário.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursor]);

  // Auto-atualização após confirmar/cancelar operações no chat.
  useEffect(() => onAgendaChanged(() => load({ silent: true })), [load]);

  const refresh = useCallback(() => load({ silent: true }), [load]);

  const goMonth = useCallback((delta) => {
    setCursor((prev) => {
      const next = new Date(prev.year, prev.month + delta, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });
  }, []);

  const goToday = useCallback(() => {
    const now = new Date();
    setCursor({ year: now.getFullYear(), month: now.getMonth() });
  }, []);

  return {
    phase,
    refreshing,
    error,
    status,
    events,
    upcoming,
    cursor,
    refresh,
    goMonth,
    goToday,
  };
}
