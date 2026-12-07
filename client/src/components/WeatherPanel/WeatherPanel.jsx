import { IconRetry } from "../icons.jsx";
import { NA, buildWeatherCards, fmtClock } from "./weatherModel.js";
import "./WeatherPanel.css";

/** Traçado do "cloud" em viewBox 24 (mesmo vocabulário de ícones lineares do projeto). */
const CLOUD_D = "M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z";

const SUN_D =
  "M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6";

/**
 * Ícone meteorológico coerente com a condição (código WMO agrupado em
 * weatherModel.js). Desenho linear, sem bibliotecas externas.
 */
export function WeatherGlyph({ kind = "unknown", size = 22 }) {
  const svg = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.4,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
    focusable: "false",
  };

  switch (kind) {
    case "clear":
      return (
        <svg {...svg}>
          <circle cx="12" cy="12" r="4.2" />
          <path d={SUN_D} />
        </svg>
      );
    case "partly":
      return (
        <svg {...svg}>
          <g transform="translate(1.4 0.8) scale(0.62)">
            <circle cx="12" cy="12" r="4.2" />
            <path d={SUN_D} />
          </g>
          {/* fill = cor de fundo do card: o sol "fica atrás" da nuvem */}
          <path d={CLOUD_D} transform="translate(0 1.2)" fill="var(--surface)" />
        </svg>
      );
    case "cloudy":
      return (
        <svg {...svg}>
          <path d={CLOUD_D} />
        </svg>
      );
    case "fog":
      return (
        <svg {...svg}>
          <path d={CLOUD_D} transform="translate(0 -2.5)" />
          <path d="M4.5 19.6h6M13 19.6h6.5M6.5 22h11" />
        </svg>
      );
    case "drizzle":
      return (
        <svg {...svg}>
          <path d={CLOUD_D} transform="translate(0 -2.5)" />
          <path d="M8 19.2v2M12 20.2v2M16 19.2v2" />
        </svg>
      );
    case "rain":
      return (
        <svg {...svg}>
          <path d={CLOUD_D} transform="translate(0 -2.5)" />
          <path d="M8.4 19.2 7.4 21.8M12.4 20.2l-1 2.6M16.4 19.2l-1 2.6" />
        </svg>
      );
    case "snow":
      return (
        <svg {...svg}>
          <path d={CLOUD_D} transform="translate(0 -2.5)" />
          <circle cx="8" cy="20" r="0.9" fill="currentColor" stroke="none" />
          <circle cx="12" cy="21.4" r="0.9" fill="currentColor" stroke="none" />
          <circle cx="16" cy="20" r="0.9" fill="currentColor" stroke="none" />
        </svg>
      );
    case "storm":
      return (
        <svg {...svg}>
          <path d={CLOUD_D} transform="translate(0 -3)" />
          <path d="M13 17.4 10.4 20.9H12.9L11.9 23.2" />
        </svg>
      );
    default:
      return (
        <svg {...svg}>
          <path d={CLOUD_D} transform="translate(0 -4)" />
          <text
            x="12"
            y="22.4"
            textAnchor="middle"
            fontSize="7.5"
            fill="currentColor"
            stroke="none"
          >
            ?
          </text>
        </svg>
      );
  }
}

function withUnit(text, unit) {
  return text === NA ? NA : `${text}${unit}`;
}

function CityCard({ card }) {
  const tempNa = card.temperature === NA;
  const feelsNa = card.feelsLike === NA;
  const humidityNa = card.humidity === NA;
  const windNa = card.wind === NA;

  return (
    <article className="wp-card" aria-label={card.name}>
      <div className="wp-city">
        <span className="wp-city-name">{card.name}</span>
        <span className={`wp-glyph wp-g-${card.iconKind}`}>
          <WeatherGlyph kind={card.iconKind} size={20} />
        </span>
      </div>

      <div className="wp-main">
        <div className="wp-temp" data-na={tempNa}>
          {tempNa ? (
            NA
          ) : (
            <>
              {card.temperature}
              <span className="wp-unit">°C</span>
            </>
          )}
        </div>
        <div className="wp-desc" title={card.description}>
          {card.description}
        </div>
      </div>

      <dl className="wp-metrics">
        <div>
          <dt>Sensação</dt>
          <dd className="mono" data-na={feelsNa} title={feelsNa ? "Dado não informado pelo backend" : undefined}>
            {withUnit(card.feelsLike, "°C")}
          </dd>
        </div>
        <div>
          <dt>Umidade</dt>
          <dd className="mono" data-na={humidityNa} title={humidityNa ? "Dado não informado pelo backend" : undefined}>
            {card.humidity}
          </dd>
        </div>
        <div>
          <dt>Vento</dt>
          <dd className="mono" data-na={windNa} title={windNa ? "Dado não informado pelo backend" : undefined}>
            {card.wind}
          </dd>
        </div>
      </dl>
    </article>
  );
}

