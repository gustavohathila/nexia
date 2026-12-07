import { useEffect, useMemo, useState } from "react";
import CommandCenter, { SystemFooter, SystemHeader } from "./components/CommandCenter/CommandCenter.jsx";
import LeftSidebar from "./components/LeftSidebar/LeftSidebar.jsx";
import JarvisCore from "./components/JarvisCore/JarvisCore.jsx";
import CopilotChat from "./components/Copilot/CopilotChat.jsx";
import ArticleReader from "./components/ArticleReader/ArticleReader.jsx";
import BootScreen from "./components/BootScreen/BootScreen.jsx";
import BootOverlay from "./components/BootOverlay/BootOverlay.jsx";
import { useChat } from "./hooks/useChat.js";
import { useVoice } from "./hooks/useVoice.js";
import { useHealth } from "./hooks/useHealth.js";
import { useWeather } from "./hooks/useWeather.js";
import { useNews } from "./hooks/useNews.js";
import { useAgenda } from "./hooks/useAgenda.js";
import { useBootSequence } from "./hooks/useBootSequence.js";
import { WeatherPanelView } from "./components/WeatherPanel/WeatherPanel.jsx";
import { deriveCoreState } from "./hooks/useCoreState.js";
import "./App.css";

const MODEL_STORAGE_KEY = "nexia:model";
const EMPTY_MODELS = [];

export default function App() {
  const { health, recheck } = useHealth();
  const weather = useWeather(); // fonte única de dados climáticos (painel + sidebar)
  const news = useNews(); // fonte única de notícias (card do Information Center)
  const agenda = useAgenda(); // fonte única da agenda interna (calendário + próximos)
  const providerReady = Boolean(health?.ready);
  const provider = health?.provider ?? "openrouter";
  const providerLabel = provider === "ollama" ? "Ollama" : "OpenRouter";
  const models = health?.models ?? EMPTY_MODELS;
  const defaultModel = health?.defaultModel ?? null;

  const [selectedModel, setSelectedModel] = useState(() => {
    try { return localStorage.getItem("nexia:model") || localStorage.getItem("jarvis:model"); } catch { return null; }
  });
  const [typing, setTyping] = useState(false);
  // Leitura de notícias (expansão da Fase 4.2): matéria aberta no overlay.
  const [readingItem, setReadingItem] = useState(null);

  const model = useMemo(() => {
    if (selectedModel && models.some((m) => m.name === selectedModel)) return selectedModel;
    if (defaultModel && models.some((m) => m.name === defaultModel)) return defaultModel;
    return models[0]?.name ?? null;
  }, [selectedModel, defaultModel, models]);

  useEffect(() => {
    if (model) {
      try { localStorage.setItem(MODEL_STORAGE_KEY, model); } catch { /* armazenamento indisponível */ }
    }
  }, [model]);

  // Voz (Fase 7): fila/narração fora do React; ações estáveis para o useChat.
  const voice = useVoice();

  const {
    conversations, activeConversation, status, isActiveStreaming,
    send, stop, updateAgendaOperation, newConversation, selectConversation, deleteConversation,
  } = useChat({ model, voice: voice.actions });

  const generationStatus = isActiveStreaming ? status : status === "error" ? "error" : "idle";
  const coreState = deriveCoreState({ health, generationStatus, typing });

  // Fase 8 — protocolo de inicialização. Lê os MESMOS hooks já carregados
  // (weather/news/agenda) sem disparar novas requisições; fica DEPOIS de
  // todos os hooks para respeitar a ordem de hooks do React.
  const boot = useBootSequence({ weather, news, agenda });

  // O orbe da 1ª tela/overlay mostra o estado do protocolo (STANDBY/
  // BRIEFING/SPEAKING); na interface principal vale o estado normal.
  const bootCoreState = boot.phase === "ready" ? coreState : boot.coreState;

  const messages = useMemo(() => activeConversation?.messages ?? [], [activeConversation]);
  const lastMetrics = useMemo(
    () => [...messages].reverse().find((m) => m.role === "assistant" && m.metrics)?.metrics ?? null,
    [messages]
  );
  const generations = messages.filter((m) => m.role === "assistant" && m.status === "complete").length;

  // -------- Fase 8: telas do protocolo (antes da interface completa) ------
  // early return DEPOIS de todos os hooks: ordem de hooks preservada.
  if (boot.phase === "boot") {
    return <BootScreen coreState={bootCoreState} onStart={boot.start} />;
  }
  if (boot.phase === "briefing" || boot.phase === "fading") {
    return (
      <BootOverlay
        stage={boot.stage}
        caption={boot.caption}
        coreState={bootCoreState}
        musicOn={boot.musicOn}
        voiceProvider={boot.voiceProvider}
        voiceDown={boot.voiceDown}
        leaving={boot.phase === "fading"}
        onSkip={boot.skipNow}
      />
    );
  }

  const banner = !providerReady && health && (
    <div className="banner" role="alert">
      <span>
        {provider === "ollama" ? (
          <>O Ollama não foi encontrado em {health?.ollama?.url ?? "127.0.0.1:11434"}. Inicie o serviço (<code>ollama serve</code>) e tente novamente.</>
        ) : (
          <>O OpenRouter não está configurado no backend ou está inacessível. Defina <code>OPENROUTER_API_KEY</code> e <code>OPENROUTER_MODEL</code> e reinicie o servidor.</>
        )}
      </span>
      <button className="banner-btn" onClick={recheck}>Verificar novamente</button>
    </div>
  );

  return (
    <div className="app-main">
      <CommandCenter
        banner={banner}
        weather={<WeatherPanelView {...weather} />}
        header={(toggleLeft) => (
          <SystemHeader coreState={coreState} providerReady={providerReady} providerLabel={providerLabel} model={model} onToggleLeft={toggleLeft} />
        )}
        left={
          <LeftSidebar health={health} providerReady={providerReady} providerLabel={providerLabel} model={model} lastMetrics={lastMetrics} generations={generations} weather={weather} news={news} agenda={agenda} onOpenArticle={setReadingItem} />
        }
        core={<JarvisCore coreState={coreState} providerLabel={providerLabel} model={model} lastMetrics={lastMetrics} />}
        right={
          <CopilotChat
            conversations={conversations} conversation={activeConversation}
            onSelect={selectConversation} onNew={newConversation} onDelete={deleteConversation}
            onSend={send} onStop={stop} streaming={isActiveStreaming} disabled={!providerReady || !model}
            models={models} model={model} onModelChange={setSelectedModel}
            onTypingChange={setTyping} lastMetrics={lastMetrics} coreState={coreState}
            onAgendaOperationUpdate={updateAgendaOperation}
            voice={voice.state} voiceActions={voice.actions}
          />
        }
        footer={<SystemFooter providerReady={providerReady} providerLabel={providerLabel} model={model} messageCount={messages.length} lastMetrics={lastMetrics} />}
        overlay={
          readingItem ? (
            <ArticleReader
              key={readingItem.id}
              item={readingItem}
              onClose={() => setReadingItem(null)}
            />
          ) : null
        }
      />
    </div>
  );
}
