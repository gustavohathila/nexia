import { useCallback, useEffect, useRef, useState } from "react";
import { getHealth } from "../services/api.js";

const POLL_MS = 15000;

// Forma de fallback quando o backend está inacessível (pronta para o
// schema da Fase 3: provider/ready/openrouter + ollama de diagnóstico).
function offlineHealth(message) {
  return {
    provider: "openrouter",
    ready: false,
    openrouter: { enabled: true, configured: false, model: null },
    ollama: { reachable: false, checked: false, url: null, error: message },
    models: [],
    defaultModel: null,
  };
}

export function useHealth() {
  const [health, setHealth] = useState(null);
  const [checking, setChecking] = useState(true);
  const timerRef = useRef(null);

  const check = useCallback(async () => {
    try {
      const data = await getHealth();
      setHealth(data);
    } catch (error) {
      setHealth(offlineHealth(error.message));
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    const run = async () => {
      try {
        const data = await getHealth();
        if (mounted) setHealth(data);
      } catch (error) {
        if (mounted) {
          setHealth(offlineHealth(error.message));
        }
      } finally {
        if (mounted) setChecking(false);
      }
    };
    run();
    timerRef.current = setInterval(run, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") run();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      mounted = false;
      clearInterval(timerRef.current);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return { health, checking, recheck: check };
}
