/**
 * §7.7 引用来源：把 web_search / search_knowledge / 读文件三类工具结果汇总成
 * 统一的编号来源，并把正文里的 `[n]` 角标改写为可点击的 `openbuddy-cite:n` 链接。
 * 纯函数，便于单测；UI 只负责渲染胶囊与弹层。
 */
import type { ToolCallView } from "./transcript";
import { detectToolRenderer } from "./tool-renderers";

export interface Citation {
  /** 1-based number used in the body as `[1]`. */
  index: number;
  kind: "url" | "file";
  title: string;
  url?: string;
  path?: string;
  /** Hostname for URL sources. */
  domain?: string;
  /** First meaningful line of the result, for the popover. */
  snippet?: string;
}

export interface CollectCitationsOptions {
  limit?: number;
}

const MARKDOWN_LINK = /\[([^\]]{1,160})\]\((https?:\/\/[^\s)]+)\)/g;
const BARE_URL = /https?:\/\/[^\s<>"'`)\]，。；：！？、）】]+/g;
const TRAILING = /[.,;:!?，。；：！？、]+$/;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function baseName(path: string): string {
  return path.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? path;
}

function textsOf(tc: ToolCallView): string[] {
  return tc.content.flatMap((c) => (c.type === "text" ? [c.text] : c.type === "command_output" ? [c.output] : []));
}

function snippetOf(texts: string[]): string | undefined {
  for (const text of texts) {
    const line = text.split("\n").map((l) => l.trim()).find((l) => l && !/^https?:\/\//i.test(l));
    if (line) return line.slice(0, 160);
  }
  return undefined;
}

/** One citation per unique URL (search results) or path (read files), in tool order. */
export function collectCitations(toolCalls: ToolCallView[], opts: CollectCitationsOptions = {}): Citation[] {
  const limit = opts.limit ?? 12;
  const out: Citation[] = [];
  const seen = new Set<string>();
  const push = (citation: Omit<Citation, "index">) => {
    if (out.length >= limit) return;
    const key = citation.url ? `u:${citation.url}` : `f:${citation.path}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ ...citation, index: out.length + 1 });
  };

  for (const tc of toolCalls) {
    const renderer = detectToolRenderer(tc.kind);
    const texts = textsOf(tc);
    if (renderer === "search" || /search_knowledge/i.test(tc.kind)) {
      for (const text of texts) {
        for (const match of text.matchAll(MARKDOWN_LINK)) {
          const url = match[2].replace(TRAILING, "");
          push({ kind: "url", title: match[1].trim() || hostOf(url), url, domain: hostOf(url), snippet: snippetOf(texts) });
        }
        for (const match of text.matchAll(BARE_URL)) {
          const url = match[0].replace(TRAILING, "");
          push({ kind: "url", title: hostOf(url), url, domain: hostOf(url), snippet: snippetOf(texts) });
        }
      }
    } else if (renderer === "read") {
      const raw = tc.rawInput && typeof tc.rawInput === "object" ? (tc.rawInput as Record<string, unknown>) : {};
      const path = typeof raw.path === "string" ? raw.path : typeof raw.file_path === "string" ? raw.file_path : undefined;
      if (path) push({ kind: "file", title: baseName(path), path, snippet: snippetOf(texts) });
    }
  }
  return out;
}

/** Protect fenced/inline code from citation rewriting. */
function rewriteOutsideCode(text: string, rewrite: (chunk: string) => string): string {
  const parts = text.split(/(```[\s\S]*?```|`[^`\n]*`)/g);
  return parts.map((part, i) => (i % 2 === 1 ? part : rewrite(part))).join("");
}

/**
 * Rewrite `[n]` markers (1 ≤ n ≤ citations.length) into `[n](openbuddy-cite:n)`,
 * leaving existing markdown links and code spans alone.
 */
export function linkCitations(text: string, citations: Citation[]): string {
  if (!citations.length || !text.includes("[")) return text;
  const max = citations.length;
  return rewriteOutsideCode(text, (chunk) =>
    chunk.replace(/(?<![\\\w])\[(\d{1,2})\](?!\()/g, (whole, digits: string) => {
      const n = Number(digits);
      return n >= 1 && n <= max ? `[${n}](openbuddy-cite:${n})` : whole;
    }),
  );
}

/** `openbuddy-cite:3` → 3 (undefined for other hrefs). */
export function citationIndexFromHref(href: string | undefined): number | undefined {
  const match = href?.match(/^openbuddy-cite:(\d+)$/);
  return match ? Number(match[1]) : undefined;
}
