/**
 * DOCX 内置预览（20261206 OF-3）—— 只读的格式适配器。
 *
 * 输入 DOCX 字节，输出一份结构化文档（标题、段落、列表、表格、图片、分页）。
 * 不写文件、不改包：ZIP 里的每个部件都原样保留，预览只读出需要的那几份。
 * 完全离线：图片以 data URI 内联，不发任何网络请求。
 */
import { createHash } from "node:crypto";
import type { DocxBlock, DocxCell, DocxPreview, DocxRun } from "@openbuddy/protocol/office-preview";
import { readZipBounded, DEFAULT_ZIP_LIMITS, type ZipLimits } from "./zip-guard.js";
import { attr, childrenNamed, findDescendant, firstChild, parseXml, textOf, type XmlElement } from "./xml.js";
import {
  headingLevel,
  isQuoteStyle,
  isTitleStyle,
  parseCoreTitle,
  parseNumbering,
  parseRels,
  parseStyles,
  resolvePartPath,
  type DocxNumbering,
  type DocxRel,
  type DocxStyle,
} from "./docx-parts.js";

export type DocxPreviewCode = "invalid_docx" | "timeout" | "too_complex";

export class DocxPreviewError extends Error {
  constructor(readonly code: DocxPreviewCode, message: string) {
    super(message);
    this.name = "DocxPreviewError";
  }
}

export interface DocxPreviewOptions {
  /** ZIP 解包上限（防 ZIP bomb）。 */
  limits?: ZipLimits;
  /** 最大块数（超出即截断）。 */
  maxBlocks?: number;
  /** 最大图片数。 */
  maxImages?: number;
  /** 图片总字节上限。 */
  maxImageBytes?: number;
  /** 处理时限（毫秒）。 */
  deadlineMs?: number;
}

const DEFAULTS = {
  maxBlocks: 4000,
  maxImages: 200,
  maxImageBytes: 12 * 1024 * 1024,
  deadlineMs: 5000,
};

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  webp: "image/webp",
};

interface Context {
  files: Record<string, Uint8Array>;
  styles: Map<string, DocxStyle>;
  numbering: DocxNumbering;
  rels: Map<string, DocxRel>;
  warnings: string[];
  images: number;
  imageBytes: number;
  blocks: number;
  /** 正文顶级段落计数（与 docx-edit 的段落序号一致）。 */
  paragraph: number;
  truncated: boolean;
  deadline: number;
  maxBlocks: number;
  maxImages: number;
  maxImageBytes: number;
}

const text = (files: Record<string, Uint8Array>, path: string): string | undefined => {
  const bytes = files[path];
  return bytes ? new TextDecoder("utf-8").decode(bytes) : undefined;
};

/** 解析 DOCX 字节，产出预览模型。 */
export function previewDocx(bytes: Uint8Array, options: DocxPreviewOptions = {}): DocxPreview {
  const started = Date.now();
  const limits = options.limits ?? DEFAULT_ZIP_LIMITS;
  const { files, skipped } = readZipBounded(bytes, limits);
  const documentXml = text(files, "word/document.xml");
  if (!documentXml) throw new DocxPreviewError("invalid_docx", "不是有效的 DOCX 文件（缺少 word/document.xml）");
  let root: XmlElement;
  try {
    root = parseXml(documentXml);
  } catch (error) {
    throw new DocxPreviewError("invalid_docx", `DOCX 结构无法解析：${error instanceof Error ? error.message : "未知错误"}`);
  }
  const body = firstChild(root, "w:body");
  if (!body) throw new DocxPreviewError("invalid_docx", "DOCX 缺少正文");

  const ctx: Context = {
    files,
    styles: parseStyles(text(files, "word/styles.xml")),
    numbering: parseNumbering(text(files, "word/numbering.xml")),
    rels: parseRels(text(files, "word/_rels/document.xml.rels")),
    warnings: [],
    images: 0,
    imageBytes: 0,
    blocks: 0,
    paragraph: 0,
    truncated: false,
    deadline: started + (options.deadlineMs ?? DEFAULTS.deadlineMs),
    maxBlocks: options.maxBlocks ?? DEFAULTS.maxBlocks,
    maxImages: options.maxImages ?? DEFAULTS.maxImages,
    maxImageBytes: options.maxImageBytes ?? DEFAULTS.maxImageBytes,
  };
  if (skipped.length) {
    ctx.truncated = true;
    ctx.warnings.push(`${skipped.length} 个部件因体积上限未解包`);
  }
  for (const part of ["word/comments.xml", "word/footnotes.xml", "word/endnotes.xml"]) {
    if (files[part]) ctx.warnings.push(`文档含${part.includes("comments") ? "批注" : part.includes("foot") ? "脚注" : "尾注"}，预览未展开`);
  }
  if (Object.keys(files).some((name) => name.endsWith(".bin"))) ctx.warnings.push("文档含宏或嵌入对象，预览未展开");

  const blocks = collectBlocks(body, ctx, true);
  return {
    title: parseCoreTitle(text(files, "docProps/core.xml")),
    blocks,
    text: blockText(blocks),
    meta: {
      partCount: Object.keys(files).length,
      imageCount: ctx.images,
      truncated: ctx.truncated,
      warnings: ctx.warnings,
      hash: createHash("sha256").update(bytes).digest("hex"),
    },
  };
}