function SkeletonCard() {
  return (
    <div className="wp-card wp-skel-card" aria-hidden="true">
      <div className="wp-skel wp-skel-city" />
      <div className="wp-skel wp-skel-temp" />
      <div className="wp-skel wp-skel-desc" />
      <div className="wp-skel wp-skel-metrics" />
    </div>
  );
}

/**
 * Apresentação do painel meteorológico — Fase 4.1, Etapa C.
 * Exibe as três cidades autorizadas a partir do payload de GET /api/weather;
 * não faz nenhuma chamada direta ao Open-Meteo. Separa a view dos dados
 * (useWeather) para permitir validação de cada estado.
 */
export function WeatherPanelView({ data, phase, refreshing = false, error = null, refresh = () => {} }) {
  const cards = buildWeatherCards(data);
  const updated = data ? fmtClock(data.fetchedAt) : NA;
  const hasData = Boolean(data);

  const statusText = phase === "loading"
    ? "Carregando condições meteorológicas."
    : refreshing
      ? "Atualizando condições meteorológicas."
      : error
        ? `Clima indisponível. ${error.message}`
        : hasData
          ? `Clima atualizado às ${updated} em ${data.timezone ?? "America/Fortaleza"}.`
          : "";

  return (
    <section
      className="wp"
      data-phase={phase}
      aria-label="Painel meteorológico — Maracanaú, Pacatuba e Fortaleza"
    >
      <header className="wp-head">
        <span className="wp-title">
          <span className="wp-title-ico">
            <WeatherGlyph kind="partly" size={15} />
          </span>
          CLIMA · CEARÁ
        </span>

        {data?.stale && (
          <span
            className="wp-badge wp-stale"
            title="O backend não obteve dados novos e está servindo a última cópia válida do cache."
          >
            DADOS DESATUALIZADOS
          </span>
        )}

        {data?.disclaimer && (
          <span
            className="wp-info"
            tabIndex={0}
            title={data.disclaimer}
            aria-label={data.disclaimer}
          >
            i
          </span>
        )}

        <span className="wp-spacer" />

        {hasData && (
          <span
            className="wp-updated mono"
            title="Horário da última atualização dos dados pelo backend (America/Fortaleza) — não confundir com a hora da observação meteorológica."
          >
            Atualizado às {updated}
          </span>
        )}

        <button
          type="button"
          className="wp-refresh"
          onClick={refresh}
          disabled={refreshing}
          aria-label="Atualizar clima agora"
          title="Atualizar clima agora"
        >
          <span className={refreshing ? "wp-spin" : undefined}>
            <IconRetry size={13} />
          </span>
          {refreshing && <span className="wp-refresh-txt">Atualizando…</span>}
        </button>
      </header>

      <div className="wp-body">
        {phase === "error" && !hasData ? (
          <div className="wp-fail" role="alert">
            <div className="wp-fail-txt">
              <strong>Não foi possível atualizar o clima.</strong>
              <span>{error?.message ?? "Serviço meteorológico indisponível."}</span>
            </div>
            <button type="button" className="wp-retry" onClick={refresh}>
              Tentar novamente
            </button>
          </div>
        ) : hasData ? (
          <div className="wp-cards">
            {cards.map((card) => (
              <CityCard key={card.id} card={card} />
            ))}
          </div>
        ) : (
          <div className="wp-cards">
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
          </div>
        )}

        {hasData && error && (
          <p className="wp-inline-warn" role="alert">
            Falha ao atualizar: {error.message} — exibindo os últimos dados disponíveis.
          </p>
        )}
      </div>

      <p className="sr-only" role="status" aria-live="polite">
        {statusText}
      </p>
    </section>
  );
}
