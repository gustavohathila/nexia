import { useCallback, useEffect, useState } from "react";
import { getArticle } from "../services/api.js";

/**
 * Conteúdo da matéria para a página de leitura interna — expansão da Fase 4.2.
 *
 * - Consulta GET /api/news/article?url=… na montagem (uma por matéria).
 * - `reload()` repete a chamada (botão "Tentar novamente").
 * - Cancelamento via AbortController + flag de montagem (seguro sob StrictMode).
 * - Nenhuma chamada direta à publicação: toda comunicação passa pelo backend.
 * - Sem `setState` síncrono dentro do efeito: o carregamento inicial parte do
 *   estado inicial do useState e as transições ocorrem nas respostas/retry.
 *
 * @returns {{
 *   data: object|null,            // payload de GET /api/news/article
 *   phase: "loading"|"ready"|"error",
 *   error: {code: string, message: string}|null,
 *   reload: () => void            // nova tentativa (vinda do estado de erro)
 * }}
 */
export function useArticle(url) {
  const [data, setData] = useState(null);
  const [phase, setPhase] = useState(() => (url ? "loading" : "error"));
  const [error, setError] = useState(() =>
    url ? null : { code: "ARTICLE_BAD_URL", message: "Esta notícia não possui um endereço válido." }
  );
  const [attempt, setAttempt] = useState(0);

  const reload = useCallback(() => {
    if (!url) return;
    setData(null);
    setError(null);
    setPhase("loading");
    setAttempt((value) => value + 1);
  }, [url]);

  useEffect(() => {
    if (!url) return undefined;
    const controller = new AbortController();
    let active = true;

    getArticle({ url, signal: controller.signal })
      .then((payload) => {
        if (!active) return;
        setData(payload);
        setPhase("ready");
        setError(null);
      })
      .catch((err) => {
        if (!active || controller.signal.aborted) return; // cancelamento/desmontagem
        setData(null);
        setError({
          code: err?.code ?? "ARTICLE_ERROR",
          message: err?.message ?? "Não foi possível carregar a matéria.",
        });
        setPhase("error");
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [url, attempt]);

  return { data, phase, error, reload };
}
