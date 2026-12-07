/**
 * Obsidian 式 Markdown 解析（20261206 KB-6）。
 *
 * 只做**最小 YAML 子集**（标量 / 行内数组 / 块数组），不引 YAML 依赖：
 * - front matter **完全可选**，没有也能正常读写；
 * - 未识别的键**原样保留**（保存时不会被抹掉），避免把用户的 Obsidian 配置改坏；
 * - 正文里的 `[[wikilink]]` 才是链接（front matter 里的 `links` 只是旧模型遗留）。
 *
 * 纯函数，无 IO，便于单测。
 */

/** 一条 front matter 记录（保留原始行，便于原样回写）。 */
export interface FrontMatterEntry {
  key: string;
  value: unknown;
  /** 原始行（多行数组会有多行）。 */
  raw: string[];
}

export interface ParsedFrontMatter {
  /** 解析后的键值。 */
  data: Record<string, unknown>;
  /** 按出现顺序的记录。 */
  entries: FrontMatterEntry[];
  /** 是否真的有 front matter。 */
  present: boolean;
}

const FRONT_MATTER_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

const isScalar = (value: string): unknown => {
  const text = value.trim();
  if (!text) return "";
  if (text === "true") return true;
  if (text === "false") return false;
  if (text === "null" || text === "~") return null;
  if (/^-?\d+$/.test(text)) return Number.parseInt(text, 10);
  if (/^-?\d+\.\d+$/.test(text)) return Number.parseFloat(text);
  if (/^\[.*\]$/.test(text)) {
    const inner = text.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((item) => unquote(item.trim()));
  }
  if (/^".*"$/.test(text) || /^'.*'$/.test(text)) return unquote(text);
  return text;
};

const unquote = (text: string): string => {
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try {
      return JSON.parse(text) as string;
    } catch {
      return text.slice(1, -1);
    }
  }
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1);
  return text;
};

/**
 * 解析 front matter 区块（不含 `---` 分隔线）。
 *
 * 支持：`key: 标量`、`key: [a, b]`、`key:` + `  - 元素`（块数组）。
 * 块数组的每个元素按标量解析；复杂嵌套（对象数组）**原样保留为字符串**。
 */
export function parseFrontMatter(raw: string): ParsedFrontMatter {
  const entries: FrontMatterEntry[] = [];
  const data: Record<string, unknown> = {};
  const lines = raw.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith("#")) {
      i += 1;
      continue;
    }
    const match = /^([A-Za-z0-9_.\-一-龥]+)\s*:\s*(.*)$/.exec(line);
    if (!match) {
      i += 1;
      continue;
    }
    const key = match[1];
    const rest = match[2] ?? "";
    const rawLines = [line];
    if (rest.trim() === "") {
      // 可能是块数组或嵌套结构。
      const items: string[] = [];
      let j = i + 1;
      while (j < lines.length && /^\s+-\s+/.test(lines[j])) {
        items.push(lines[j].trim().replace(/^-\s+/, ""));
        rawLines.push(lines[j]);
        j += 1;
      }
      if (items.length) {
        data[key] = items.map((item) => isScalar(item));
        entries.push({ key, value: data[key], raw: rawLines });
        i = j;
        continue;
      }
      // 嵌套映射：不解析，原样留 raw。
      data[key] = "";
      entries.push({ key, value: "", raw: rawLines });
      i += 1;
      continue;
    }
    data[key] = isScalar(rest);
    entries.push({ key, value: data[key], raw: rawLines });
    i += 1;
  }
  return { data, entries, present: true };
}

/** 序列化成 front matter 的值（数组用行内形式，字符串按需加引号）。 */
export function serializeFrontMatterValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) {
    return `[${value.map((item) => serializeFrontMatterValue(item)).join(", ")}]`;
  }
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (value && typeof value === "object") return JSON.stringify(value);
  const text = String(value);
  if (!text) return '""';
  if (/^[\s]|[\s]$|[:#\[\]{}",]|^[-?*&!|>'`%@`]/.test(text) || /^(true|false|null|~|-?\d+(\.\d+)?)$/i.test(text)) {
    return JSON.stringify(text);
  }
  return text;
}

/**
 * 把键值写回 front matter 区块。
 *
 * `original` 里的未知键**原样保留**：只在值真的变了时才重写该键的行。
 */
export function serializeFrontMatter(
  data: Record<string, unknown>,
  original?: { entries: FrontMatterEntry[] },
): string {
  const lines: string[] = [];
  const written = new Set<string>();
  const originalEntries = original?.entries ?? [];
  for (const entry of originalEntries) {
    if (!(entry.key in data)) {
      // 用户删掉了这个键：跳过（不再保留）。
      continue;
    }
    const value = data[entry.key];
    const serialized = serializeFrontMatterValue(value);
    const previous = serializeFrontMatterValue(entry.value);
    if (serialized === previous && entry.raw.length === 1) {
      lines.push(entry.raw[0]);
    } else if (Array.isArray(value)) {
      lines.push(`${entry.key}:`);
      for (const item of value) lines.push(`  - ${serializeFrontMatterValue(item)}`);
    } else {
      lines.push(`${entry.key}: ${serialized}`);
    }
    written.add(entry.key);
  }
  for (const [key, value] of Object.entries(data)) {
    if (written.has(key)) continue;
    const serialized = serializeFrontMatterValue(value);
    if (serialized === "") continue;
    if (Array.isArray(value)) {
      lines.push(`${key}:`);
      for (const item of value) lines.push(`  - ${serializeFrontMatterValue(item)}`);
    } else {
      lines.push(`${key}: ${serialized}`);
    }
  }
  return lines.join("\n");
}