/** 收集一个容器（正文、单元格、修订块）里的块。只有正文的段落参与受限编辑编号。 */
function collectBlocks(container: XmlElement, ctx: Context, indexed = false): DocxBlock[] {
  const out: DocxBlock[] = [];
  for (const child of container.children) {
    if (Date.now() > ctx.deadline) throw new DocxPreviewError("timeout", "文档过大，预览超时");
    if (child.name === "w:p") {
      out.push(...paragraphBlocks(child, ctx, indexed ? ctx.paragraph++ : undefined));
    } else if (child.name === "w:tbl") {
      out.push(tableBlock(child, ctx));
    } else if (child.name === "w:sdt") {
      const content = firstChild(child, "w:sdtContent");
      if (content) out.push(...collectBlocks(content, ctx, false));
    } else if (child.name === "w:sectPr") {
      if (attr(firstChild(child, "w:type"), "w:val") === "nextPage") out.push({ kind: "pagebreak" });
    }
  }
  return out;
}

/** 段落里含这些结构时，替换文字会丢格式或引用（与 docx-edit 的拒绝规则一致）。 */
const EDIT_COMPLEX = [
  "w:hyperlink", "w:fldSimple", "w:fldChar", "w:instrText", "w:ins", "w:del", "w:drawing", "w:pict", "w:object",
  "w:sdt", "w:bookmarkStart", "w:bookmarkEnd", "w:commentReference", "w:commentRangeStart", "w:commentRangeEnd",
  "w:footnoteReference", "w:endnoteReference", "w:txbxContent",
];

/** 段落 → 标题 / 段落 / 引用（列表信息挂在段落上）。 */
function paragraphBlocks(paragraph: XmlElement, ctx: Context, paragraphIndex?: number): DocxBlock[] {
  const pPr = firstChild(paragraph, "w:pPr");
  const styleId = attr(firstChild(pPr, "w:pStyle"), "w:val");
  const pieces = paragraphPieces(paragraph, ctx);
  if (!pieces.length) return [];

  const makeBlock = (runs: DocxRun[]): DocxBlock | undefined => {
    if (!runs.length) return undefined;
    const level = headingLevel(styleId, ctx.styles);
    const title = isTitleStyle(styleId, ctx.styles);
    const block: DocxBlock = title
      ? { kind: "heading", level: 1, runs, title: true }
      : level
        ? { kind: "heading", level, runs }
        : isQuoteStyle(styleId, ctx.styles)
          ? { kind: "quote", runs }
          : { kind: "paragraph", runs };
    if (block.kind === "paragraph") {
      const align = attr(firstChild(pPr, "w:jc"), "w:val");
      if (align === "center" || align === "right" || align === "both" || align === "left") {
        block.align = align === "both" ? "justify" : align;
      }
      const numId = attr(firstChild(firstChild(pPr, "w:numPr"), "w:numId"), "w:val");
      if (numId) {
        const ilvl = Number(attr(firstChild(firstChild(pPr, "w:numPr"), "w:ilvl"), "w:val") ?? "0");
        block.list = { ordered: ctx.numbering.ordered.get(numId) ?? true, level: Number.isFinite(ilvl) ? ilvl : 0 };
      }
    }
    ctx.blocks += 1;
    if (ctx.blocks > ctx.maxBlocks) {
      ctx.truncated = true;
      return undefined;
    }
    return block;
  };

  // 保持段落内顺序：文字成段，分页与图片各占一块。
  const out: DocxBlock[] = [];
  let runs: DocxRun[] = [];
  const flush = () => {
    const block = makeBlock(runs);
    runs = [];
    if (block) out.push(block);
  };
  for (const piece of pieces) {
    if (piece.run) {
      runs.push(piece.run);
      continue;
    }
    flush();
    if (piece.pageBreak) out.push({ kind: "pagebreak" });
    if (piece.image) out.push(piece.image);
  }
  flush();
  // 只有「一个纯文字块」的段落可以受限编辑；分页/图片/域/链接等保持只读。
  if (paragraphIndex !== undefined && out.length === 1) {
    const only = out[0];
    const textKind = only.kind === "heading" || only.kind === "paragraph" || only.kind === "quote";
    const pageBreak = childrenNamed(paragraph, "w:r").some((run) => childrenNamed(run, "w:br").some((br) => attr(br, "w:type") === "page"));
    if (textKind && !pageBreak && !EDIT_COMPLEX.some((name) => findDescendant(paragraph, name))) only.paragraph = paragraphIndex;
  }
  return out;
}

