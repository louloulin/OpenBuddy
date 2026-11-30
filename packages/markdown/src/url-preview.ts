/**
 * URL 预览卡 (20261128-ui §7.5): a link that sits on its own line becomes a
 * preview card instead of a bare link. Detecting "on its own line" from the raw
 * Markdown keeps the rule out of the AST plugins (and easy to test).
 */

const STANDALONE_URL = /^\s*(?:<)?(https?:\/\/[^\s<>]+)(?:>)?\s*$/i;

/** 1-based line numbers whose only content is a single http(s) URL. */
export function standaloneUrlLines(markdown: string): Set<number> {
  const lines = new Set<number>();
  (markdown ?? "").split(/\r?\n/).forEach((line, index) => {
    if (STANDALONE_URL.test(line)) lines.add(index + 1);
  });
  return lines;
}

export function isStandaloneUrlLine(line: string): boolean {
  return STANDALONE_URL.test(line);
}

/** The URL of a standalone line, or null. */
export function standaloneUrlOf(line: string): string | null {
  const match = line.match(STANDALONE_URL);
  return match ? match[1] : null;
}

/** `https://www.example.com/a` → `example.com`; null for anything that is not http(s). */
export function domainOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.hostname.replace(/^www\./i, "") || null;
  } catch {
    return null;
  }
}

export type UrlPreviewMeta = {
  title?: string;
  description?: string;
};

/**
 * What the skeleton card shows without a main-process fetch: the hostname as the
 * title and the path (or full URL) as the description.
 */
export function skeletonMeta(url: string): UrlPreviewMeta | null {
  const domain = domainOf(url);
  if (!domain) return null;
  try {
    const parsed = new URL(url);
    const path = `${parsed.pathname}${parsed.search}`.replace(/\/$/, "");
    return { title: domain, description: path && path !== "/" ? path : url };
  } catch {
    return null;
  }
}
