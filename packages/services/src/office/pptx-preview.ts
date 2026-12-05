/**
 * PPTX 内置结构预览（20261206 OF-4）—— 只读的格式适配器。
 *
 * 外部 PPTX 没有 `.deck.json` 版式源。这里离线读取幻灯片结构：标题、正文层级、
 * 演讲者备注、主题色与页面尺寸，按结构渲染；不做像素级还原。图片 / 图表 / 表格
 * 只计数，并如实提示「结构预览未渲染」，避免假装高保真。
 */
import { createHash } from "node:crypto";
import type { PptxParagraph, PptxPreview, PptxSlide, PptxTheme } from "@openbuddy/protocol/office-preview";
import { readZipBounded, DEFAULT_ZIP_LIMITS, ZipGuardError, type ZipLimits } from "./zip-guard.js";
import { attr, childrenNamed, findDescendant, firstChild, parseXml, textOf, type XmlElement } from "./xml.js";
import { parseCoreTitle, parseRels, type DocxRel } from "./docx-parts.js";
import { readPptxTheme } from "./theme-read.js";

export type PptxPreviewCode = "invalid_pptx" | "too_large" | "timeout" | "too_complex";

export class PptxPreviewError extends Error {
  constructor(readonly code: PptxPreviewCode, message: string) {
    super(message);
    this.name = "PptxPreviewError";
  }
}

export interface PptxPreviewOptions {
  limits?: ZipLimits;
  /** 最大页数（超出即截断）。 */
  maxSlides?: number;
  /** 单页最大段落数。 */
  maxParagraphs?: number;
  /** 处理时限（毫秒）。 */
  deadlineMs?: number;
}

const DEFAULTS = { maxSlides: 300, maxParagraphs: 400, deadlineMs: 5000 };
/** 16:9 默认尺寸（EMU），缺少 `p:sldSz` 时使用。 */
const DEFAULT_SIZE = { width: 12_192_000, height: 6_858_000 };
const TITLE_TYPES = new Set(["title", "ctrTitle"]);
const SKIP_PLACEHOLDERS = new Set(["sldNum", "hdr", "ftr", "dt"]);
/** 纯页码段（如「02」「12」）在结构预览里没有意义，跳过。 */
const PAGE_NUMBER = /^\d{1,3}$/;

interface ShapeText {
  phType?: string;
  name: string;
  paragraphs: PptxParagraph[];
  /** 形状里出现过最大的字号（百分之一磅），用于无占位符时猜标题。 */
  maxSize: number;
}

const text = (files: Record<string, Uint8Array>, path: string): string | undefined => {
  const bytes = files[path];
  return bytes ? new TextDecoder("utf-8").decode(bytes) : undefined;
};