interface Piece {
  run?: DocxRun;
  pageBreak?: boolean;
  image?: DocxBlock;
}

/** 段落内容 → 行内片段（文字、分页、图片）。 */
function paragraphPieces(container: XmlElement, ctx: Context): Piece[] {
  const pieces: Piece[] = [];
  for (const child of container.children) {
    if (child.name === "w:r") {
      pieces.push(...runPieces(child, undefined, ctx));
    } else if (child.name === "w:hyperlink") {
      const rel = ctx.rels.get(attr(child, "r:id") ?? "");
      const link = rel?.external && /^(https?:|mailto:)/i.test(rel.target) ? rel.target : undefined;
      for (const run of childrenNamed(child, "w:r")) pieces.push(...runPieces(run, link, ctx));
    } else if (child.name === "w:ins") {
      if (!ctx.warnings.includes("包含修订记录（已按插入后的文本显示）")) ctx.warnings.push("包含修订记录（已按插入后的文本显示）");
      for (const run of childrenNamed(child, "w:r")) pieces.push(...runPieces(run, undefined, ctx));
    } else if (child.name === "w:del") {
      if (!ctx.warnings.includes("包含修订记录（删除内容以删除线显示）")) ctx.warnings.push("包含修订记录（删除内容以删除线显示）");
      for (const run of childrenNamed(child, "w:r")) pieces.push(...runPieces(run, undefined, ctx, true));
    } else if (child.name === "w:fldSimple") {
      if (!ctx.warnings.includes("包含域代码（按结果文本显示）")) ctx.warnings.push("包含域代码（按结果文本显示）");
      for (const run of childrenNamed(child, "w:r")) pieces.push(...runPieces(run, undefined, ctx));
    } else if (child.name === "w:sdt") {
      const content = firstChild(child, "w:sdtContent");
      if (content) pieces.push(...paragraphPieces(content, ctx));
    }
  }
  return pieces;
}

/** 一个 `w:r` → 行内片段。 */
function runPieces(run: XmlElement, link: string | undefined, ctx: Context, strike = false): Piece[] {
  const pieces: Piece[] = [];
  const rPr = firstChild(run, "w:rPr");
  const base: DocxRun = {
    text: "",
    bold: !!firstChild(rPr, "w:b"),
    italic: !!firstChild(rPr, "w:i"),
    underline: !!firstChild(rPr, "w:u"),
    strike: strike || !!firstChild(rPr, "w:strike"),
  };
  const color = attr(firstChild(rPr, "w:color"), "w:val");
  if (color && /^[0-9a-fA-F]{6}$/.test(color)) base.color = color;
  const size = attr(firstChild(rPr, "w:sz"), "w:val");
  if (size && /^\d+$/.test(size)) base.fontSize = Number(size);
  if (link) base.link = link;

  let buffer = "";
  const flush = () => {
    if (!buffer) return;
    pieces.push({ run: { ...base, text: buffer } });
    buffer = "";
  };
  for (const child of run.children) {
    if (child.name === "w:t") {
      buffer += textOf(child);
    } else if (child.name === "w:tab") {
      buffer += "\t";
    } else if (child.name === "w:noBreakHyphen") {
      buffer += "-";
    } else if (child.name === "w:br") {
      if (attr(child, "w:type") === "page") {
        flush();
        pieces.push({ pageBreak: true });
      } else {
        buffer += "\n";
      }
    } else if (child.name === "w:drawing" || child.name === "w:pict") {
      flush();
      const image = imageBlock(child, ctx);
      if (image) pieces.push({ image });
    }
  }
  flush();
  return pieces;
}

