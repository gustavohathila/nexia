import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MAX_CONTEXT_MESSAGES, MAX_INPUT_LENGTH, streamChat } from "../services/api.js";

let idCounter = 0;
const nextId = () => `m${Date.now().toString(36)}${(idCounter++).toString(36)}`;

function createConversation() {
  return { id: nextId(), title: "Nova conversa", createdAt: Date.now(), messages: [] };
}

function titleFrom(text) {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 36 ? `${clean.slice(0, 36)}…` : clean;
}

export function useChat({ model, voice }) {
  const [conversations, setConversations] = useState(() => [createConversation()]);
  const [activeId, setActiveId] = useState(() => null);
  const [status, setStatus] = useState("idle"); // idle | connecting | streaming | error
  const abortRef = useRef(null);

  // Voz (Fase 7): referência estável — as ações mudam de identidade quando o
  // estado muda, mas o stream em andamento sempre usa a instância corrente.
  // Sincronizada logo após o render, sempre antes de qualquer interação.
  const voiceRef = useRef(voice);
  useEffect(() => {
    voiceRef.current = voice;
  }, [voice]);

  const activeConversation = useMemo(() => {
    const list = conversations;
    return list.find((c) => c.id === activeId) ?? list[0];
  }, [conversations, activeId]);

  const isActiveStreaming = status === "streaming" || status === "connecting";

  const patchMessage = useCallback((convId, messageId, patch) => {
    setConversations((prev) =>
      prev.map((conv) =>
        conv.id !== convId
          ? conv
          : {
              ...conv,
              messages: conv.messages.map((msg) =>
                msg.id === messageId ? { ...msg, ...patch } : msg
              ),
            }
      )
    );
  }, []);

  const send = useCallback(
    async (text) => {
      const content = text.trim();
      if (!content || content.length > MAX_INPUT_LENGTH || isActiveStreaming) return;

      const convId = activeConversation.id;
      const userMsg = { id: nextId(), role: "user", content, status: "complete" };
      const assistantId = nextId();
      const assistantMsg = {
        id: assistantId,
        role: "assistant",
        content: "",
        status: "streaming",
        metrics: null,
        model: model ?? null,
      };

      setConversations((prev) =>
        prev.map((c) =>
          c.id !== convId
            ? c
            : {
                ...c,
                title: c.messages.length === 0 ? titleFrom(content) : c.title,
                messages: [...c.messages, userMsg, assistantMsg],
              }
        )
      );

      const history = [...activeConversation.messages, userMsg]
        .filter((m) => m.status === "complete" && m.content)
        .slice(-MAX_CONTEXT_MESSAGES)
        .map((m) => ({ role: m.role, content: m.content }));

      const controller = new AbortController();
      abortRef.current = controller;
      setStatus("connecting");
      // Voz (Fase 7): nova resposta → invalida áudio anterior e prepara o
      // segmentador desta resposta (no-op com a voz desativada).
      voiceRef.current?.start(assistantId);

      try {
        await streamChat({
          model,
          messages: history,
          signal: controller.signal,
          onEvent: (event) => {
            if (event.type === "start") {
              setStatus("streaming");
              patchMessage(convId, assistantId, { model: event.model ?? model });
            } else if (event.type === "delta") {
              setStatus("streaming");
              setConversations((prev) =>
                prev.map((conv) =>
                  conv.id !== convId
                    ? conv
                    : {
                        ...conv,
                        messages: conv.messages.map((msg) =>
                          msg.id === assistantId
                            ? { ...msg, content: msg.content + event.content }
                            : msg
                        ),
                      }
                )
              );
              // Voz: o texto NÃO é bloqueado aqui — a fila de áudio consome
              // os deltas em paralelo e narra só trechos completos.
              voiceRef.current?.push(assistantId, event.content);
            } else if (event.type === "agenda_op") {
              // Fase 6: operação pendente criada pelo backend — o card de
              // confirmação vive na mensagem e confirma apenas pelo id.
              patchMessage(convId, assistantId, { agendaOperation: event.operation ?? null });
            } else if (event.type === "done") {
              // Fase 7: flush do último trecho válido antes de encerrar.
              voiceRef.current?.finish(assistantId);
              patchMessage(convId, assistantId, {
                status: "complete",
                metrics: event.metrics ?? null,
              });
            } else if (event.type === "cancelled") {
              voiceRef.current?.cancel(assistantId);
              patchMessage(convId, assistantId, { status: "cancelled" });
            }
          },
        });
        setStatus("idle");
      } catch (error) {
        if (error.name === "AbortError") {
          // Interrupção manual: limpa só o áudio desta resposta — o texto já
          // recebido permanece e nada é narrado depois.
          voiceRef.current?.cancel(assistantId);
          patchMessage(convId, assistantId, { status: "cancelled" });
          setStatus("idle");
        } else {
          // Falha do Gemini: o trecho parcial já recebido é válido e pode
          // terminar de ser narrado; a mensagem de ERRO nunca vai para a voz.
          voiceRef.current?.finish(assistantId);
          patchMessage(convId, assistantId, {
            status: "error",
            error: error.message ?? "Falha ao gerar resposta.",
          });
          setStatus("error");
        }
      } finally {
        abortRef.current = null;
      }
    },
    [activeConversation, isActiveStreaming, model, patchMessage]
  );

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  /**
   * Fase 6: aplica o desfecho de uma operação da agenda (confirm/cancel) na
   * mensagem que a criou. Procura em todas as conversas — a mensagem fica
   * na conversa ativa, mas o usuário pode trocar antes de confirmar.
   */
  const updateAgendaOperation = useCallback((messageId, operation) => {
    if (!operation) return;
    setConversations((prev) =>
      prev.map((conv) =>
        conv.messages.some((m) => m.id === messageId)
          ? {
              ...conv,
              messages: conv.messages.map((msg) =>
                msg.id === messageId && msg.agendaOperation
                  ? { ...msg, agendaOperation: operation }
                  : msg
              ),
            }
          : conv
      )
    );
  }, []);

  const newConversation = useCallback(() => {
    if (isActiveStreaming) abortRef.current?.abort();
    voiceRef.current?.cancelAll();
    const active = conversations.find((c) => c.id === activeId);
    if (active && active.messages.length === 0) return;
    const fresh = createConversation();
    setConversations((prev) => [...prev, fresh]);
    setActiveId(fresh.id);
    setStatus("idle");
  }, [conversations, activeId, isActiveStreaming]);

  const selectConversation = useCallback(
    (id) => {
      if (isActiveStreaming) abortRef.current?.abort();
      voiceRef.current?.cancelAll();
      setActiveId(id);
      setStatus("idle");
    },
    [isActiveStreaming]
  );

  const deleteConversation = useCallback(
    (id) => {
      if (id === activeConversation?.id && isActiveStreaming) abortRef.current?.abort();
      voiceRef.current?.cancelAll();
      const remaining = conversations.filter((c) => c.id !== id);
      const list = remaining.length > 0 ? remaining : [createConversation()];
      setConversations(list);
      if (id === activeId) setActiveId(list[0].id);
      setStatus("idle");
    },
    [conversations, activeConversation?.id, activeId, isActiveStreaming]
  );

  return {
    conversations,
    activeConversation,
    activeId: activeConversation?.id,
    status,
    isActiveStreaming,
    send,
    stop,
    updateAgendaOperation,
    newConversation,
    selectConversation,
    deleteConversation,
  };
}
