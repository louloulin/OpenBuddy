import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import "./url-preview.css";
import { domainOf, skeletonMeta, type UrlPreviewMeta } from "./url-preview";

/**
 * A standalone URL rendered as a preview card (20261128-ui §7.5). Without a
 * main-process metadata channel it shows the skeleton (domain + path); a resolver
 * can upgrade title/description later. Anything the resolver throws degrades to a
 * plain link, never an empty card.
 */
export function UrlPreviewCard({
  url,
  title,
  children,
  resolve,
  onClick,
}: {
  url: string;
  /** Anchor title attribute, kept for parity with normal links. */
  title?: string | null;
  children?: ReactNode;
  resolve?: (url: string) => Promise<UrlPreviewMeta | null>;
  onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const skeleton = useMemo(() => skeletonMeta(url), [url]);
  const [meta, setMeta] = useState<UrlPreviewMeta | null>(null);

  useEffect(() => {
    if (!skeleton || !resolve) return;
    let cancelled = false;
    resolve(url)
      .then((next) => {
        if (!cancelled && next) setMeta(next);
      })
      .catch(() => {
        /* fall back to the skeleton; never surface a card error */
      });
    return () => {
      cancelled = true;
    };
  }, [resolve, skeleton, url]);

  // Not a real http(s) URL: keep whatever the renderer would have produced.
  if (!skeleton) {
    return (
      <a href={url} title={title ?? undefined} onClick={onClick} target="_blank" rel="noopener noreferrer">
        {children ?? url}
      </a>
    );
  }

  const domain = domainOf(url) ?? skeleton.title ?? "";
  const heading = meta?.title || skeleton.title || domain;
  const description = meta?.description || skeleton.description || url;

  return (
    <a
      className="md-url-card"
      href={url}
      title={title ?? url}
      onClick={onClick}
      target="_blank"
      rel="noopener noreferrer"
      data-url-preview={domain}
    >
      <span className="md-url-card__icon" aria-hidden>↗</span>
      <span className="md-url-card__text">
        <span className="md-url-card__title">{heading}</span>
        <span className="md-url-card__desc">{description}</span>
        <span className="md-url-card__domain">{domain}</span>
      </span>
    </a>
  );
}
