import { config } from "../config.js";

/**
 * Valida o payload de /api/chat.
 * Retorna { ok: true, value } ou { ok: false, code, message }.
 */
export function validateChatPayload(body) {
  const { limits } = config;

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return bad("INVALID_BODY", "Corpo da requisição inválido.");
  }

  const { messages, model } = body;

  if (!Array.isArray(messages) || messages.length === 0) {
    return bad("INVALID_MESSAGES", "Envie ao menos uma mensagem.");
  }
  if (messages.length > limits.maxMessages) {
    return bad(
      "INVALID_MESSAGES",
      `Histórico muito longo: máximo de ${limits.maxMessages} mensagens por requisição.`
    );
  }

  const cleanMessages = [];
  for (const message of messages) {
    if (!message || typeof message !== "object") {
      return bad("INVALID_MESSAGES", "Formato de mensagem inválido.");
    }
    if (message.role !== "user" && message.role !== "assistant") {
      return bad("INVALID_MESSAGES", `Papel de mensagem não permitido: ${String(message.role)}.`);
    }
    if (typeof message.content !== "string" || message.content.trim().length === 0) {
      return bad("INVALID_MESSAGES", "Mensagens não podem ser vazias.");
    }
    if (message.content.length > limits.maxContentLength) {
      return bad(
        "INVALID_MESSAGE_SIZE",
        `Mensagem muito longa: máximo de ${limits.maxContentLength} caracteres.`
      );
    }
    cleanMessages.push({ role: message.role, content: message.content.trim() });
  }

  if (model !== undefined && model !== null) {
    if (typeof model !== "string" || model.length === 0 || model.length > 100) {
      return bad("INVALID_MODEL", "Modelo inválido.");
    }
  }

  return { ok: true, value: { messages: cleanMessages, model: model ?? null } };
}

function bad(code, message) {
  return { ok: false, code, message };
}
