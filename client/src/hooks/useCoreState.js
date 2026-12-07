// Deriva o estado do núcleo a partir de dados reais (health + status de geração).
// LISTENING = campo de mensagem em foco com texto sendo digitado (não há voz).
export const CORE_STATES = {
  INITIALIZING: { label: "INITIALIZING", text: "Inicializando", color: "#31ddf5" },
  IDLE: { label: "IDLE", text: "Disponível", color: "#31ddf5" },
  LISTENING: { label: "LISTENING", text: "Ouvindo", color: "#388bff" },
  PROCESSING: { label: "PROCESSING", text: "Processando", color: "#a855f7" },
  RESPONDING: { label: "RESPONDING", text: "Respondendo", color: "#d946ef" },
  ERROR: { label: "ERROR", text: "Erro na geração", color: "#ff5c7a" },
  OFFLINE: { label: "OFFLINE", text: "Desconectado", color: "#5d6a80" },
  // Fase 8 — protocolo de inicialização (usados SOMENTE pela tela de boot e
  // pelo briefing; deriveCoreState nunca os retorna, então o chat não muda).
  STANDBY: { label: "STANDBY", text: "Aguardando inicialização", color: "#31ddf5" },
  BRIEFING: { label: "BRIEFING", text: "Protocolo de inicialização", color: "#388bff" },
  SPEAKING: { label: "SPEAKING", text: "Falando com o senhor", color: "#d946ef" },
};

export function deriveCoreState({ health, generationStatus, typing }) {
  if (!health) return "INITIALIZING";
  if (!health.ready) return "OFFLINE";
  if (generationStatus === "error") return "ERROR";
  if (generationStatus === "connecting") return "PROCESSING";
  if (generationStatus === "streaming") return "RESPONDING";
  if (typing) return "LISTENING";
  return "IDLE";
}