/** 解析结果。 */
export interface ParsedMarkdown {
  /** 完整内容。 */
  content: string;
  /** 正文（不含 front matter）。 */
  body: string;
  /** front matter 区块原文（不含 `---`）。 */
  frontMatter: string;
  /** front matter 是否存在。 */
  hasFrontMatter: boolean;
  /** 解析后的 front matter。 */
  meta: Record<string, unknown>;
  /** front matter 记录（用于原样回写）。 */
  entries: FrontMatterEntry[];
}

/** 拆出 front matter 与正文。 */
export function parseMarkdown(content: string): ParsedMarkdown {
  const normalized = content.replace(/\r\n/g, "\n");
  const match = FRONT_MATTER_RE.exec(normalized);
  if (!match) {
    return { content: normalized, body: normalized, frontMatter: "", hasFrontMatter: false, meta: {}, entries: [] };
  }
  const frontMatter = match[1];
  const body = normalized.slice(match[0].length);
  const parsed = parseFrontMatter(frontMatter);
  return {
    content: normalized,
    body,
    frontMatter,
    hasFrontMatter: true,
    meta: parsed.data,
    entries: parsed.entries,
  };
}

/** 组装「front matter + 正文」为文件内容。 */
export function composeMarkdown(
  data: Record<string, unknown>,
  body: string,
  original?: { entries: FrontMatterEntry[] },
): string {
  const front = serializeFrontMatter(data, original);
  const text = body.replace(/\s+$/, "");
  if (!front.trim()) return `${text}\n`;
  return `---\n${front}\n---\n\n${text}\n`;
}

/** `[[目标]]` / `[[目标|别名]]` / `[[目标#小节]]` / `![[嵌入]]`。 */
const WIKILINK_RE = /(!?)\[\[([^\[\]]+?)\]\]/g;

/** 提取正文里的 wikilink。 */
export function extractWikiLinks(body: string): Array<{ target: string; alias?: string; heading?: string; embed: boolean; line: number }> {
  const out: Array<{ target: string; alias?: string; heading?: string; embed: boolean; line: number }> = [];
  const lines = body.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    let match: RegExpExecArray | null;
    WIKILINK_RE.lastIndex = 0;
    while ((match = WIKILINK_RE.exec(line)) !== null) {
      const raw = match[2];
      const [beforeAlias, ...aliasParts] = raw.split("|");
      const [targetPart, ...headingParts] = beforeAlias.split("#");
      const target = targetPart.trim();
      if (!target) continue;
      out.push({
        target,
        alias: aliasParts.length ? aliasParts.join("|").trim() : undefined,
        heading: headingParts.length ? headingParts.join("#").trim() : undefined,
        embed: match[1] === "!",
        line: i + 1,
      });
    }
  }
  return out;
}

/** 去掉代码块（标题 / 标签 / 链接解析时不该看代码）。 */
export function stripCodeBlocks(body: string): string {
  return body.replace(/```[\s\S]*?```/g, (block) => block.replace(/[^\n]/g, " "));
}

/** 正文 `#tag`（不含代码块、不含 URL 里的 `#`）。 */
const TAG_RE = /(?:^|\s)#([\p{L}\p{N}_/-]{1,64})/gu;

/** 提取正文标签。 */
export function extractTags(body: string): string[] {
  const text = stripCodeBlocks(body).replace(/\]\([^)]*\)/g, "]]");
  const out = new Set<string>();
  let match: RegExpExecArray | null;
  TAG_RE.lastIndex = 0;
  while ((match = TAG_RE.exec(text)) !== null) {
    const tag = match[1].replace(/[.,;:!?)]+$/, "");
    if (tag) out.add(tag);
  }
  return [...out];
}

/** 正文标题（`#`~`######`）。 */
export function extractHeadings(body: string): Array<{ level: number; text: string; line: number }> {
  const lines = body.split("\n");
  const out: Array<{ level: number; text: string; line: number }> = [];
  let inCode = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const match = /^(#{1,6})\s+(.*)$/.exec(line);
    if (!match) continue;
    out.push({ level: match[1].length, text: match[2].trim(), line: i + 1 });
  }
  return out;
}

/**
 * 解析标题：正文首个 H1 → front matter `title` → 文件名。
 *
 * 与 Obsidian 一致：正文 H1 优先于 front matter（用户改标题习惯改 H1）。
 */
export function resolveTitle(meta: Record<string, unknown>, body: string, fileName: string): string {
  const h1 = extractHeadings(body).find((h) => h.level === 1);
  if (h1?.text) return h1.text;
  const metaTitle = meta.title;
  if (typeof metaTitle === "string" && metaTitle.trim()) return metaTitle.trim();
  return fileName.replace(/\.md$/i, "");
}

/** front matter `tags`（字符串或数组）。 */
export function frontMatterTags(meta: Record<string, unknown>): string[] {
  const value = meta.tags;
  if (Array.isArray(value)) return value.map((t) => String(t).trim()).filter(Boolean);
  if (typeof value === "string") {
    return value
      .split(/[,，]/)
      .map((t) => t.trim().replace(/^#/, ""))
      .filter(Boolean);
  }
  return [];
}

/** front matter `aliases`。 */
export function frontMatterAliases(meta: Record<string, unknown>): string[] {
  const value = meta.aliases ?? meta.alias;
  if (Array.isArray(value)) return value.map((t) => String(t).trim()).filter(Boolean);
  if (typeof value === "string" && value.trim()) return value.split(/[,，]/).map((t) => t.trim()).filter(Boolean);
  return [];
}
