/**
 * DOCX 受限段落编辑（20261206 OF-3）。
 *
 * 只改正文里「纯文字段落」的文字：保留段落属性 `<w:pPr>` 与首个 run 的
 * `<w:rPr>`，其余 OOXML 部件逐字节保留。含域、超链接、批注、脚注、图片、
 * 文本框、书签、修订或分页符的段落一律拒绝，避免静默丢格式。
 */
import { strFromU8, strToU8, zipSync } from "fflate";
import { readZipBounded, DEFAULT_ZIP_LIMITS, ZipGuardError } from "./zip-guard.js";

export interface DocxParagraphEdit {
  /** 正文中第 N 个顶级段落（与预览的 `paragraph` 字段一致，0 起）。 */
  paragraph: number;
  text: string;
}

export interface DocxParagraphChange {
  paragraph: number;
  before: string;
  after: string;
}

export interface DocxEditResult {
  bytes: Uint8Array;
  changes: DocxParagraphChange[];
}

export type DocxEditErrorCode = "invalid_docx" | "too_large" | "paragraph_not_found" | "unsupported_paragraph" | "invalid_text";

export class DocxEditError extends Error {
  constructor(readonly code: DocxEditErrorCode, message: string) {
    super(message);
    this.name = "DocxEditError";
  }
}

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_EDITS = 100;
const MAX_TEXT = 20_000;

/** 编辑会丢失格式或引用的段落内容：一律拒绝。 */
const REFUSED = [
  "<w:hyperlink",
  "<w:fldSimple",
  "<w:fldChar",
  "<w:instrText",
  "<w:ins ",
  "<w:del ",
  "<w:drawing",
  "<w:pict",
  "<w:object",
  "<w:sdt",
  "<w:bookmark",
  "<w:commentReference",
  "<w:commentRangeStart",
  "<w:commentRangeEnd",
  "<w:footnoteReference",
  "<w:endnoteReference",
  "<w:txbxContent",
];

const decodeXml = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

interface ParagraphRange {
  index: number;
  /** 整个 `<w:p…>…</w:p>` 的区间。 */
  start: number;
  end: number;
  open: string;
  inner: string;
  selfClosing: boolean;
}

/**
 * 正文里的顶级段落（不含表格、内容控件和文本框里的段落），按文档顺序编号。
 * 索引口径与 `previewDocx` 的 `paragraph` 字段一致。
 */
export function topLevelParagraphs(xml: string): ParagraphRange[] {
  const bodyOpen = /<w:body\b[^>]*>/.exec(xml);
  const bodyStart = bodyOpen ? bodyOpen.index + bodyOpen[0].length : 0;
  const bodyClose = xml.lastIndexOf("</w:body>");
  const limit = bodyClose > bodyStart ? bodyClose : xml.length;
  const out: ParagraphRange[] = [];
  let tables = 0;
  let controls = 0;
  const tag = /<(\/?)([A-Za-z][\w:.-]*)([^>]*?)(\/?)>/g;
  tag.lastIndex = bodyStart;
  let match: RegExpExecArray | null;
  while ((match = tag.exec(xml)) !== null && match.index < limit) {
    const closing = match[1] === "/";
    const name = match[2];
    const selfClosing = match[4] === "/";
    if (name === "w:tbl") {
      if (closing) tables -= 1;
      else if (!selfClosing) tables += 1;
      continue;
    }
    if (name === "w:sdt") {
      if (closing) controls -= 1;
      else if (!selfClosing) controls += 1;
      continue;
    }
    if (name !== "w:p" || closing) continue;
    const open = match[0];
    const start = match.index;
    if (selfClosing) {
      if (tables === 0 && controls === 0) out.push({ index: out.length, start, end: tag.lastIndex, open, inner: "", selfClosing: true });
      continue;
    }
    // 段落可能嵌套（文本框里还有 <w:p>），按嵌套深度找真正的结束标签。
    let depth = 1;
    let close = -1;
    const inner = /<(\/?)w:p\b[^>]*?(\/?)>/g;
    inner.lastIndex = tag.lastIndex;
    let innerMatch: RegExpExecArray | null;
    while ((innerMatch = inner.exec(xml)) !== null) {
      if (innerMatch[1] === "/") depth -= 1;
      else if (innerMatch[2] !== "/") depth += 1;
      if (depth === 0) {
        close = innerMatch.index;
        break;
      }
    }
    if (close < 0) break;
    if (tables === 0 && controls === 0) {
      out.push({ index: out.length, start, end: close + 6, open, inner: xml.slice(tag.lastIndex, close), selfClosing: false });
    }
    // 段落内不会再有顶级段落；整体跳过，避免文本框里的 <w:p> 打乱计数。
    tag.lastIndex = close + 6;
  }
  return out;
}

