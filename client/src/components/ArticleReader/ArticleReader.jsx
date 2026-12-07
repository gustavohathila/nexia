import { useEffect, useRef, useState } from "react";
import { useArticle } from "../../hooks/useArticle.js";
import { buildArticleView } from "./articleModel.js";
import { IconRetry } from "../icons.jsx";
import "./ArticleReader.css";

/**
 * Página de leitura de notícias — expansão da Fase 4.2.
 *
 * Overlay em tela cheia (sem roteador) aberto pelo clique no título da
 * notícia no card do Information Center. Estados: carregando (skeleton),
 * sucesso (blocos + metadados + imagem de destaque), conteúdo limitado
 * (aviso + link do original), erro (retry + link) e imagem indisponível
 * (placeholder coerente). Nunca renderiza HTML externo: os blocos chegam
 * já estruturados e validados (articleModel.validateBlocks).
 */

/** Placeholder de imagem de destaque (mesma linguagem visual do projeto). */
function HeroImage({ src, alt }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <div className="ar-hero-ph" aria-hidden="true">
        <span className="ar-hero-ph-mark" />
      </div>
    );
  }
  return <img className="ar-hero" src={src} alt={alt || ""} onError={() => setFailed(true)} />;
}

/** Imagem do corpo: erro de carregamento → some sem quebrar o layout. */
function BlockImage({ block }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <figure className="ar-fig">
      <img src={block.src} alt={block.alt || ""} loading="lazy" onError={() => setFailed(true)} />
      {block.caption && <figcaption className="ar-fig-cap">{block.caption}</figcaption>}
    </figure>
  );
}

/** Renderiza os blocos estruturados como elementos React (sem HTML cru). */
function Blocks({ blocks }) {
  return blocks.map((block, index) => {
    const key = `${block.type}-${index}`;
    switch (block.type) {
      case "p":
        return <p key={key}>{block.text}</p>;
      case "heading":
        return (
          <h2 key={key} className="ar-h" data-level={block.level}>
            {block.text}
          </h2>
        );
      case "quote":
        return <blockquote key={key}>{block.text}</blockquote>;
      case "list": {
        const items = block.items.map((item, itemIndex) => (
          <li key={itemIndex}>{item}</li>
        ));
        return block.ordered ? <ol key={key}>{items}</ol> : <ul key={key}>{items}</ul>;
      }
      case "image":
        return <BlockImage key={key} block={block} />;
      default:
        return null;
    }
  });
}

/** Skeleton discreto enquanto a matéria carrega. */
function ReaderSkeleton() {
  return (
    <>
      <div className="ar-skel" aria-hidden="true">
        <span className="ar-skel-line ar-skel-kicker" />
        <span className="ar-skel-line ar-skel-title" />
        <span className="ar-skel-line ar-skel-deck" />
        <div className="ar-skel-hero" />
        <span className="ar-skel-line" />
        <span className="ar-skel-line" />
        <span className="ar-skel-line ar-skel-short" />
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        Carregando matéria.
      </p>
    </>
  );
}

/** Estado de erro: mensagem amigável + nova tentativa + link do original. */
function ReaderError({ error, url, onRetry, canRetry }) {
  return (
    <div className="ar-error" role="alert">
      <p className="ar-error-title">Não foi possível carregar a matéria.</p>
      <p className="ar-error-msg">{error?.message ?? "Tente novamente em instantes."}</p>
      <div className="ar-error-actions">
        {canRetry && (
          <button type="button" className="ar-retry" onClick={onRetry}>
            <IconRetry size={14} /> Tentar novamente
          </button>
        )}
        {url && (
          <a className="ar-ext-link" href={url} target="_blank" rel="noopener noreferrer">
            Ler matéria completa no site original <span aria-hidden="true">↗</span>
          </a>
        )}
      </div>
    </div>
  );
}

