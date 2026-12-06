import { createHash } from "node:crypto";
import type { KnowledgeChunk, KnowledgeNote, KnowledgeSectionKind } from "@openbuddy/protocol/knowledge";

/**
 * 语义分块（KB-2）。
 *
 * §3.8：投研笔记不能照抄通用 wiki 的「按标题切」——要按**研报语义章节**切
 * （业绩 / 指引 / 风险 / 管理层 / 渠道 / 竞争），并保留**页码 / 表号**而不是行号。
 * 块内保留标题面包屑（`heading_path`），命中后能说清「命中哪一段、哪一页」。
 *
 * 纯函数，无 IO；块 id 稳定（`${noteId}#${序号}`），便于增量重建时复用。
 */

/** 单块最大字符数（超长章节按段落切，仍超长再按行切）。 */
export const MAX_CHUNK_CHARS = 1200;
/** 相邻块的重叠字符数（避免答案正好被切在边界上）。 */
export const CHUNK_OVERLAP_CHARS = 120;

/** 标题关键词 → 语义章节。顺序即优先级（先匹配先生效）。 */
const SECTION_RULES: Array<{ kind: KnowledgeSectionKind; words: string[] }> = [
  { kind: "overview", words: ["摘要", "核心观点", "投资要点", "结论", "overview", "summary", "结论先行"] },
  { kind: "performance", words: ["业绩", "财务", "营收", "利润", "毛利率", "收入", "earnings", "financial", "结果"] },
  { kind: "guidance", words: ["指引", "展望", "预测", "目标价", "目标", "预期", "guidance", "outlook", "forecast"] },
  { kind: "risk", words: ["风险", "不确定性", "警示", "risk", "caveat"] },
  { kind: "management", words: ["管理层", "治理", "股权", "激励", "董事长", "管理层讨论", "management", "governance"] },
  { kind: "channel", words: ["渠道", "库存", "动销", "经销", "门店", "放量", "channel", "inventory"] },
  { kind: "competition", words: ["竞争", "格局", "份额", "对手", "同业", "competition", "market share"] },
];

/** 按标题文本判定语义章节（不匹配则 `general`）。 */
export function classifySection(heading: string): KnowledgeSectionKind {
  const text = (heading ?? "").toLowerCase();
  if (!text.trim()) return "general";
  for (const rule of SECTION_RULES) {
    if (rule.words.some((w) => text.includes(w.toLowerCase()))) return rule.kind;
  }
  return "general";
}

/** Markdown 标题行（`#`~`######`）。 */
const HEADING_RE = /^(#{1,6})\s+(.*)$/;

/** 16 位内容哈希。 */
const shortHash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** 一个待切分的小节。 */
interface Section {
  heading: string;
  headingPath: string;
  section: KnowledgeSectionKind;
  lines: string[];
  startLine: number;
}

/** 折叠标题面包屑（`Parent > Child`）。 */
function foldPath(stack: Array<{ level: number; text: string }>): string {
  return stack.map((s) => s.text).join(" > ");
}

/**
 * 把一条笔记切成检索块。
 *
 * - 按 Markdown 标题分节，标题层级决定面包屑（父标题保留在路径里）。
 * - 章节正文按段落聚合，超长再按行切；相邻块带 `CHUNK_OVERLAP_CHARS` 重叠。
 * - 行号是**笔记正文内相对行号**（1 基）：配合 `note.path` 能跳回原文。
 */
export function chunkNote(note: KnowledgeNote): KnowledgeChunk[] {
  const lines = (note.body ?? "").split("\n");
  const stack: Array<{ level: number; text: string }> = [];
  const sections: Section[] = [];
  let current: Section | undefined;

  const push = () => {
    if (!current) return;
    const body = current.lines.join("\n").trim();
    if (body || current.heading) sections.push(current);
    current = undefined;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const match = HEADING_RE.exec(line);
    if (match) {
      push();
      const level = match[1].length;
      const text = match[2].trim();
      while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop();
      stack.push({ level, text });
      current = {
        heading: text,
        headingPath: foldPath(stack),
        section: classifySection(text),
        lines: [],
        startLine: i + 1,
      };
      continue;
    }
    if (!current) {
      // 正文在第一个标题之前：归入「无标题」小节。
      current = { heading: "", headingPath: "", section: "general", lines: [], startLine: i + 1 };
    }
    current.lines.push(line);
  }
  push();

  const chunks: KnowledgeChunk[] = [];
  let seq = 0;
  for (const section of sections) {
    const body = section.lines.join("\n").trim();
    if (!body) continue;
    // 块文本只放正文：命中片段就是原句，不带标题前缀。
    // 标题与标题路径仍是检索面——由索引层拼进检索文本（headingPath 末段即章节标题）。
    for (const piece of splitLong(body)) {
      const startLine = section.startLine;
      chunks.push({
        id: `${note.id}#${seq}`,
        noteId: note.id,
        headingPath: section.headingPath,
        section: section.section,
        heading: section.heading,
        startLine,
        endLine: startLine + Math.max(0, piece.lines - 1),
        text: piece.text,
        hash: shortHash(piece.text),
        page: note.source?.page,
        table: note.source?.table,
      });
      seq += 1;
    }
  }
  return chunks;
}

/** 长文本切分：先按段落，超长段落再按行；返回带行数的片段。 */
function splitLong(text: string): Array<{ text: string; lines: number }> {
  const paragraphs = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const out: Array<{ text: string; lines: number }> = [];
  let buffer: string[] = [];
  let bufferLines = 0;

  const flush = () => {
    if (buffer.length === 0) return;
    const joined = buffer.join("\n\n");
    out.push({ text: joined, lines: bufferLines });
    buffer = [];
    bufferLines = 0;
  };

  for (const paragraph of paragraphs) {
    const lines = paragraph.split("\n");
    if (paragraph.length > MAX_CHUNK_CHARS) {
      flush();
      out.push(...splitByLines(lines));
      continue;
    }
    const projected = buffer.length ? buffer.join("\n\n").length + paragraph.length + 2 : paragraph.length;
    if (projected > MAX_CHUNK_CHARS) flush();
    buffer.push(paragraph);
    bufferLines += lines.length;
  }
  flush();
  if (out.length === 0 && text.trim()) out.push({ text: text.trim(), lines: text.split("\n").length });
  return out;
}

/** 超长段落按行切，相邻片段带重叠字符。 */
function splitByLines(lines: string[]): Array<{ text: string; lines: number }> {
  const out: Array<{ text: string; lines: number }> = [];
  let buffer: string[] = [];
  let bufferLen = 0;
  for (const line of lines) {
    if (bufferLen + line.length > MAX_CHUNK_CHARS && buffer.length > 0) {
      out.push({ text: buffer.join("\n"), lines: buffer.length });
      // 用尾部字符做重叠。
      const tail = buffer.join("\n").slice(-CHUNK_OVERLAP_CHARS);
      buffer = tail ? [tail, line] : [line];
      bufferLen = buffer.join("\n").length;
      continue;
    }
    buffer.push(line);
    bufferLen += line.length + 1;
  }
  if (buffer.length) out.push({ text: buffer.join("\n"), lines: buffer.length });
  return out;
}