/** 段落可见文字（与预览一致：`<w:br>` 记为换行）。 */
function paragraphText(inner: string): string {
  return decodeXml(inner.replace(/<w:br\b[^>]*\/>/g, "\n").replace(/<[^>]+>/g, ""));
}

/** 拒绝会丢格式的段落：返回原因，可编辑时返回 null。 */
function refusedReason(inner: string): string | null {
  for (const marker of REFUSED) {
    if (inner.includes(marker)) return "该段落含域、链接、批注、图片、文本框、书签或修订，暂不支持编辑";
  }
  if (/<w:br\b[^>]*w:type="page"/.test(inner)) return "该段落含分页符，暂不支持编辑";
  return null;
}

/** 用一个新 run 替换段落内容：保留 `<w:pPr>` 与首个 run 的 `<w:rPr>`。 */
function rewriteParagraph(inner: string, text: string): string {
  const pPr = /^\s*(<w:pPr>[\s\S]*?<\/w:pPr>)/.exec(inner)?.[1] ?? "";
  const firstRun = /<w:r\b[^>]*>/.exec(inner);
  let rPr = "";
  if (firstRun) {
    const after = inner.slice(firstRun.index + firstRun[0].length);
    rPr = /^\s*(<w:rPr>[\s\S]*?<\/w:rPr>)/.exec(after)?.[1] ?? "";
  }
  const content = text
    .split("\n")
    .map((line, index) => `${index ? "<w:br/>" : ""}<w:t xml:space="preserve">${escapeXml(line)}</w:t>`)
    .join("");
  return `${pPr}<w:r>${rPr}${content}</w:r>`;
}

/** 只改指定段落的文字；未指定的段落与所有其它部件保持原样。 */
export function applyDocxParagraphEdits(bytes: Uint8Array, edits: DocxParagraphEdit[]): DocxEditResult {
  if (bytes.length > MAX_BYTES) throw new DocxEditError("too_large", "文件超过 64 MB，暂不支持编辑");
  if (!edits.length) throw new DocxEditError("invalid_text", "没有要修改的段落");
  if (edits.length > MAX_EDITS) throw new DocxEditError("invalid_text", `一次最多修改 ${MAX_EDITS} 个段落`);
  const seen = new Set<number>();
  for (const edit of edits) {
    if (!Number.isInteger(edit.paragraph) || edit.paragraph < 0) throw new DocxEditError("paragraph_not_found", "段落序号不合法");
    if (typeof edit.text !== "string" || edit.text.length > MAX_TEXT) throw new DocxEditError("invalid_text", `段落文字最多 ${MAX_TEXT} 字`);
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(edit.text)) throw new DocxEditError("invalid_text", "段落文字含不支持的控制字符");
    if (seen.has(edit.paragraph)) throw new DocxEditError("invalid_text", `段落 ${edit.paragraph} 重复出现`);
    seen.add(edit.paragraph);
  }

  let files: Record<string, Uint8Array>;
  try {
    const bounded = readZipBounded(bytes, DEFAULT_ZIP_LIMITS);
    files = bounded.files;
    if (bounded.skipped.includes("word/document.xml")) throw new DocxEditError("too_large", "正文部件超过解包上限");
  } catch (error) {
    if (error instanceof DocxEditError) throw error;
    if (error instanceof ZipGuardError) throw new DocxEditError(error.code === "too_large" ? "too_large" : "invalid_docx", error.message);
    throw new DocxEditError("invalid_docx", "不是有效的 DOCX 文件");
  }
  const part = files["word/document.xml"];
  if (!part) throw new DocxEditError("invalid_docx", "不是有效的 DOCX 文件（缺少 word/document.xml）");
  const xml = strFromU8(part);
  const paragraphs = topLevelParagraphs(xml);
  const picked = edits.map((edit) => {
    const range = paragraphs[edit.paragraph];
    if (!range) throw new DocxEditError("paragraph_not_found", `找不到第 ${edit.paragraph} 个段落`);
    const reason = range.selfClosing ? null : refusedReason(range.inner);
    if (reason) throw new DocxEditError("unsupported_paragraph", `段落 ${edit.paragraph}：${reason}`);
    return { edit, range };
  });

  const changes: DocxParagraphChange[] = picked.map(({ edit, range }) => ({
    paragraph: edit.paragraph,
    before: range.selfClosing ? "" : paragraphText(range.inner),
    after: edit.text,
  }));
  // 从后往前替换，前面的偏移量不受影响。
  let next = xml;
  for (const { edit, range } of [...picked].sort((a, b) => b.range.start - a.range.start)) {
    const open = range.selfClosing ? range.open.replace(/\/>$/, ">") : range.open;
    next = next.slice(0, range.start) + open + rewriteParagraph(range.selfClosing ? "" : range.inner, edit.text) + "</w:p>" + next.slice(range.end);
  }
  if (next !== xml) files["word/document.xml"] = strToU8(next);
  return { bytes: zipSync(files, { level: 6 }), changes };
}
