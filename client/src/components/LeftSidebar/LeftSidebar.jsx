import { useMemo, useState } from "react";
import { useClock } from "../../hooks/useClock.js";
import { IconRetry } from "../icons.jsx";
import { WeatherGlyph } from "../WeatherPanel/WeatherPanel.jsx";
import { NA, buildWeatherCards, fmtClock } from "../WeatherPanel/weatherModel.js";
import { buildNewsItems, newsStatusBadge, sourcesWarning } from "./newsModel.js";
import {
  agendaCounts,
  dayMarker,
  dayTitle,
  eventState,
  eventTimeLabel,
  eventsOfDay,
  groupByDay,
  monthCells,
  monthTitle,
  shortDay,
  todayIso,
  upcomingEvents,
} from "../Agenda/agendaModel.js";
import "./LeftSidebar.css";

const WEEK = ["D", "S", "T", "Q", "Q", "S", "S"];

function Card({ title, status, children }) {
  return (
    <section className="lc">
      <header className="lc-head">
        <h2>{title}</h2>
        {status && <span className="lc-badge">{status}</span>}
      </header>
      {children}
    </section>
  );
}

function Unavailable({ children }) {
  return <p className="lc-empty">{children}</p>;
}

/**
 * Card "Agenda" (Information Center) — Fase 6.
 *
 * Agenda interna REAL (SQLite local), sem Google: calendário mensal com
 * marcadores visuais, vista do dia selecionado, próximos compromissos e
 * indicadores pendente/concluído/atrasado. Auto-atualiza quando uma
 * operação confirmada no chat altera o banco (evento nexia:agenda-changed).
 */