/** 图片：DrawingML / VML → data URI（离线内联）。 */
function imageBlock(node: XmlElement, ctx: Context): DocxBlock | undefined {
  const blip = findDescendant(node, "a:blip") ?? findDescendant(node, "v:imagedata");
  const relId = attr(blip, "r:embed") ?? attr(blip, "r:id");
  const rel = relId ? ctx.rels.get(relId) : undefined;
  if (!rel || rel.external) {
    if (!ctx.warnings.includes("有图片引用外部地址，预览未加载")) ctx.warnings.push("有图片引用外部地址，预览未加载");
    return undefined;
  }
  const path = resolvePartPath(rel.target);
  const bytes = ctx.files[path];
  if (!bytes) {
    if (!ctx.warnings.includes("有图片部件缺失，预览未加载")) ctx.warnings.push("有图片部件缺失，预览未加载");
    return undefined;
  }
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const mime = IMAGE_MIME[ext];
  if (!mime) {
    if (!ctx.warnings.includes(`有 ${ext || "未知"} 格式的图片，预览未加载`)) ctx.warnings.push(`有 ${ext || "未知"} 格式的图片，预览未加载`);
    return undefined;
  }
  if (ctx.images >= ctx.maxImages) {
    ctx.truncated = true;
    if (!ctx.warnings.includes("图片数量超限，部分图片未显示")) ctx.warnings.push("图片数量超限，部分图片未显示");
    return undefined;
  }
  if (ctx.imageBytes + bytes.length > ctx.maxImageBytes) {
    ctx.truncated = true;
    if (!ctx.warnings.includes("图片体积超限，部分图片未显示")) ctx.warnings.push("图片体积超限，部分图片未显示");
    return undefined;
  }
  ctx.images += 1;
  ctx.imageBytes += bytes.length;
  const extent = findDescendant(node, "wp:extent");
  const cx = Number(attr(extent, "cx") ?? 0);
  const cy = Number(attr(extent, "cy") ?? 0);
  const docPr = findDescendant(node, "wp:docPr");
  const alt = attr(docPr, "descr") ?? attr(docPr, "name");
  const block: DocxBlock = {
    kind: "image",
    src: `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`,
  };
  if (cx > 0) block.width = Math.round(cx / 9525);
  if (cy > 0) block.height = Math.round(cy / 9525);
  if (alt) block.alt = alt;
  return block;
}

/** 表格 → 行 × 单元格（合并单元格已折算）。 */
function tableBlock(table: XmlElement, ctx: Context): DocxBlock {
  const grid = childrenNamed(firstChild(table, "w:tblGrid"), "w:gridCol")
    .map((col) => Number(attr(col, "w:w") ?? 0))
    .filter((width) => Number.isFinite(width) && width > 0);
  const rows: DocxCell[][] = [];
  const starts: number[][] = [];
  for (const tr of childrenNamed(table, "w:tr")) {
    const header = !!firstChild(firstChild(tr, "w:trPr"), "w:tblHeader");
    const cells: DocxCell[] = [];
    const rowStarts: number[] = [];
    let column = 0;
    for (const tc of childrenNamed(tr, "w:tc")) {
      const tcPr = firstChild(tc, "w:tcPr");
      const span = Number(attr(firstChild(tcPr, "w:gridSpan"), "w:val") ?? "1");
      const colspan = Number.isFinite(span) && span > 1 ? span : 1;
      const merge = firstChild(tcPr, "w:vMerge");
      const mergeValue = merge ? attr(merge, "w:val") ?? "continue" : undefined;
      if (mergeValue === "continue") {
        const previous = rows[rows.length - 1];
        const index = previous ? starts[starts.length - 1].indexOf(column) : -1;
        if (previous && index >= 0) previous[index].rowspan = (previous[index].rowspan ?? 1) + 1;
        column += colspan;
        continue;
      }
      const cell: DocxCell = { blocks: collectBlocks(tc, ctx) };
      if (colspan > 1) cell.colspan = colspan;
      if (header) cell.header = true;
      const fill = attr(firstChild(tcPr, "w:shd"), "w:fill");
      if (fill && /^[0-9a-fA-F]{6}$/.test(fill)) cell.background = fill;
      cells.push(cell);
      rowStarts.push(column);
      column += colspan;
    }
    rows.push(cells);
    starts.push(rowStarts);
  }
  ctx.blocks += 1;
  const block: DocxBlock = { kind: "table", rows };
  if (grid.length) block.widths = grid;
  return block;
}

/** 块 → 纯文本（复制与搜索用）。 */
export function blockText(blocks: DocxBlock[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.kind === "paragraph" || block.kind === "heading" || block.kind === "quote") {
      parts.push(block.runs.map((run) => run.text).join(""));
    } else if (block.kind === "table") {
      parts.push(
        block.rows
          .map((row) => row.map((cell) => blockText(cell.blocks).replace(/\n+/g, " ")).join("\t"))
          .join("\n"),
      );
    } else if (block.kind === "image") {
      parts.push("[图片]");
    }
  }
  return parts.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