/** 包内部件路径：把相对目标按所在目录归一化（处理 `../notesSlides/...`）。 */
function resolvePartPath(baseDir: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const out: string[] = [];
  for (const part of `${baseDir}/${target}`.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

function slideNumber(path: string): number {
  const match = /slide(\d+)\.xml$/.exec(path);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

/** 解析 PPTX 字节，产出结构预览。 */
export function previewPptx(bytes: Uint8Array, options: PptxPreviewOptions = {}): PptxPreview {
  const started = Date.now();
  let archive: { files: Record<string, Uint8Array>; skipped: string[] };
  try {
    archive = readZipBounded(bytes, options.limits ?? DEFAULT_ZIP_LIMITS);
  } catch (error) {
    if (error instanceof ZipGuardError && error.code === "too_large") {
      throw new PptxPreviewError("too_large", error.message);
    }
    throw new PptxPreviewError("invalid_pptx", error instanceof Error ? error.message : "不是有效的 PPTX 文件");
  }
  const { files, skipped } = archive;
  const presentationXml = text(files, "ppt/presentation.xml");
  if (!presentationXml) throw new PptxPreviewError("invalid_pptx", "不是有效的 PPTX 文件（缺少 ppt/presentation.xml）");

  let presentation: XmlElement;
  try {
    presentation = parseXml(presentationXml);
  } catch (error) {
    throw new PptxPreviewError("invalid_pptx", `PPTX 结构无法解析：${error instanceof Error ? error.message : "未知错误"}`);
  }

  const warnings: string[] = [];
  if (skipped.length) warnings.push(`${skipped.length} 个部件因体积上限未解包`);
  const deadline = started + (options.deadlineMs ?? DEFAULTS.deadlineMs);
  const maxSlides = options.maxSlides ?? DEFAULTS.maxSlides;
  const maxParagraphs = options.maxParagraphs ?? DEFAULTS.maxParagraphs;

  const presRels = parseRels(text(files, "ppt/_rels/presentation.xml.rels"));
  const order = slideOrder(presentation, presRels, files);
  let truncated = false;
  const slides: PptxSlide[] = [];
  for (const path of order) {
    if (Date.now() > deadline) throw new PptxPreviewError("timeout", "演示文稿过大，预览超时");
    if (slides.length >= maxSlides) {
      truncated = true;
      warnings.push(`幻灯片超过 ${maxSlides} 页，只显示前 ${maxSlides} 页`);
      break;
    }
    const xml = text(files, path);
    if (!xml) {
      warnings.push(`缺少 ${path}，已跳过`);
      continue;
    }
    let root: XmlElement;
    try {
      root = parseXml(xml);
    } catch {
      warnings.push(`${path} 结构无法解析，已跳过`);
      continue;
    }
    slides.push(readSlide(root, path, slides.length + 1, files, maxParagraphs, deadline));
  }

  const size = slideSize(presentation);
  const theme = readTheme(text(files, "ppt/theme/theme1.xml"));
  if (!theme.accent1 && !theme.accent2) warnings.push("未读到主题配色，使用默认配色");
  const images = slides.reduce((sum, slide) => sum + slide.images, 0);
  const charts = slides.reduce((sum, slide) => sum + slide.charts, 0);
  const tables = slides.reduce((sum, slide) => sum + slide.tables, 0);
  if (images > 0) warnings.push(`含 ${images} 张图片，结构预览只显示文字`);
  if (charts > 0) warnings.push(`含 ${charts} 个图表，结构预览以占位显示`);
  if (tables > 0) warnings.push(`含 ${tables} 张表格，已按文本展开`);
  if (!slides.length) warnings.push("这份演示文稿没有可显示的幻灯片");

  return {
    title: parseCoreTitle(text(files, "docProps/core.xml")),
    slides,
    theme,
    text: previewText(slides),
    meta: {
      partCount: Object.keys(files).length,
      slideCount: slides.length,
      truncated,
      warnings,
      hash: createHash("sha256").update(bytes).digest("hex"),
      width: size.width,
      height: size.height,
    },
  };
}

/** 按 `p:sldIdLst` 的放映顺序取幻灯片路径；关系缺失时按文件名数字回退。 */
function slideOrder(
  presentation: XmlElement,
  rels: Map<string, DocxRel>,
  files: Record<string, Uint8Array>,
): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const list = findDescendant(presentation, "p:sldIdLst");
  for (const id of childrenNamed(list, "p:sldId")) {
    const relId = attr(id, "r:id");
    const rel = relId ? rels.get(relId) : undefined;
    if (!rel || rel.external) continue;
    const path = resolvePartPath("ppt", rel.target);
    if (!seen.has(path)) {
      seen.add(path);
      ordered.push(path);
    }
  }
  if (ordered.length) return ordered;
  return Object.keys(files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => slideNumber(a) - slideNumber(b));
}

function slideSize(presentation: XmlElement): { width: number; height: number } {
  const sz = findDescendant(presentation, "p:sldSz");
  const width = Number(attr(sz, "cx") ?? 0);
  const height = Number(attr(sz, "cy") ?? 0);
  return {
    width: Number.isFinite(width) && width > 0 ? width : DEFAULT_SIZE.width,
    height: Number.isFinite(height) && height > 0 ? height : DEFAULT_SIZE.height,
  };
}

function readTheme(themeXml: string | undefined): PptxTheme {
  const read = readPptxTheme(themeXml);
  return {
    background: read.scheme.lt1,
    text: read.scheme.dk1,
    accent1: read.scheme.accent1,
    accent2: read.scheme.accent2,
    accent3: read.scheme.accent3,
    accent4: read.scheme.accent4,
    accent5: read.scheme.accent5,
    accent6: read.scheme.accent6,
    majorFont: read.fonts.major,
    minorFont: read.fonts.minor,
  };
}

/** 一页幻灯片 → 标题 + 正文 + 备注 + 媒体计数。 */
function readSlide(
  root: XmlElement,
  path: string,
  index: number,
  files: Record<string, Uint8Array>,
  maxParagraphs: number,
  deadline: number,
): PptxSlide {
  const shapes: ShapeText[] = [];
  const counters = { images: 0, charts: 0, tables: 0 };
  const tree = findDescendant(firstChild(root, "p:cSld"), "p:spTree");
  walkShapes(tree, shapes, counters, deadline);
  const { images, charts, tables } = counters;

  const titleShape = pickTitle(shapes);
  const title = titleShape ? titleShape.paragraphs.map((paragraph) => paragraph.text).join(" ").trim() : "";
  const paragraphs: PptxParagraph[] = [];
  for (const shape of shapes) {
    if (shape === titleShape) continue;
    for (const paragraph of shape.paragraphs) {
      if (PAGE_NUMBER.test(paragraph.text)) continue;
      if (paragraphs.length >= maxParagraphs) break;
      paragraphs.push(paragraph);
    }
    if (paragraphs.length >= maxParagraphs) break;
  }

  const notes = readNotes(path, files);
  const slide: PptxSlide = { index, title: title || `第 ${index} 页`, paragraphs, images, charts, tables };
  if (notes) slide.notes = notes;
  return slide;
}

/** 递归收集形状（组合 `p:grpSp` 里的形状也算）。 */
function walkShapes(
  node: XmlElement | undefined,
  shapes: ShapeText[],
  counters: { images: number; charts: number; tables: number },
  deadline: number,
): void {
  if (!node) return;
  for (const child of node.children) {
    if (Date.now() > deadline) throw new PptxPreviewError("timeout", "演示文稿过大，预览超时");
    if (child.name === "p:sp") {
      const shape = readShape(child);
      if (shape.paragraphs.length) shapes.push(shape);
    } else if (child.name === "p:pic") {
      counters.images += 1;
    } else if (child.name === "p:graphicFrame") {
      const table = findDescendant(child, "a:tbl");
      if (table) {
        counters.tables += 1;
        shapes.push(tableShape(table));
      } else if (findDescendant(child, "c:chart") || findDescendant(child, "c:chartSpace")) {
        counters.charts += 1;
        shapes.push({ name: "chart", paragraphs: [{ text: "[图表]", level: 0, bullet: false }], maxSize: 0 });
      }
    } else if (child.name === "p:grpSp") {
      walkShapes(child, shapes, counters, deadline);
    }
  }
}

/** 标题：标题占位符优先；否则取字号最大的文本框；再否则取第一个文本框。 */
function pickTitle(shapes: ShapeText[]): ShapeText | undefined {
  const placeholder = shapes.find((shape) => shape.phType && TITLE_TYPES.has(shape.phType));
  if (placeholder) return placeholder;
  const sized = shapes.filter((shape) => shape.maxSize > 0);
  if (sized.length) return sized.reduce((best, shape) => (shape.maxSize > best.maxSize ? shape : best));
  // 表格 / 图表占位不是标题；没有可识别文字时返回 undefined，标题退化为「第 N 页」。
  return shapes.find((shape) => shape.name !== "table" && shape.name !== "chart");
}

function readShape(sp: XmlElement): ShapeText {
  const nv = firstChild(sp, "p:nvSpPr");
  const name = attr(findDescendant(nv, "p:cNvPr"), "name") ?? "";
  const ph = findDescendant(firstChild(nv, "p:nvPr"), "p:ph");
  const phType = attr(ph, "type");
  const body = firstChild(sp, "p:txBody");
  const paragraphs: PptxParagraph[] = [];
  let maxSize = 0;
  for (const p of childrenNamed(body, "a:p")) {
    const pPr = firstChild(p, "a:pPr");
    const lvl = Math.max(0, Number(attr(pPr, "lvl") ?? "0") || 0);
    for (const sz of pPr ? childrenNamed(pPr, "a:defRPr") : []) maxSize = Math.max(maxSize, Number(attr(sz, "sz") ?? "0") || 0);
    let buffer = "";
    for (const child of p.children) {
      if (child.name === "a:r" || child.name === "a:fld") {
        for (const rPr of childrenNamed(child, "a:rPr")) maxSize = Math.max(maxSize, Number(attr(rPr, "sz") ?? "0") || 0);
        buffer += textOf(child);
      } else if (child.name === "a:br") {
        buffer += "\n";
      }
    }
    const value = buffer.replace(/[ \t]+$/g, "").trim();
    if (!value) continue;
    const bullet = !firstChild(pPr, "a:buNone") && (!!firstChild(pPr, "a:buChar") || !!firstChild(pPr, "a:buAutoNum") || phType === "body" || phType === "obj");
    paragraphs.push({ text: value, level: lvl, bullet });
  }
  const shape: ShapeText = { name, paragraphs, maxSize };
  if (phType) shape.phType = phType;
  return shape;
}

/** 表格按行展开成段落（结构预览不画格子）。 */
function tableShape(table: XmlElement): ShapeText {
  const paragraphs: PptxParagraph[] = [];
  for (const tr of childrenNamed(table, "a:tr")) {
    const cells = childrenNamed(tr, "a:tc").map((tc) => textOf(firstChild(tc, "a:txBody")).replace(/\s+/g, " ").trim());
    const line = cells.filter(Boolean).join(" · ");
    if (line) paragraphs.push({ text: line, level: 0, bullet: false });
  }
  return { name: "table", paragraphs, maxSize: 0 };
}

/** 备注：读 `ppt/slides/_rels/slideN.xml.rels` 指向的 notesSlide，取正文占位符。 */
function readNotes(slidePath: string, files: Record<string, Uint8Array>): string | undefined {
  const relsPath = slidePath.replace(/slides\/([^/]+)$/, "slides/_rels/$1.rels");
  const rels = parseRels(text(files, relsPath));
  for (const rel of rels.values()) {
    if (rel.external || rel.type !== "notesSlide") continue;
    const target = resolvePartPath("ppt/slides", rel.target);
    const xml = text(files, target);
    if (!xml) continue;
    try {
      const root = parseXml(xml);
      const lines: string[] = [];
      for (const sp of descendants(root, "p:sp")) {
        const phType = attr(findDescendant(firstChild(sp, "p:nvSpPr"), "p:ph"), "type");
        if (phType && SKIP_PLACEHOLDERS.has(phType)) continue;
        if (phType && phType !== "body") continue;
        for (const p of childrenNamed(firstChild(sp, "p:txBody"), "a:p")) {
          const value = textOf(p).trim();
          if (value) lines.push(value);
        }
      }
      const notes = lines.join("\n").trim();
      if (notes) return notes;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** 所有同名后代（notesSlide 里可能有多层）。 */
function descendants(element: XmlElement, name: string): XmlElement[] {
  const out: XmlElement[] = [];
  for (const child of element.children) {
    if (child.name === name) out.push(child);
    out.push(...descendants(child, name));
  }
  return out;
}

function previewText(slides: PptxSlide[]): string {
  return slides
    .map((slide) => {
      const lines = [slide.title, ...slide.paragraphs.map((paragraph) => `${"  ".repeat(paragraph.level)}${paragraph.bullet ? "• " : ""}${paragraph.text}`)];
      if (slide.notes) lines.push(`备注：${slide.notes}`);
      return lines.join("\n");
    })
    .join("\n\n")
    .trim();
}