function AgendaWidget({ agenda }) {
  const now = useClock(60000);
  const today = todayIso(now.getTime());
  const { events, upcoming, cursor, phase, refreshing, error, goMonth, goToday, refresh } = agenda;

  const [selectedDay, setSelectedDay] = useState(null);

  const byDay = useMemo(() => groupByDay(events), [events]);
  const cells = useMemo(
    () => monthCells(cursor.year, cursor.month, today),
    [cursor.year, cursor.month, today]
  );
  const counts = useMemo(() => agendaCounts(events), [events]);
  const dayEvents = selectedDay ? eventsOfDay(events, selectedDay) : null;
  const upcomingList = selectedDay ? [] : upcomingEvents(upcoming.length > 0 ? upcoming : events, 5, today);

  const status =
    phase === "loading"
      ? "carregando"
      : refreshing
        ? "atualizando…"
        : phase === "error" && events.length === 0
          ? "erro"
          : counts.total === 0
            ? "vazia"
            : counts.overdue > 0
              ? `${counts.overdue} atrasado(s)`
              : `${counts.pending} pendente(s)`;

  const dayLabel = (iso) => (iso === today ? "hoje" : shortDay(iso));

  return (
    <Card title="Agenda" status={status}>
      <div className="cal-nav">
        <button
          type="button"
          className="cal-btn"
          onClick={() => goMonth(-1)}
          aria-label="Mês anterior"
          title="Mês anterior"
        >
          ‹
        </button>
        <span className="cal-month">{monthTitle(cursor.year, cursor.month)}</span>
        <button
          type="button"
          className="cal-btn"
          onClick={() => goMonth(1)}
          aria-label="Próximo mês"
          title="Próximo mês"
        >
          ›
        </button>
      </div>

      <div className="cal" role="grid" aria-label={monthTitle(cursor.year, cursor.month)}>
        {WEEK.map((d, i) => (
          <span key={i} className="cal-wd">
            {d}
          </span>
        ))}
        {cells.map((cell, i) => {
          if (!cell) return <span key={`pad-${i}`} className="cal-d cal-pad" aria-hidden="true" />;
          const marker = dayMarker(byDay.get(cell.iso));
          const selected = selectedDay === cell.iso;
          return (
            <button
              key={cell.iso}
              type="button"
              role="gridcell"
              className={`cal-d${cell.isToday ? " today" : ""}${selected ? " sel" : ""}`}
              data-tone={marker?.tone}
              aria-label={`${dayTitle(cell.iso)}${marker ? `, ${marker.pending} pendente(s)` : ", sem compromissos"}`}
              aria-pressed={selected}
              title={marker ? `${dayTitle(cell.iso)} — ${marker.pending} pendente(s), ${marker.done} concluído(s)` : dayTitle(cell.iso)}
              onClick={() => setSelectedDay((prev) => (prev === cell.iso ? null : cell.iso))}
            >
              {cell.day}
              {marker && <i className="cal-dot" data-tone={marker.tone} aria-hidden="true" />}
            </button>
          );
        })}
      </div>

      {phase === "loading" && events.length === 0 && <Unavailable>Carregando compromissos…</Unavailable>}

      {phase === "error" && events.length === 0 && (
        <>
          <Unavailable>Não foi possível carregar a agenda.</Unavailable>
          <Unavailable>{error?.message ?? "Backend indisponível."}</Unavailable>
          <button type="button" className="cw-retry" onClick={refresh}>
            Tentar novamente
          </button>
        </>
      )}

      {selectedDay && (
        <div className="ag-day">
          <div className="ag-day-head">
            <span className="ag-day-title">{dayTitle(selectedDay)}</span>
            <button
              type="button"
              className="ag-day-clear"
              onClick={() => setSelectedDay(null)}
              aria-label="Voltar aos próximos compromissos"
              title="Voltar"
            >
              ✕
            </button>
          </div>
          {dayEvents.length === 0 ? (
            <Unavailable>Nenhum compromisso neste dia.</Unavailable>
          ) : (
            <ul className="ag-list">
              {dayEvents.map((event) => {
                const state = eventState(event);
                return (
                  <li key={event.id} className="ag-item" data-tone={state.tone}>
                    <span className="ag-time mono">{eventTimeLabel(event)}</span>
                    <span className="ag-title">{event.title}</span>
                    <span className="ag-state" data-tone={state.tone} title={state.label}>
                      {state.done ? "✓" : state.overdue ? "!" : "•"}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {!selectedDay && upcomingList.length > 0 && (
        <ul className="ag-list">
          {upcomingList.map((event) => {
            const state = eventState(event);
            return (
              <li key={event.id} className="ag-item" data-tone={state.tone}>
                <span className="ag-time mono" title={dayTitle(event.day)}>
                  {dayLabel(event.day)} {event.allDay ? "" : event.startTime}
                </span>
                <span className="ag-title">{event.title}</span>
                <span className="ag-state" data-tone={state.tone} title={state.label}>
                  {state.done ? "✓" : state.overdue ? "!" : "•"}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {!selectedDay && phase === "ready" && upcomingList.length === 0 && counts.total === 0 && (
        <Unavailable>Nenhum compromisso na agenda. Peça ao NexIA para criar um.</Unavailable>
      )}

      <div className="ag-foot">
        <span className="ag-counts mono" title="Pendentes / concluídos / atrasados">
          {counts.pending} pend. · {counts.done} concl.
          {counts.overdue > 0 ? ` · ${counts.overdue} atras.` : ""}
        </span>
        <button
          type="button"
          className="cw-refresh"
          onClick={refresh}
          disabled={refreshing}
          aria-label="Atualizar agenda agora"
          title="Atualizar agenda"
        >
          <span className={refreshing ? "cw-spin" : undefined}>
            <IconRetry size={12} />
          </span>
        </button>
      </div>

      <button type="button" className="ag-today" onClick={() => { goToday(); setSelectedDay(null); }}>
        Ir para hoje
      </button>
    </Card>
  );
}

function fmtMs(v) {
  return v == null ? "—" : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`;
}

function MetricsWidget({ lastMetrics, generations }) {
  const rows = [
    ["1º token", fmtMs(lastMetrics?.firstTokenMs)],
    ["Tempo total", fmtMs(lastMetrics?.totalMs)],
    ["Velocidade", lastMetrics?.evalRate != null ? `${lastMetrics.evalRate.toFixed(1)} tok/s` : "—"],
    ["Respostas na sessão", String(generations)],
  ];
  return (
    <Card title="Métricas" status="última geração">
      <dl className="kv">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className="mono">{v}</dd>
          </div>
        ))}
      </dl>
      <Unavailable>Consumo de tokens não é informado pelo backend.</Unavailable>
    </Card>
  );
}

/**
 * Card "Clima" (Information Center) — Fase 4.1, Etapa C.
 * Versão compacta das três cidades usando o MESMO estado do painel
 * principal (fonte única em App → uma única consulta/intervalo).
 */
function WeatherMini({ weather }) {
  if (!weather) {
    return <Unavailable>Módulo meteorológico não inicializado.</Unavailable>;
  }

  const { data, phase, refreshing, error, refresh } = weather;
  const hasData = Boolean(data);

  if (phase === "loading" && !hasData) {
    return (
      <ul className="cw" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <li key={i} className="cw-row">
            <span className="cw-skel cw-skel-ico" />
            <span className="cw-skel cw-skel-name" />
            <span className="cw-skel cw-skel-temp" />
          </li>
        ))}
      </ul>
    );
  }

  if (phase === "error" && !hasData) {
    return (
      <>
        <Unavailable>Não foi possível atualizar o clima.</Unavailable>
        <Unavailable>{error?.message ?? "Serviço meteorológico indisponível."}</Unavailable>
        <button type="button" className="cw-retry" onClick={refresh}>
          Tentar novamente
        </button>
      </>
    );
  }

  const cards = buildWeatherCards(data);

  return (
    <>
      <ul className="cw">
        {cards.map((card) => (
          <li key={card.id} className="cw-row">
            <span className="cw-ico" data-kind={card.iconKind} aria-hidden="true">
              <WeatherGlyph kind={card.iconKind} size={15} />
            </span>
            <span className="cw-city">{card.name}</span>
            <span className="cw-temp mono" data-na={card.temperature === NA}>
              {card.temperature === NA ? NA : `${card.temperature}°C`}
            </span>
          </li>
        ))}
      </ul>

      {data?.stale && <span className="cw-stale">DADOS DESATUALIZADOS</span>}

      <div className="cw-foot">
        <span
          className="cw-updated mono"
          title="Horário da última atualização dos dados pelo backend (America/Fortaleza)."
        >
          {refreshing ? "Atualizando…" : `Atualizado às ${fmtClock(data?.fetchedAt)}`}
        </span>
        <button
          type="button"
          className="cw-refresh"
          onClick={refresh}
          disabled={refreshing}
          aria-label="Atualizar clima agora"
          title="Atualizar clima agora"
        >
          <span className={refreshing ? "cw-spin" : undefined}>
            <IconRetry size={12} />
          </span>
        </button>
      </div>

      {error && hasData && (
        <Unavailable>Falha ao atualizar: {error.message} — exibindo os últimos dados.</Unavailable>
      )}
    </>
  );
}

/** Badge de status do card de clima (espelha o estado do widget principal). */
function weatherStatus(weather) {
  if (!weather) return undefined;
  if (weather.phase === "loading") return "carregando";
  if (weather.refreshing) return "atualizando…";
  if (weather.phase === "error" && !weather.data) return "erro";
  if (weather.data?.stale) return "desatualizado";
  if (weather.data) return "atualizado";
  return undefined;
}

/**
 * Card "Notícias" (Information Center) — Fase 4.2, Etapa C.
 * Versão compacta (5 itens) usando o MESMO estado do hook `useNews`
 * (fonte única em App → uma única consulta/intervalo, espelho do clima).
 * Títulos, resumo (excerpt do feed), fonte, categoria, data e link para a
 * publicação original — nada é inventado: sem data → "—", sem link → texto.
 *
 * Expansão da leitura: com `onOpenArticle`, o clique no título abre a
 * página de leitura INTERNA (ArticleReader) em vez de sair do NexIA;
 * o marcador ↗ vira link explícito para a publicação original. Sem handler
 * (ou clique com Ctrl/Cmd/shift), mantém-se o comportamento de nova aba.
 */
function NewsMini({ news, onOpenArticle }) {
  if (!news) {
    return <Unavailable>Módulo de notícias não inicializado.</Unavailable>;
  }

  const { data, phase, refreshing, error, refresh } = news;
  const hasData = Boolean(data);

  // Região viva (plan §9): anuncia o estado do card para leitores de tela,
  // espelhando o `sr-only role="status"` do painel meteorológico principal.
  const statusText =
    phase === "loading" && !hasData
      ? "Carregando notícias."
      : phase === "error" && !hasData
        ? "Não foi possível carregar as notícias."
        : refreshing
          ? "Atualizando notícias."
          : hasData
            ? `Notícias atualizadas às ${fmtClock(data?.fetchedAt)}.`
            : "";

  if (phase === "loading" && !hasData) {
    return (
      <>
        <ul className="nw" aria-hidden="true">
          {[0, 1, 2, 3, 4].map((i) => (
            <li key={i} className="nw-item">
              <span className="nw-skel nw-skel-title" />
              <span className="nw-skel nw-skel-meta" />
            </li>
          ))}
        </ul>
        <p className="sr-only" role="status" aria-live="polite">
          {statusText}
        </p>
      </>
    );
  }

  if (phase === "error" && !hasData) {
    return (
      <>
        <Unavailable>Não foi possível atualizar as notícias.</Unavailable>
        <Unavailable>{error?.message ?? "Serviço de notícias indisponível."}</Unavailable>
        <button type="button" className="cw-retry" onClick={refresh}>
          Tentar novamente
        </button>
        <p className="sr-only" role="status" aria-live="polite">
          {statusText}
        </p>
      </>
    );
  }

  const items = buildNewsItems(data);
  const warning = sourcesWarning(data);
  const openArticle = typeof onOpenArticle === "function" ? onOpenArticle : null;

  return (
    <>
      {items.length === 0 && <Unavailable>Nenhuma notícia disponível no momento.</Unavailable>}

      <ul className="nw">
        {items.map((item) => (
          <li key={item.id} className="nw-item">
            {item.url ? (
              <a
                className="nw-title"
                href={item.url}
                onClick={
                  openArticle
                    ? (event) => {
                        // Clique simples → leitor interno; modificadores/rota
                        // do botão preservam o comportamento nativo do browser.
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                        event.preventDefault();
                        openArticle(item);
                      }
                    : undefined
                }
                {...(!openArticle && { target: "_blank", rel: "noopener noreferrer" })}
                aria-label={
                  openArticle
                    ? `Ler matéria ${item.title}`
                    : `Abrir notícia ${item.title} no site da fonte ${item.source}`
                }
              >
                {item.title}
              </a>
            ) : (
              <span className="nw-title" data-nolink="true">
                {item.title}
              </span>
            )}
            {item.summary && <p className="nw-sum">{item.summary}</p>}
            <div className="nw-meta">
              <span className="nw-source">{item.source}</span>
              {item.categoryLabel && <span className="nw-cat">{item.categoryLabel}</span>}
              <time
                className="nw-time"
                dateTime={item.publishedAt ?? undefined}
                title={
                  item.publishedAt
                    ? `Publicado em ${item.dateLabel} (America/Fortaleza)`
                    : "Data de publicação não informada pela fonte"
                }
              >
                {item.relative}
              </time>
              {item.url &&
                (openArticle ? (
                  <a
                    className="nw-arrow"
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Abrir publicação original de ${item.title} em nova aba`}
                    title="Abrir no site original"
                  >
                    ↗
                  </a>
                ) : (
                  <span className="nw-arrow" aria-hidden="true">
                    ↗
                  </span>
                ))}
            </div>
          </li>
        ))}
      </ul>

      {data?.stale && <span className="cw-stale">DADOS DESATUALIZADOS</span>}
      {warning && <Unavailable>{warning}</Unavailable>}

      <div className="cw-foot">
        <span
          className="cw-updated mono"
          title="Horário da última atualização das notícias pelo backend (America/Fortaleza)."
        >
          {refreshing ? "Atualizando…" : `Atualizado às ${fmtClock(data?.fetchedAt)}`}
        </span>
        <button
          type="button"
          className="cw-refresh"
          onClick={refresh}
          disabled={refreshing}
          aria-label="Atualizar notícias agora"
          title="Atualizar notícias agora"
        >
          <span className={refreshing ? "cw-spin" : undefined}>
            <IconRetry size={12} />
          </span>
        </button>
      </div>

      {error && hasData && (
        <Unavailable>Falha ao atualizar: {error.message} — exibindo os últimos dados.</Unavailable>
      )}

      <p className="sr-only" role="status" aria-live="polite">
        {statusText}
      </p>
    </>
  );
}

function SystemMonitor({ health, providerReady, providerLabel, model }) {
  const items = [
    ["Backend", health ? (providerReady ? "online" : "indisponível") : "verificando", health ? (providerReady ? "ok" : "bad") : "wait"],
    ["Provedor", providerLabel, providerReady ? "ok" : "bad"],
    ["Modelo", model ?? "—", model ? "ok" : "wait"],
  ];
  return (
    <Card title="Monitoramento">
      <ul className="mon">
        {items.map(([k, v, s]) => (
          <li key={k}>
            <span className={`mon-dot ${s}`} />
            <span className="mon-k">{k}</span>
            <span className="mon-v mono">{v}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export default function LeftSidebar(props) {
  return (
    <div className="ls">
      <div className="ls-title">Information Center</div>
      {props.agenda ? (
        <AgendaWidget agenda={props.agenda} />
      ) : (
        <Card title="Agenda">
          <Unavailable>Módulo de agenda não inicializado.</Unavailable>
        </Card>
      )}
      <Card title="Clima" status={weatherStatus(props.weather)}>
        <WeatherMini weather={props.weather} />
      </Card>
      <MetricsWidget lastMetrics={props.lastMetrics} generations={props.generations} />
      <Card title="Produtividade" status="sem integração">
        <Unavailable>Nenhum gerenciador de tarefas conectado.</Unavailable>
      </Card>
      <Card title="Notícias" status={newsStatusBadge(props.news)}>
        <NewsMini news={props.news} onOpenArticle={props.onOpenArticle} />
      </Card>
      <SystemMonitor {...props} />
    </div>
  );
}
