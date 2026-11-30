/**
 * 代码块就地运行 (20261128-ui §10.2): language classification and the rules for
 * when an html/svg fence may show a live preview instead of its source.
 *
 * The renderer itself lives in the app (it owns the sandbox and the save dialog);
 * this module only decides *whether* to offer/swich to it, so the rules are
 * unit-testable without a DOM.
 */

export type CodePreviewKind = "html" | "svg" | "mermaid" | "other";

/** Fences above this size never auto-switch to preview (manual preview still works). */
export const CODE_PREVIEW_AUTO_MAX_CHARS = 200 * 1024;

/** The inline preview route refuses documents above 512 KB (`INLINE_PREVIEW_LIMIT`). */
export const INLINE_PREVIEW_MAX_CHARS = 512 * 1024;

const HTML_LANGS = new Set(["html", "htm", "xhtml"]);
const SVG_LANGS = new Set(["svg"]);

/** Map a fence language (```` ```html ````) to the preview it can run. */
export function classifyPreviewLanguage(language?: string | null): CodePreviewKind {
  const lang = (language ?? "").trim().toLowerCase().replace(/^\./, "");
  if (HTML_LANGS.has(lang)) return "html";
  if (SVG_LANGS.has(lang)) return "svg";
  if (lang === "mermaid") return "mermaid";
  return "other";
}

/** html/svg code blocks get the 预览 / 源码 switch; mermaid has its own renderer. */
export function canPreviewCode(language?: string | null): boolean {
  const kind = classifyPreviewLanguage(language);
  return kind === "html" || kind === "svg";
}

export type AutoPreviewInput = {
  language?: string | null;
  code?: string | null;
  /** False while the fence is still streaming (it may not be closed yet). */
  complete?: boolean;
  /** Setting: auto-preview after a fence closes. Default on. */
  autoPreview?: boolean;
  /** Threshold in characters; defaults to 200 KB. */
  maxChars?: number;
};

/**
 * Should a closed html/svg fence switch to its preview on its own?
 * Streaming fences never do (a half-written document would flash an error).
 * Big fences stay on source so the transcript does not run heavy documents unseen.
 */
export function shouldAutoPreview({
  language,
  code,
  complete = true,
  autoPreview = true,
  maxChars = CODE_PREVIEW_AUTO_MAX_CHARS,
}: AutoPreviewInput): boolean {
  if (!complete || !autoPreview) return false;
  if (!canPreviewCode(language)) return false;
  return (code ?? "").length <= maxChars;
}