export default function ArticleReader({ item, onClose }) {
  const url = item?.url ?? null;
  const { data, phase, error, reload } = useArticle(url);
  const rootRef = useRef(null);
  const backRef = useRef(null);
  const onCloseRef = useRef(onClose);

  // Mantém o callback mais recente sem reanexar os listeners a cada render.
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    backRef.current?.focus();

    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        onCloseRef.current?.();
        return;
      }
      if (event.key !== "Tab") return;
      // Preserva o foco dentro do diálogo (aria-modal).
      const root = rootRef.current;
      if (!root) return;
      const focusables = root.querySelectorAll('a[href], button:not([disabled])');
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const view = buildArticleView(item, phase === "ready" ? data : null);

  return (
    <div
      className="ar"
      role="dialog"
      aria-modal="true"
      aria-label={`Leitor de notícia: ${view.title}`}
      ref={rootRef}
    >
      <header className="ar-head">
        <button
          type="button"
          className="ar-back"
          onClick={onClose}
          ref={backRef}
          aria-label="Voltar para a lista de notícias"
        >
          <span aria-hidden="true">←</span> Voltar
        </button>
        <span className="ar-source mono">{view.source}</span>
        <span className="ar-head-spacer" />
        {view.url && (
          <a
            className="ar-ext-link ar-head-ext"
            href={view.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            Site original <span aria-hidden="true">↗</span>
          </a>
        )}
      </header>

      <div className="ar-scroll">
        <article className="ar-article">
          {phase === "loading" && <ReaderSkeleton />}

          {phase === "error" && (
            <ReaderError error={error} url={view.url} onRetry={reload} canRetry={Boolean(url)} />
          )}

          {phase === "ready" && (
            <>
              <div className="ar-kicker">
                {view.categoryLabel && <span className="ar-kicker-cat">{view.categoryLabel}</span>}
                {view.readingTime && <span className="ar-kicker-time">{view.readingTime}</span>}
                {view.origin && (
                  <span className="ar-kicker-origin">
                    {view.origin === "feed" ? "conteúdo do feed" : "página original"}
                  </span>
                )}
              </div>

              <h1 className="ar-title">{view.title}</h1>

              {view.description ? (
                <p className="ar-deck">{view.description}</p>
              ) : (
                // Sem descrição da fonte, o resumo do feed é o deck (nada é inventado).
                view.summary && <p className="ar-deck ar-deck-sum">{view.summary}</p>
              )}

              <div className="ar-meta mono">
                <span className="ar-meta-source">{view.source}</span>
                {view.publishedAt && (
                  <time dateTime={view.publishedAt} title={`Publicado em ${view.dateLabel} (America/Fortaleza)`}>
                    {view.dateLabel}
                  </time>
                )}
                {!view.publishedAt && <span>Data não informada pela fonte</span>}
                {view.author && <span className="ar-meta-author">{view.author}</span>}
              </div>

              <HeroImage src={view.imageUrl} alt={view.title} />

              {view.notice && (
                <div className="ar-notice" role="status">
                  <span>{view.notice}</span>
                  {view.url && (
                    <a href={view.url} target="_blank" rel="noopener noreferrer">
                      Ler matéria completa no site original <span aria-hidden="true">↗</span>
                    </a>
                  )}
                </div>
              )}

              {view.hasBlocks ? (
                <div className="ar-content">
                  <Blocks blocks={view.blocks} />
                </div>
              ) : (
                !view.notice && (
                  <p className="ar-empty">O conteúdo desta matéria não está disponível para exibição.</p>
                )
              )}

              {view.truncated && (
                <p className="ar-truncated">Conteúdo apresentado parcialmente por limite de leitura.</p>
              )}

              <footer className="ar-foot">
                {view.disclaimer && <p className="ar-disclaimer">{view.disclaimer}</p>}
                {view.url && (
                  <a
                    className="ar-cta"
                    href={view.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Ler matéria completa no site original <span aria-hidden="true">↗</span>
                  </a>
                )}
              </footer>

              <p className="sr-only" role="status" aria-live="polite">
                Matéria carregada.
              </p>
            </>
          )}
        </article>
      </div>
    </div>
  );
}
