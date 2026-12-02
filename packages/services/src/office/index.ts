/// <reference path="./officegen.d.ts" />
import fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { PassThrough } from "node:stream";
import officegen from "officegen";
import {
  type DiagramPlan, mermaidTable, stringOf,
} from "./diagram.js";
import { addAxisUnit, addReferenceLines, chartValueFormat, decorateChartXml, polishChartXml, prebuiltChart, radarChartXml, scatterChartXml, type ReferenceLine } from "./chart-xml.js";
import { NOTE_LABEL, type PageItem, type PlannedPage, planDeckPages } from "./pages.js";
import type { CardItem } from "./refine.js";
import {
  BADGE_H, BADGE_W, badgeFill, BODY_BOTTOM, BODY_PT, BODY_TOP, BODY_W, type Box, CARD_PAD, CARD_TITLE_PT, chartDecorations, chartSeriesColors, COLOR, COVER_METRIC_TOP, COVER_METRIC_W, COVER_METRIC_X, DIVIDER_H, FONT, FOOTER_H, FOOTER_Y,
  GAP, KICKER_H, KICKER_Y, lineHeight, MARGIN, navLayout, PAGE_NO_W, type Palette, POINT_NUM_W, type PptxTheme, SLIDE_H, SLIDE_W, splitMetricValue,
  titleLayout,
} from "./layout.js";

/**
 * 办公产物 (B2b): generate real Word / Excel / PowerPoint files through `officegen`
 * (Office Open XML, MIT). The builders are pure: they return bytes and never touch the disk;
 * the Pi tool owns path checks, checkpoints and artifact refresh.
 */

export type DocxBlock =
  | { type: "heading"; text: string; level?: 1 | 2 | 3 }
  | { type: "paragraph"; text: string }
  | { type: "bullets"; items: string[] }
  | { type: "table"; headers: string[]; rows: Array<Array<string | number>> };

export interface DocxSpec {
  title?: string;
  blocks: DocxBlock[];
}

export interface XlsxSheetSpec {
  name?: string;
  columns?: Array<string | number>;
  rows: Array<Array<string | number | null | undefined>>;
}

export interface XlsxSpec {
  sheets: XlsxSheetSpec[];
}

/**
 * Slide blocks mirror the UpUp `DeckSpec` (schemaVersion 1) so an industry-analysis deck can be passed
 * straight through; `bullets` stays supported for the original title+bullets slides.
 */
export const PPTX_CHART_TYPES = ["column", "line", "pie", "doughnut", "area", "radar", "scatter"] as const;
export type PptxChartType = (typeof PPTX_CHART_TYPES)[number];

export type PptxBlock =
  | { kind: "bullets"; items: string[] }
  | { kind: "paragraph"; text: string }
  | { kind: "table"; headers: string[]; rows: Array<Array<string | number>>; caption?: string; sourceId?: string }
  | {
      kind: "chart";
      chartType: PptxChartType;
      title: string;
      /** Category labels; radar: one per spoke; scatter: point labels, or the x values when numeric. */
      categories: string[];
      /** `x` is scatter only (x value per point); without it scatter uses numeric categories, else 1..n. */
      series: Array<{ name: string; values: number[]; x?: number[] }>;
      unit?: string;
      sourceId?: string;
      /** Figure caption printed under the chart (e.g. 「图 2-1 装机结构」); also used when figure numbering is on. */
      caption?: string;
      /** Target / industry-average reference lines drawn over a bar, line or area chart. */
      referenceLines?: ReferenceLine[];
      /** Scatter axis titles. */
      xTitle?: string;
      yTitle?: string;
    }
  | { kind: "kpi"; items: Array<{ label: string; value: string; delta?: string }>; sourceId?: string }
  | { kind: "image"; path: string; alt?: string }
  | { kind: "note"; text: string; tone: "assumption" | "inference" | "disclaimer" }
  | { kind: "mermaid"; source: string; caption?: string };

export type PptxLayout = "cover" | "section" | "content" | "comparison" | "table" | "chart" | "kpi";

export interface PptxSlideSpec {
  title: string;
  bullets?: string[];
  kicker?: string;
  /** Conclusion sentence printed under the title (the slide's one-line takeaway). */
  takeaway?: string;
  layout?: PptxLayout;
  blocks?: PptxBlock[];
  speakerNotes?: string;
}

export interface PptxSource {
  id: string;
  name: string;
  url?: string;
  asOf: string;
}

export { PPTX_THEMES, type PptxTheme } from "./layout.js";
export { readPptxTheme, type PptxThemeReadResult, type PptxThemeScheme, type PptxThemeFonts } from "./theme-read.js";
export { mermaidTable } from "./diagram.js";

export interface PptxSpec {
  title?: string;
  subtitle?: string;
  asOf?: string;
  sources?: PptxSource[];
  slides: PptxSlideSpec[];
  /**
   * Visual preset. When set (unknown values mean "business"), slides also get an accent bar, page numbers,
   * KPI cards and coloured cover / section slides; when omitted the original plain navy layout is kept.
   */
  theme?: PptxTheme;
  /** Adds a 目录 slide after the cover listing the section slides (needs at least two sections). */
  agenda?: boolean;
  /**
   * Content-aware layout (refine.ts, default on): small tables become cards / KPI / comparisons, "A → B → C"
   * text a step chain, conclusion bullets conclusion cards, rating enums Chinese. false keeps every block as given.
   */
  autoLayout?: boolean;
  /**
   * D-9: insert a chapter navigation page before each section slide, with the chapter it introduces
   * highlighted. Off by default (existing decks keep their page count).
   */
  navigation?: boolean;
  /** D-9: number chart captions 「图 n-m」 (n = chapter ordinal, m = chart index within the chapter). */
  figureNumbering?: boolean;
  /**
   * D-9: append a closing 免责声明 page. A string is the statement; `true` uses the default wording.
   * Off (undefined / false) adds nothing.
   */
  disclaimer?: string | boolean;
}

export interface PptxBuildOptions {
  /** Maps an image block path to an absolute, already-authorised file path; null skips the image. */
  resolveImage?: (path: string) => string | null;
}

const LIMITS = {
  docxBlocks: 500,
  tableRows: 500,
  tableCols: 30,
  sheets: 20,
  sheetRows: 10_000,
  sheetCols: 64,
  slides: 100,
  bullets: 40,
  blocks: 12,
  slideTableRows: 14,
  slideTableCols: 12,
  chartCategories: 24,
  chartSeries: 6,
  kpis: 6,
} as const;

const bad = (message: string): never => {
  throw new Error(message);
};


type Generator = {
  on(event: "error", listener: (error: Error) => void): unknown;
  generate(stream: NodeJS.WritableStream): void;
};

const collect = (doc: Generator): Promise<Uint8Array> =>
  new Promise((resolve, reject) => {
    const stream = new PassThrough();
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    stream.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    stream.on("error", reject);
    doc.on("error", reject);
    doc.generate(stream);
  });

const columnName = (index: number): string => {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
};

/** Word: title, headings, paragraphs, bullets and simple tables. */
export async function buildDocx(spec: DocxSpec): Promise<Uint8Array> {
  const blocks = Array.isArray(spec.blocks) ? spec.blocks : bad("docx: blocks 必须是数组");
  if (blocks.length > LIMITS.docxBlocks) bad(`docx: 最多 ${LIMITS.docxBlocks} 个内容块`);
  if (!blocks.length) bad("docx: 至少需要一个内容块");
  const doc = officegen("docx", {});
  if (spec.title) {
    const heading = doc.createP({ align: "center" });
    heading.addText(stringOf(spec.title, 200), { bold: true, fontSize: 26 });
  }
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "heading") {
      const p = doc.createP();
      const level = block.level === 1 || block.level === 2 || block.level === 3 ? block.level : 2;
      p.addText(stringOf(block.text, 2000), { bold: true, fontSize: level === 1 ? 20 : level === 2 ? 16 : 14 });
      continue;
    }
    if (block.type === "paragraph") {
      const p = doc.createP();
      p.addText(stringOf(block.text, 20_000));
      continue;
    }
    if (block.type === "bullets") {
      const items = Array.isArray(block.items) ? block.items.slice(0, 200) : [];
      for (const item of items) {
        const p = doc.createP();
        p.addText(`• ${stringOf(item, 2000)}`);
      }
      continue;
    }
    if (block.type === "table") {
      const headers = Array.isArray(block.headers) ? block.headers.slice(0, LIMITS.tableCols) : [];
      const rows = Array.isArray(block.rows) ? block.rows.slice(0, LIMITS.tableRows) : [];
      if (!headers.length && !rows.length) continue;
      const cols = Math.max(headers.length, ...rows.map((row) => (Array.isArray(row) ? row.length : 0)));
      if (cols > LIMITS.tableCols) bad(`docx: 表格最多 ${LIMITS.tableCols} 列`);
      const data: Array<Array<string | number | { val: string; opts?: Record<string, unknown> }>> = [];
      if (headers.length) {
        data.push(headers.map((cell) => ({ val: stringOf(String(cell), 1000), opts: { b: true } })));
      }
      for (const row of rows) {
        const cells = Array.isArray(row) ? row : [];
        data.push(Array.from({ length: cols }, (_, index) => String(cells[index] ?? "").slice(0, 1000)));
      }
      doc.createTable(data, { borders: true, tableColWidth: 4800 });
    }
  }
  return collect(doc);
}

/** Excel: one or more sheets, optional header row, column widths. */
export async function buildXlsx(spec: XlsxSpec): Promise<Uint8Array> {
  const sheets = Array.isArray(spec.sheets) ? spec.sheets : bad("xlsx: sheets 必须是数组");
  if (!sheets.length) bad("xlsx: 至少需要一个工作表");
  if (sheets.length > LIMITS.sheets) bad(`xlsx: 最多 ${LIMITS.sheets} 个工作表`);
  const doc = officegen("xlsx", {});
  const used = new Set<string>();
  for (const [index, sheet] of sheets.entries()) {
    if (!sheet || typeof sheet !== "object") continue;
    const rows = Array.isArray(sheet.rows) ? sheet.rows.slice(0, LIMITS.sheetRows) : [];
    const columns = Array.isArray(sheet.columns) ? sheet.columns.slice(0, LIMITS.sheetCols) : [];
    const width = Math.max(columns.length, ...rows.map((row) => (Array.isArray(row) ? row.length : 0)));
    if (width > LIMITS.sheetCols) bad(`xlsx: 每个工作表最多 ${LIMITS.sheetCols} 列`);
    let name = stringOf(sheet.name, 31).replace(/[\\/*?:[\]]/g, "-").trim() || `Sheet${index + 1}`;
    if (used.has(name)) {
      let n = 2;
      while (used.has(`${name}-${n}`)) n += 1;
      name = `${name}-${n}`;
    }
    used.add(name);
    const target = doc.makeNewSheet();
    target.name = name;
    for (let column = 0; column < width; column += 1) target.setColumnWidth(columnName(column), 18);
    const data: Array<Array<string | number | undefined>> = [];
    if (columns.length) data.push(columns.map((cell) => (typeof cell === "number" ? cell : stringOf(String(cell), 1000))));
    for (const row of rows) {
      const cells = Array.isArray(row) ? row : [];
      data.push(Array.from({ length: width }, (_, column) => {
        const value = cells[column];
        if (typeof value === "number" && Number.isFinite(value)) return value;
        if (value === null || value === undefined) return "";
        return String(value).slice(0, 4000);
      }));
    }
    target.data = data;
  }
  return collect(doc);
}

const CONTINUED = /（续 \d+\/\d+）$/;

/** Merged into officegen's column / line chart XML: category axis at the bottom, value axis on the left. */
const VERTICAL_AXES = {
  "c:chart": { "c:plotArea": { "c:catAx": { "c:axPos": { "@val": "b" } }, "c:valAx": { "c:axPos": { "@val": "l" } } } },
};


/**
 * Same-source xlsx for a deck: every table becomes a sheet (continuation pages `（续 n/m）` are merged back),
 * every chart becomes a data sheet, and a 来源 sheet lists the sources. Only values already in the deck are
 * written; empty tables/charts are skipped.
 */
export function deckSpecToXlsx(spec: PptxSpec): XlsxSpec {
  const sheets: XlsxSheetSpec[] = [];
  const charts: XlsxSheetSpec[] = [];
  const byTitle = new Map<string, XlsxSheetSpec>();
  for (const slide of Array.isArray(spec.slides) ? spec.slides : []) {
    const base = stringOf(slide?.title, 200).replace(CONTINUED, "").trim() || "表";
    for (const block of Array.isArray(slide?.blocks) ? slide.blocks : []) {
      if (block?.kind === "table" && Array.isArray(block.rows) && block.rows.length) {
        const existing = byTitle.get(base);
        if (existing && JSON.stringify(existing.columns) === JSON.stringify(block.headers)) {
          existing.rows.push(...block.rows);
          continue;
        }
        const sheet: XlsxSheetSpec = { name: base, columns: [...(block.headers ?? [])], rows: [...block.rows] };
        byTitle.set(base, sheet);
        sheets.push(sheet);
      } else if (block?.kind === "mermaid") {
        const table = mermaidTable(block.source);
        if (table) charts.push({ name: `图-${stringOf(base, 28)}`, columns: table.headers, rows: table.rows });
      } else if (block?.kind === "chart" && Array.isArray(block.categories) && block.categories.length && Array.isArray(block.series) && block.series.length) {
        const unit = block.unit ? `（${block.unit}）` : "";
        charts.push({
          name: `图-${stringOf(block.title, 28)}`,
          columns: ["类别", ...block.series.map((series) => `${stringOf(series.name, 60)}${unit}`)],
          rows: block.categories.map((category, index) => [category, ...block.series.map((series) => series.values[index])]),
        });
      }
    }
  }
  if (spec.sources?.length) sheets.push({ name: "来源", columns: ["id", "来源", "取数日", "链接"], rows: spec.sources.map((source) => [source.id, source.name, source.asOf, source.url ?? ""]) });
  // 工作表上限内优先保留表格与来源，图表数据表排在最后。
  const all = [...sheets, ...charts];
  if (!all.length) bad("xlsx: 报告规格里没有可导出的表格或图表");
  if (all.length <= LIMITS.sheets) return { sheets: all };
  // 超出上限的部分合并到最后一页：每张表依次写「表名行 + 原表头 + 原数据」，不丢数据。
  const overflow = all.slice(LIMITS.sheets - 1);
  const width = Math.max(1, ...overflow.map((sheet) => Math.max(sheet.columns?.length ?? 0, ...sheet.rows.map((row) => row.length))));
  const pad = (cells: Array<string | number | null | undefined>) => ["", ...cells, ...Array<string>(Math.max(0, width - cells.length)).fill("")];
  const rows: XlsxSheetSpec["rows"] = [];
  for (const sheet of overflow) {
    rows.push([sheet.name ?? "", ...Array<string>(width).fill("")]);
    if (sheet.columns?.length) rows.push(pad(sheet.columns));
    for (const row of sheet.rows) rows.push(pad(row));
  }
  const merged: XlsxSheetSpec = { name: "其他表格与图表数据", columns: ["表名", ...Array.from({ length: width }, (_, index) => `列${index + 1}`)], rows };
  return { sheets: [...all.slice(0, LIMITS.sheets - 1), merged] };
}

const NOTE_PREFIX = { assumption: "【假设】", inference: "【推断】", disclaimer: "【声明】" } as const;

/**
 * Same-source Word report for a deck: section slides become level-1 headings, other slides level-2
 * headings; tables keep their rows (continuation pages merged), charts become data tables, notes keep
 * their 假设/推断/声明 label, and speaker notes follow as paragraphs. Nothing is added that the deck
 * does not already contain.
 */
export function deckSpecToDocx(spec: PptxSpec): DocxSpec {
  const blocks: DocxBlock[] = [];
  const sources = new Map((spec.sources ?? []).map((source) => [source.id, source]));
  const sourceLine = (id: string | undefined) => {
    const source = id ? sources.get(id) : undefined;
    return source ? `来源：${source.name}（${source.asOf}）` : "";
  };
  if (spec.subtitle) blocks.push({ type: "paragraph", text: stringOf(spec.subtitle, 400) });
  if (spec.asOf) blocks.push({ type: "paragraph", text: `数据截止：${stringOf(spec.asOf, 20)}` });
  let lastTable: { title: string; block: Extract<DocxBlock, { type: "table" }> } | null = null;
  for (const slide of Array.isArray(spec.slides) ? spec.slides : []) {
    if (slide?.layout === "cover") continue;
    const title = stringOf(slide?.title, 200);
    const base = title.replace(CONTINUED, "").trim();
    const continued = base !== title;
    if (!continued) {
      blocks.push({ type: "heading", text: base || "（无标题）", level: slide?.layout === "section" ? 1 : 2 });
      lastTable = null;
    }
    if (Array.isArray(slide?.bullets) && slide.bullets.length) blocks.push({ type: "bullets", items: slide.bullets.map((item) => stringOf(item, 600)) });
    for (const block of Array.isArray(slide?.blocks) ? slide.blocks : []) {
      switch (block?.kind) {
        case "bullets": if (block.items?.length) blocks.push({ type: "bullets", items: block.items.map((item) => stringOf(item, 600)) }); break;
        case "paragraph": if (block.text) blocks.push({ type: "paragraph", text: stringOf(block.text, 4000) }); break;
        case "note": if (block.text) blocks.push({ type: "paragraph", text: `${NOTE_PREFIX[block.tone] ?? NOTE_PREFIX.disclaimer}${stringOf(block.text, 4000)}` }); break;
        case "kpi": if (block.items?.length) blocks.push({ type: "bullets", items: block.items.map((item) => `${stringOf(item.label, 60)}：${stringOf(item.value, 40) || "—"}${item.delta ? `（${stringOf(item.delta, 80)}）` : ""}`) }); break;
        case "table": {
          if (!Array.isArray(block.rows) || !block.rows.length) break;
          if (continued && lastTable && lastTable.title === base && JSON.stringify(lastTable.block.headers) === JSON.stringify(block.headers)) {
            lastTable.block.rows.push(...block.rows);
            break;
          }
          const table: Extract<DocxBlock, { type: "table" }> = { type: "table", headers: [...(block.headers ?? [])], rows: [...block.rows] };
          blocks.push(table);
          lastTable = { title: base, block: table };
          const caption = [block.caption, sourceLine(block.sourceId)].filter(Boolean).join(" ｜ ");
          if (caption) blocks.push({ type: "paragraph", text: caption });
          break;
        }
        case "chart": {
          if (!Array.isArray(block.categories) || !block.categories.length || !Array.isArray(block.series) || !block.series.length) break;
          blocks.push({ type: "paragraph", text: `图：${stringOf(block.title, 120)}${block.unit ? `（${block.unit}）` : ""}` });
          blocks.push({ type: "table", headers: ["类别", ...block.series.map((series) => stringOf(series.name, 60))], rows: block.categories.map((category, index) => [category, ...block.series.map((series) => series.values[index] ?? "")]) });
          const source = sourceLine(block.sourceId);
          if (source) blocks.push({ type: "paragraph", text: source });
          break;
        }
        case "mermaid": {
          const table = mermaidTable(block.source);
          blocks.push({ type: "paragraph", text: `图示：${stringOf(block.caption, 200) || "流程图"}（${table ? "Word 中以数据表呈现" : "Word 中不渲染"}，图形见报告预览）` });
          if (table) blocks.push({ type: "table", headers: table.headers, rows: table.rows });
          break;
        }
        case "image": blocks.push({ type: "paragraph", text: `图片：${stringOf(block.alt ?? block.path, 200)}` }); break;
        default: break;
      }
    }
    if (slide?.speakerNotes) blocks.push({ type: "paragraph", text: stringOf(slide.speakerNotes, 8000) });
  }
  if (blocks.length > LIMITS.docxBlocks) bad(`docx: 报告规格展开后超过 ${LIMITS.docxBlocks} 个内容块`);
  return { ...(spec.title ? { title: stringOf(spec.title, 200) } : {}), blocks };
}

// ---------------------------------------------------------------------------
// PowerPoint
// ---------------------------------------------------------------------------

/** Shape name of decorative objects (accent bars, page numbers): they carry no content. */
const DECO = "ob-deco";
const emu = (value: number): string => `${Math.max(0, Math.round(value))}emu`;

/** Width estimate of a number run in ems, so a unit can sit right after it on the same line. */
const textEmWidth = (value: string): number => {
  let em = 0;
  for (const glyph of String(value)) {
    const code = glyph.codePointAt(0) ?? 0;
    if (/\s/u.test(glyph)) em += 0.3;
    else if (code >= 0x2e80) em += 1;
    else if (/\d/u.test(glyph)) em += 0.58;
    else if (/[.,%‰]/u.test(glyph)) em += 0.35;
    else em += 0.55;
  }
  return em;
};

type PptxDoc = ReturnType<typeof officegen>;
type SlideHandle = {
  addText(text: string, options: Record<string, unknown>): void;
  addTable(rows: Array<Array<string | { val: string; opts?: Record<string, unknown> }>>, options: Record<string, unknown>): void;
  addChart(data: Record<string, unknown>, done: () => void, fail?: (error: unknown) => void): void;
  /** officegen's OfficeChart for a chart description (used to post-process its XML before addChart). */
  createChart?: (data: Record<string, unknown>) => { toXML(): string };
  addImage(path: string, options: Record<string, unknown>): void;
  addShape(shape: string, options: Record<string, unknown>): void;
  setSpeakerNote?: (text: string) => void;
  /** Solid slide background (officegen writes it as <p:bg>). */
  back?: string;
};

interface RenderState {
  readonly charts: Promise<void>[];
  readonly sources: ReadonlyMap<string, PptxSource>;
  readonly options: PptxBuildOptions;
  readonly palette: Palette;
  /** Theme explicitly requested: draw accent bars, page numbers, KPI cards and coloured cover / section slides. */
  readonly styled: boolean;
}

const textBox = (slide: SlideHandle, value: string, x: number, y: number, cx: number, cy: number, style: Record<string, unknown> = {}): void => {
  slide.addText(value, { x: emu(x), y: emu(y), cx: emu(cx), cy: emu(cy), font_face: FONT, font_size: 16, color: COLOR.ink, ...style });
};

/** Filled rectangle without text, marked decorative. */
const decoRect = (slide: SlideHandle, x: number, y: number, cx: number, cy: number, fill: string, shape = "rect"): void => {
  slide.addShape(shape, { x: emu(x), y: emu(y), cx: emu(cx), cy: emu(cy), fill, line: fill, name: DECO });
};

/** One text box whose lines carry their own size / weight / colour (e.g. a KPI value above its label). */
const richBox = (
  slide: SlideHandle,
  runs: ReadonlyArray<{ text: string; size: number; color: string; bold?: boolean }>,
  x: number, y: number, cx: number, cy: number,
  style: Record<string, unknown> = {},
): void => {
  // officegen writes the box alignment only on the first paragraph; paragraphs opened by breakLine lose it.
  // A leading newline inside a run opens the new paragraph with the box alignment, so aligned boxes use that.
  const aligned = style.align === "center" || style.align === "right";
  const text = runs.map((run, index) => ({
    text: aligned && index > 0 ? `\n${run.text}` : run.text,
    options: {
      font_face: FONT, font_size: run.size, color: run.color, bold: Boolean(run.bold),
      ...(!aligned && index < runs.length - 1 ? { breakLine: true } : {}),
    },
  }));
  (slide.addText as (value: unknown, options: Record<string, unknown>) => void)(text, { x: emu(x), y: emu(y), cx: emu(cx), cy: emu(cy), font_face: FONT, ...style });
};

/** One paragraph of differently sized runs (a big number followed by its unit on the same line). */
const inlineBox = (
  slide: SlideHandle,
  runs: ReadonlyArray<{ text: string; size: number; color: string; bold?: boolean }>,
  x: number, y: number, cx: number, cy: number,
  style: Record<string, unknown> = {},
): void => {
  const text = runs.filter((run) => run.text).map((run) => ({
    text: run.text,
    options: { font_face: FONT, font_size: run.size, color: run.color, bold: Boolean(run.bold) },
  }));
  (slide.addText as (value: unknown, options: Record<string, unknown>) => void)(text, { x: emu(x), y: emu(y), cx: emu(cx), cy: emu(cy), font_face: FONT, ...style });
};

/** Draws a straight line from (x1, y1) to (x2, y2); flips encode the direction, the arrow sits at the end. */
const drawLine = (slide: SlideHandle, line: DiagramPlan["lines"][number], top: number): void => {
  slide.addShape("line", {
    x: emu(Math.min(line.x1, line.x2)),
    y: emu(top + Math.min(line.y1, line.y2)),
    cx: emu(Math.abs(line.x2 - line.x1)),
    cy: emu(Math.abs(line.y2 - line.y1)),
    line: line.color,
    line_size: line.size,
    ...(line.arrow ? { line_tail: "triangle" } : {}),
    ...(line.x2 < line.x1 ? { flip_horizontal: true } : {}),
    ...(line.y2 < line.y1 ? { flip_vertical: true } : {}),
  });
};

/** Caption under a native diagram, in the same spot and style as a table caption. */
const diagramCaption = (slide: SlideHandle, caption: string, y: number): void => {
  const value = `${caption ? `${stringOf(caption, 120)}；` : ""}图形在工作台预览中可交互`;
  textBox(slide, value, MARGIN, y + 27_432, BODY_W, 246_888, { font_size: 11, color: COLOR.muted });
};

/** Title band of a content page: kicker, title, optional takeaway, and (themed) the accent bar and rule. */
const drawHeader = (state: RenderState, slide: SlideHandle, page: PlannedPage): void => {
  const { palette, styled } = state;
  const layout = titleLayout(page.title, page.takeaway);
  if (styled) {
    // A thin accent band across the top and a short rule under the title.
    decoRect(slide, 0, 0, SLIDE_W, 73_152, palette.accent);
    decoRect(slide, layout.rule.x, layout.rule.y, layout.rule.w, layout.rule.h, palette.accent2);
  }
  if (page.kicker) textBox(slide, page.kicker, MARGIN, KICKER_Y, BODY_W, KICKER_H, { font_size: 12, color: palette.accent, bold: true });
  const { title: box } = layout;
  textBox(slide, page.title, box.x, box.y, box.w, box.h, { font_size: box.fontPt, bold: true, bodyProp: { anchor: layout.takeaway ? "b" : "ctr" } });
  if (layout.takeaway) {
    const line = layout.takeaway;
    textBox(slide, page.takeaway, line.x, line.y, line.w, line.h, { font_size: line.fontPt, color: palette.accent, bodyProp: { anchor: "t" } });
  }
};

/** Source footer for the numbers the page shows, and (themed) the page number. */
const drawFooter = (state: RenderState, slide: SlideHandle, page: PlannedPage): void => {
  const names = page.sourceIds.map((id) => state.sources.get(id)).filter((source): source is PptxSource => Boolean(source));
  if (names.length) {
    const footer = `来源：${names.map((source) => `${source.name}（${source.asOf}）`).join("；")}`;
    textBox(slide, stringOf(footer, 400), MARGIN, FOOTER_Y, state.styled ? BODY_W - PAGE_NO_W - GAP : BODY_W, FOOTER_H, { font_size: 10, color: COLOR.muted });
  }
  if (state.styled) {
    textBox(slide, String(page.number), SLIDE_W - MARGIN - PAGE_NO_W, FOOTER_Y, PAGE_NO_W, FOOTER_H, { font_size: 10, color: COLOR.muted, align: "right", name: DECO });
  }
};

const drawTable = (state: RenderState, slide: SlideHandle, item: Extract<PageItem, { kind: "table" }>): void => {
  const width = item.headers.length;
  const columnWidth = Math.floor(BODY_W / width);
  const base = { font_size: item.fontPt, font_face: FONT, align: "l" };
  // A column whose body cells all read as numbers is right-aligned (header included) so digits line up.
  const cellOpts = (column: number, extra: Record<string, unknown> = {}) => ({ ...base, ...(item.numeric[column] ? { align: "r" } : {}), ...extra });
  const data = [
    item.headers.map((cell, column) => ({ val: cell, opts: cellOpts(column, { bold: "1", fill_color: state.palette.accent, font_color: COLOR.headerText }) })),
    ...item.rows.map((row, index) => row.map((cell, column) => ({ val: cell, opts: cellOpts(column, index % 2 === 1 ? { fill_color: state.palette.rowAlt } : {}) }))),
  ];
  // officegen reads options.rowHeight once per <a:tr>, in row order; a getter hands each row its planned
  // height so stretched rows keep their size (a single shared height let Keynote shrink them back).
  const heights = [item.headerH, ...item.rowHeights];
  let row = 0;
  const options: Record<string, unknown> = { ...base, x: MARGIN, y: item.y, cx: BODY_W, cy: item.h, columnWidth, bodyProp: { anchor: "ctr" } };
  Object.defineProperty(options, "rowHeight", { enumerable: true, get: () => heights[row++ % heights.length] });
  slide.addTable(data, options);
  if (item.caption) textBox(slide, item.caption, MARGIN, item.y + item.h + 27_432, BODY_W, 246_888, { font_size: 11, color: COLOR.muted });
};

const drawKpi = (state: RenderState, slide: SlideHandle, item: Extract<PageItem, { kind: "kpi" }>): void => {
  const { y, h: height, items } = item;
  const cardW = Math.floor((BODY_W - GAP * (items.length - 1)) / items.length);
  const { palette, styled } = state;
  // Sample-style KPI cards: no panel, a small label, a big number with its unit in the highlight colour,
  // and the delta in the highlight colour below. A KPI page of its own prints the number at 52pt.
  const tall = height >= 2_286_000;
  const short = height < 1_097_280;
  const valuePt = tall ? 52 : short ? 30 : 44;
  items.forEach(({ value, label, delta }, index) => {
    const x = MARGIN + index * (cardW + GAP);
    if (!styled) {
      textBox(slide, [value, label, delta].filter(Boolean).join("\n"), x, y, cardW, height, { font_size: 18, bold: true, color: COLOR.accent, fill: COLOR.kpiFill, align: "center" });
      return;
    }
    // Hairline divider between cards, centred in the gap.
    if (index > 0) decoRect(slide, x - Math.floor(GAP / 2), y + Math.floor(height * 0.18), 9_144, Math.floor(height * 0.64), "E5E7EB");
    const pad = CARD_PAD;
    const inner = cardW - pad * 2;
    const split = splitMetricValue(value);
    // A non-numeric KPI (「成长期」) has no big-number treatment: cap its size like a label.
    const numeric = /^[-+]?\d/u.test(split.value);
    let size = numeric ? valuePt : Math.min(valuePt, 28);
    // Narrow cards (5–6 KPIs) step the number down so it never overruns the card and can share its line
    // with the unit.
    while (size > 20 && (textEmWidth(split.value) + textEmWidth(split.unit) * 0.5) * size * 12_700 > inner * 0.92) size -= 2;
    const unitSize = Math.max(13, Math.round(size * 0.5));
    const labelH = 228_600;
    const valueH = Math.round(size * 12_700 * 1.05);
    const deltaH = delta ? 228_600 : 0;
    const contentH = labelH + valueH + deltaH;
    const top = tall ? y + Math.floor((height - contentH) / 2) : y + 27_432;
    if (label) textBox(slide, label, x + pad, top, inner, labelH, { font_size: 13, color: COLOR.muted });
    // Number and unit share one paragraph so the unit sits right after the number at a smaller size.
    inlineBox(slide, [
      { text: split.value, size, color: palette.accent, bold: true },
      ...(split.unit ? [{ text: ` ${split.unit}`, size: unitSize, color: palette.highlight, bold: true }] : []),
    ], x + pad, top + labelH, inner, valueH);
    if (delta) textBox(slide, delta, x + pad, top + labelH + valueH, inner, deltaH, { font_size: 13, bold: true, color: palette.highlight });
  });
};

const drawChart = (state: RenderState, slide: SlideHandle, item: Extract<PageItem, { kind: "chart" }>): void => {
  const { block, categories, series, y, h: height, caption, figure } = item;
  const round = block.chartType === "pie" || block.chartType === "doughnut";
  // officegen 0.6.5 ships native column / line / pie / doughnut / area chart frames (lib/pptx/charts.js);
  // radar / scatter parts come from chart-xml.ts through officegen's prebuilt-chart hook.
  const renderType = (["pie", "doughnut", "line", "area"] as const).find((type) => type === block.chartType) ?? "column";
  const { palette } = state;
  // Pie / doughnut colour slices (one series), the rest colour series; both capped at six hues.
  const colors = chartSeriesColors(palette, round ? categories.length : series.length);
  const titleText = stringOf(block.title, 120);
  const unitText = block.unit ? `（${stringOf(block.unit, 16)}）` : "";
  // D-9: with a figure caption below, the chart keeps no in-chart title (the caption carries the number).
  const title = figure || item.hideTitle ? "" : unitText && !titleText.replace(/\(/g, "（").replace(/\)/g, "）").endsWith(unitText) ? `${titleText}${unitText}` : titleText;
  const custom = block.chartType === "radar" || block.chartType === "scatter" ? block.chartType : null;
  const styled = state.styled || custom !== null;
  const decorations = chartDecorations(block.chartType, categories.length, series.length);
  const values = series.flatMap((entry) => entry.values).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const numberFormat = chartValueFormat(values);
  // Reference lines only apply to the cartesian families we draw natively; a legend names them.
  const references: ReferenceLine[] = !custom && !round && Array.isArray(block.referenceLines)
    ? block.referenceLines.filter((line) => line && Number.isFinite(line.value))
    : [];
  const legend = decorations.legend || references.length > 0;
  const chartInfo: Record<string, unknown> = {
    title,
    renderType,
    x: MARGIN,
    y,
    cx: BODY_W,
    cy: height,
    data: series.map((entry, index) => ({
      name: entry.name,
      // Scatter writes the first series' x values into the workbook's label column.
      labels: custom === "scatter" && series[0]?.x ? series[0].x : categories,
      values: entry.values,
      // Themed decks colour series (or, for pie / doughnut, slices) from the palette (≤ 6 series colours).
      ...(styled ? (round ? { colors: categories.map((_, at) => colors[at % colors.length]!) } : { color: colors[index % colors.length]! }) : {}),
    })),
    // officegen's column / line / area templates put the category axis on the left and the value axis at
    // the bottom (copied from its horizontal bar template); Keynote refuses to open such files.
    ...(round || custom ? {} : { xml: VERTICAL_AXES }),
  };
  // Chart part XML: ours for radar / scatter, officegen's otherwise; both get labels / legend / text size.
  const partXml = custom
    ? (custom === "radar" ? radarChartXml : scatterChartXml)({
        title,
        categories,
        series: series.map((entry, index) => ({ ...entry, color: colors[index % colors.length]! })),
        ...(block.xTitle ? { xTitle: stringOf(block.xTitle, 60) } : {}),
        ...(block.yTitle ? { yTitle: stringOf(block.yTitle, 60) } : {}),
      })
    : typeof slide.createChart === "function" ? slide.createChart(chartInfo).toXML() : null;
  // Small whole-number counts: step the value axis by 1 so Keynote does not label 0.5 steps as "1, 1, 2, 2".
  const wholeSteps = !round && !custom && values.length > 0 && values.every((value) => Number.isInteger(value)) && Math.max(...values.map(Math.abs)) <= 8;
  // Keynote ignores majorUnit and always draws four intervals, so the axis maximum is also fixed to a multiple of 4.
  const axisMax = wholeSteps ? Math.max(4, Math.ceil(Math.max(...values) / 4) * 4) : 0;
  const axisXml = partXml && wholeSteps && values.every((value) => value >= 0)
    ? partXml.replace(/(<c:valAx>[\s\S]*?<c:orientation val="minMax"\/>)/, `$1<c:max val="${axisMax}"/><c:min val="0"/>`)
      .replace(/<\/c:valAx>/, `<c:majorUnit val="${axisMax / 4}"/></c:valAx>`)
    : partXml;
  // D-11: put the unit on the value axis (cartesian charts with a unit).
  const axisWithUnit = axisXml && block.unit && !custom && !round ? addAxisUnit(axisXml, stringOf(block.unit, 16)) : axisXml;
  // Reference lines go in after decorateChartXml so their own series never gets a bar-style label position.
  const decorated = axisWithUnit ? decorateChartXml(axisWithUnit, { dataLabels: decorations.dataLabels, legend, numberFormat, textSize: 1100 }) : null;
  const withRefs = decorated && references.length ? addReferenceLines(decorated, references, categories.length) : decorated;
  // #8: finally normalise the visual chrome (E5E7EB hairline grid on value axes only, D1D5DB axis lines,
  // 6B7280 tick / legend labels, 60 % bar gap) on every chart family, our parts and officegen's alike.
  const polished = withRefs ? polishChartXml(withRefs) : null;
  const prebuilt = polished ? prebuiltChart(polished) : null;
  // officegen swallows workbook.save errors (e.g. ENOSPC) without calling back: fail instead of hanging.
  state.charts.push(new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("pptx: 图表数据写入临时目录失败（超时）")), 15_000);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    const fail = (error: unknown) => {
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    slide.addChart({ ...chartInfo, ...(prebuilt ?? {}) }, done, fail);
  }));
  // D-9: figure caption under the chart; when figure numbering is on it carries 「图 n-m」 + title.
  if (caption) textBox(slide, caption, MARGIN, y + height + 27_432, BODY_W, 246_888, { font_size: 11, color: COLOR.muted });
};

/** Rating pill (有利 / 中性 / 缺证据 …), coloured by tone. */
const drawBadge = (state: RenderState, slide: SlideHandle, card: CardItem, x: number, y: number, w = BADGE_W, h = BADGE_H, pt = 11): void => {
  if (!card.badge) return;
  textBox(slide, card.badge, x, y, w, h, { shape: "roundRect", font_size: pt, bold: true, color: COLOR.headerText, fill: badgeFill(card.tone, state.palette), line: badgeFill(card.tone, state.palette), align: "center", bodyProp: { anchor: "ctr", lIns: "0emu", rIns: "0emu", tIns: "0emu", bIns: "0emu" } });
};

/** One card of a grid: soft panel, accent edge, title with its rating pill, then the body lines. */
const drawCard = (state: RenderState, slide: SlideHandle, card: CardItem, box: Box, top: number, titleH: number, linePt: number, offset = 0): void => {
  const { palette } = state;
  const y = top + box.y;
  slide.addShape("rect", { x: emu(box.x), y: emu(y), cx: emu(box.w), cy: emu(box.h), fill: palette.soft, line: palette.soft, name: DECO });
  // Title and body move down together inside a stretched card (cardsLayout bodyOffsets), like the conclusion cards.
  const titleY = y + CARD_PAD + offset;
  decoRect(slide, box.x, titleY, 45_720, titleH, palette.accent);
  const inner = box.w - CARD_PAD * 2;
  const titleW = card.badge ? inner - BADGE_W - GAP : inner;
  textBox(slide, card.title, box.x + CARD_PAD, titleY, titleW, titleH, { font_size: CARD_TITLE_PT, bold: true, color: palette.accent, bodyProp: { anchor: "ctr" } });
  drawBadge(state, slide, card, box.x + box.w - CARD_PAD - BADGE_W, titleY + Math.floor((titleH - BADGE_H) / 2));
  const bodyY = titleY + titleH + GAP / 2;
  if (card.lines.length) textBox(slide, card.lines.join("\n"), box.x + CARD_PAD, bodyY, inner, box.h - (bodyY - y) - CARD_PAD, { font_size: linePt, color: COLOR.ink, bodyProp: { anchor: "t" } });
};

/** Thin rule between the field bands of a comparison column. */

const drawCaption = (slide: SlideHandle, caption: string, y: number): void => {
  if (caption) textBox(slide, caption, MARGIN, y + 27_432, BODY_W, 246_888, { font_size: 11, color: COLOR.muted });
};

/** Step chain: rounded boxes joined by right arrows (diagram.ts chainLayout), no caption. */
const drawSteps = (state: RenderState, slide: SlideHandle, plan: Extract<PageItem, { kind: "steps" }>["plan"], y: number): void => {
  const { palette } = state;
  plan.boxes.forEach((box, index) => {
    textBox(slide, box.text, box.x, y + box.y, box.w, box.h, { shape: "roundRect", font_size: 14, bold: true, color: palette.accent, fill: palette.soft, line: palette.accent, line_size: 1, align: "center", bodyProp: { anchor: "ctr" } });
    const arrow = plan.arrows[index];
    if (arrow) slide.addShape("rightArrow", { x: emu(arrow.x), y: emu(y + arrow.y), cx: emu(arrow.w), cy: emu(arrow.h), fill: palette.accent2, line: palette.accent2 });
  });
};

const drawItem = (state: RenderState, slide: SlideHandle, item: PageItem): void => {
  const { palette } = state;
  switch (item.kind) {
    case "bullets":
      if (item.points) {
        // §12.7 #6: numbered judgment cards — ① in the highlight colour, a bold title, a muted support line.
        const { points } = item;
        points.rows.forEach((row) => {
          const y = item.y + row.y;
          textBox(slide, row.number, MARGIN, y, POINT_NUM_W - GAP, row.h, { font_size: points.fontPt, bold: true, color: palette.highlight, align: "right", bodyProp: { anchor: "ctr" } });
          const x = MARGIN + POINT_NUM_W;
          const w = BODY_W - POINT_NUM_W;
          if (row.body) {
            richBox(slide, [
              { text: row.title, size: points.fontPt, color: palette.accent, bold: true },
              { text: row.body, size: points.bodyPt, color: COLOR.muted, bold: false },
            ], x, y, w, row.h, { bodyProp: { anchor: "ctr" } });
          } else {
            textBox(slide, row.title, x, y, w, row.h, { font_size: points.fontPt, bold: true, color: palette.accent, bodyProp: { anchor: "ctr" } });
          }
        });
        return;
      }
      textBox(slide, item.items.map((entry) => `• ${entry}`).join("\n"), MARGIN, item.y, BODY_W, item.h, { font_size: BODY_PT });
      return;
    case "paragraph":
      textBox(slide, item.text, MARGIN, item.y, BODY_W, item.h, { font_size: BODY_PT });
      return;
    case "note":
      textBox(slide, `${NOTE_LABEL[item.tone]}｜${item.text}`, MARGIN, item.y, BODY_W, item.h, { font_size: 12, color: COLOR.muted, fill: COLOR[item.tone] });
      return;
    case "table":
      drawTable(state, slide, item);
      return;
    case "kpi":
      drawKpi(state, slide, item);
      return;
    case "chart":
      drawChart(state, slide, item);
      return;
    case "image": {
      // The plan only keeps images resolveImage accepted; resolve again for the absolute path.
      const resolved = state.options.resolveImage?.(item.path) ?? null;
      if (resolved) slide.addImage(resolved, { x: emu(MARGIN), y: emu(item.y), cx: emu(Math.min(BODY_W, item.h * 1.6)), cy: emu(item.h) });
      return;
    }
    case "chain": {
      // Left-to-right chain (diagram.ts chainLayout): rounded boxes joined by right arrows.
      const { plan, y } = item;
      plan.boxes.forEach((box, index) => {
        textBox(slide, box.text, box.x, y + box.y, box.w, box.h, { shape: "roundRect", font_size: plan.fontPt, fill: palette.soft, line: palette.accent, line_size: 1, align: "center", bodyProp: { anchor: "ctr" } });
        const arrow = plan.arrows[index];
        if (arrow) slide.addShape("rightArrow", { x: emu(arrow.x), y: emu(y + arrow.y), cx: emu(arrow.w), cy: emu(arrow.h), fill: palette.accent });
      });
      diagramCaption(slide, item.caption, y + plan.captionY);
      return;
    }
    case "diagram":
      // Lines under boxes, caption below.
      for (const line of item.plan.lines) drawLine(slide, line, item.y);
      for (const box of item.plan.boxes) textBox(slide, box.text, box.x, item.y + box.y, box.w, box.h, box.style);
      diagramCaption(slide, item.caption, item.y + item.plan.height);
      return;
    case "timeline": {
      // Horizontal timeline (diagram.ts timelineLayout): axis line, a rounded marker per milestone, date above, event below.
      const { plan, y } = item;
      slide.addShape("line", { x: emu(plan.axis.x1), y: emu(y + plan.axis.y), cx: emu(plan.axis.x2 - plan.axis.x1), cy: 0, line: COLOR.muted, line_size: 2 });
      for (const { time, event, date, marker, label } of plan.milestones) {
        if (time) textBox(slide, time, date.x, y + date.y, date.w, date.h, { font_size: 12, bold: true, color: palette.accent, align: "center" });
        slide.addShape("roundRect", { x: emu(marker.x), y: emu(y + marker.y), cx: emu(marker.w), cy: emu(marker.h), fill: palette.accent, line: palette.accent });
        textBox(slide, event, label.x, y + label.y, label.w, label.h, { font_size: 12, align: "center" });
      }
      diagramCaption(slide, item.caption, y + plan.captionY);
      return;
    }
    case "agenda": {
      // Numbered agenda rows: an accent number tile, the section title and (when known) its key topics.
      const { plan } = item;
      const columnW = Math.floor((BODY_W - GAP * (item.columns - 1)) / item.columns);
      const titlePt = plan.rowH >= 914_400 ? 20 : 18;
      item.titles.forEach((title, index) => {
        const x = MARGIN + Math.floor(index / item.perColumn) * (columnW + GAP);
        const top = item.y + (index % item.perColumn) * plan.rowH;
        const description = item.descriptions[index] ?? "";
        textBox(slide, String(index + 1).padStart(2, "0"), x, top, plan.tile, plan.tile, { font_size: titlePt, bold: true, color: COLOR.headerText, fill: palette.accent, align: "center", bodyProp: { anchor: "ctr" } });
        const textX = x + plan.tile + GAP;
        const textW = columnW - plan.tile - GAP;
        if (description) {
          richBox(slide, [
            { text: stringOf(title, 80), size: titlePt, color: COLOR.ink, bold: true },
            { text: stringOf(description, 120), size: 12, color: COLOR.muted },
          ], textX, top, textW, plan.tile, { bodyProp: { anchor: "ctr" } });
        } else textBox(slide, stringOf(title, 80), textX, top, textW, plan.tile, { font_size: titlePt, bodyProp: { anchor: "ctr" } });
        if (index % item.perColumn < item.perColumn - 1 && index < item.titles.length - 1) {
          decoRect(slide, textX, top + plan.rowH - Math.floor(GAP / 2), textW, 9_144, palette.rowAlt === COLOR.rowAlt ? "D9DEE5" : palette.link);
        }
      });
      return;
    }
    case "cards":
      item.cards.forEach((card, index) => drawCard(state, slide, card, item.plan.boxes[index]!, item.y, item.plan.titleH, item.plan.linePt, item.plan.bodyOffsets[index] ?? 0));
      drawCaption(slide, item.caption, item.y + item.h);
      return;
    case "compare": {
      // Two columns facing each other with a 「VS」 disc between them.
      const { plan, y } = item;
      item.sides.forEach((side, index) => {
        const box = plan.sides[index]!;
        slide.addShape("rect", { x: emu(box.x), y: emu(y), cx: emu(box.w), cy: emu(box.h), fill: palette.soft, line: palette.soft, name: DECO });
        textBox(slide, side.title, box.x, y, box.w, plan.headerH, { shape: "rect", font_size: 18, bold: true, color: COLOR.headerText, fill: index === 0 ? palette.accent : palette.accent2, line: index === 0 ? palette.accent : palette.accent2, align: "center", bodyProp: { anchor: "ctr" } });
        const bodyX = box.x + CARD_PAD;
        const bodyW = box.w - CARD_PAD * 2;
        const bodyTop = y + plan.headerH + CARD_PAD;
        const bodyH = box.h - plan.headerH - CARD_PAD * 2;
        const rowH = side.lines.length ? Math.floor(bodyH / side.lines.length) : 0;
        // With room to spare, each 「字段：值」 line gets its own band (small label above a larger value, thin
        // dividers between bands) so a short comparison fills the columns instead of floating in the middle.
        const fields = side.lines.map((line) => /^([^：:]{1,12})[：:]\s*(.+)$/u.exec(line));
        if (rowH >= lineHeight(plan.linePt) * 2.4 && fields.every(Boolean)) {
          fields.forEach((match, row) => {
            const rowY = bodyTop + row * rowH;
            if (row > 0) decoRect(slide, bodyX, rowY - DIVIDER_H / 2, bodyW, DIVIDER_H, palette.accent2);
            richBox(slide, [
              { text: match![1]!, size: Math.max(12, plan.linePt - 6), color: COLOR.muted, bold: true },
              { text: match![2]!, size: plan.linePt + 2, color: COLOR.ink, bold: true },
            ], bodyX, rowY + DIVIDER_H, bodyW, rowH - DIVIDER_H * 2, { bodyProp: { anchor: "ctr" } });
          });
        } else {
          textBox(slide, side.lines.join("\n"), bodyX, bodyTop, bodyW, bodyH, { font_size: plan.linePt, color: COLOR.ink, bodyProp: { anchor: "t" } });
        }
      });
      textBox(slide, "VS", plan.vs.x, y + plan.vs.y, plan.vs.w, plan.vs.h, { shape: "ellipse", font_size: 18, bold: true, color: COLOR.headerText, fill: palette.accent2, line: COLOR.headerText, align: "center", bodyProp: { anchor: "ctr", lIns: "0emu", rIns: "0emu" } });
      drawCaption(slide, item.caption, y + item.h);
      return;
    }
    case "summary": {
      // Side-by-side conclusion cards: coloured header with the pillar, a large rating pill, then the finding.
      const { plan, y } = item;
      item.cards.forEach((card, index) => {
        const box = plan.boxes[index]!;
        slide.addShape("rect", { x: emu(box.x), y: emu(y), cx: emu(box.w), cy: emu(box.h), fill: palette.soft, line: palette.soft, name: DECO });
        textBox(slide, card.title, box.x, y, box.w, plan.headerH, { shape: "rect", font_size: 20, bold: true, color: COLOR.headerText, fill: palette.accent, line: palette.accent, align: "center", bodyProp: { anchor: "ctr" } });
        const pillW = Math.min(box.w - CARD_PAD * 2, 1_463_040);
        const offset = plan.bodyOffsets?.[index] ?? 0;
        if (card.badge) drawBadge(state, slide, card, box.x + Math.floor((box.w - pillW) / 2), y + plan.headerH + CARD_PAD + offset, pillW, plan.badgeH - CARD_PAD * 2, 18);
        // 有胶囊：正文紧接胶囊；无胶囊：正文紧贴标题栏（否则会预留一大段胶囊高度，卡片上半全空）。
        const bodyY = card.badge ? y + plan.headerH + plan.badgeH + CARD_PAD + offset : y + plan.headerH + CARD_PAD + offset;
        textBox(slide, card.lines.join("\n"), box.x + CARD_PAD, bodyY, box.w - CARD_PAD * 2, box.h - (bodyY - y) - CARD_PAD, { font_size: plan.linePt, color: COLOR.ink, bodyProp: { anchor: "t" } });
      });
      return;
    }
    case "steps":
      drawSteps(state, slide, item.plan, item.y);
      return;
    default:
      return;
  }
};

/**
 * officegen 0.6.5 opens each chart workbook with a lazy ReadStream and then calls `fs.unlinkSync` on it in
 * the same tick, so the stream fails with ENOENT. While a deck is packaged we skip deletions inside our own
 * temp directories (they are removed as a whole afterwards); every other path is deleted normally.
 */
const guardedRoots = new Set<string>();
let originalUnlinkSync: typeof fs.unlinkSync | null = null;
const deferUnlinkUnder = (root: string): (() => void) => {
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  guardedRoots.add(prefix);
  if (!originalUnlinkSync) {
    const original = fs.unlinkSync;
    originalUnlinkSync = original;
    fs.unlinkSync = ((target: fs.PathLike) => {
      const value = String(target);
      for (const guarded of guardedRoots) if (value.startsWith(guarded)) return;
      original(target);
    }) as typeof fs.unlinkSync;
  }
  return () => {
    guardedRoots.delete(prefix);
    if (!guardedRoots.size && originalUnlinkSync) {
      fs.unlinkSync = originalUnlinkSync;
      originalUnlinkSync = null;
    }
  };
};

const drawCover = (state: RenderState, slide: SlideHandle, page: PlannedPage, asOf: string): void => {
  const { title, details } = page;
  if (!state.styled) {
    textBox(slide, title, MARGIN, 2_011_680, BODY_W, 1_097_280, { font_size: 40, bold: true, color: COLOR.accent, align: "center" });
    const lines = [...details, asOf].filter(Boolean);
    if (lines.length) textBox(slide, lines.join("\n"), MARGIN, 3_200_400, BODY_W, 1_280_160, { font_size: 18, color: COLOR.muted, align: "center" });
    return;
  }
  // Left-aligned title block beside a vertical accent bar on the theme's cover background; the right column
  // carries up to three big numbers (§12.7 #7), so the title block stops a GAP short of it.
  const { palette } = state;
  slide.back = palette.coverBg;
  const metrics = page.coverMetrics ?? [];
  const left = MARGIN + 365_760;
  const leftW = metrics.length ? COVER_METRIC_X - GAP - left : BODY_W - 365_760;
  decoRect(slide, MARGIN, 1_828_800, 91_440, 2_743_200, palette.coverAccent);
  textBox(slide, title, left, 1_828_800, leftW, 1_371_600, { font_size: 40, bold: true, color: palette.coverText, bodyProp: { anchor: "b" } });
  if (details.length) textBox(slide, details.join("\n"), left, 3_291_840, leftW, 1_280_160, { font_size: 18, color: palette.coverMuted });
  if (asOf) textBox(slide, asOf, left, SLIDE_H - 1_005_840, leftW, 365_760, { font_size: 14, color: palette.coverMuted });
  // Right column: label 13pt above, number 64pt (first) / 32pt, unit 24pt / 16pt in the accent below it,
  // delta 13pt underneath. The unit gets its own line: at 64pt a number like 「150.7」 already fills the
  // 2.5-inch column, so a unit beside it would overflow.
  let metricY = COVER_METRIC_TOP;
  for (const metric of metrics) {
    let valuePt = metric.hero ? 64 : 32;
    // Only an unusually long hero number is stepped down; secondary numbers share their line with the unit.
    while (valuePt > 32 && textEmWidth(metric.value) * valuePt * 12_700 > COVER_METRIC_W * 0.95) valuePt -= 2;
    const unitPt = metric.hero ? 24 : 16;
    const labelH = 274_320;
    const valueH = Math.round(valuePt * 12_700 * 1.05);
    // The hero unit sits on its own line (a 64pt number already fills the column); a secondary metric
    // prints 「54.14 GW」 on one line like the reference decks.
    const unitInline = !metric.hero && Boolean(metric.unit);
    const unitH = metric.unit && !unitInline ? Math.round(unitPt * 12_700 * 1.2) : 0;
    textBox(slide, metric.label, COVER_METRIC_X, metricY, COVER_METRIC_W, labelH, { font_size: 13, bold: true, color: palette.coverMuted });
    if (unitInline) {
      inlineBox(slide, [
        { text: metric.value, size: valuePt, color: palette.coverText, bold: true },
        { text: ` ${metric.unit}`, size: unitPt, color: palette.coverAccent, bold: true },
      ], COVER_METRIC_X, metricY + labelH, COVER_METRIC_W, valueH);
    } else {
      textBox(slide, metric.value, COVER_METRIC_X, metricY + labelH, COVER_METRIC_W, valueH, { font_size: valuePt, bold: true, color: palette.coverText });
      if (metric.unit) textBox(slide, metric.unit, COVER_METRIC_X, metricY + labelH + valueH, COVER_METRIC_W, unitH, { font_size: unitPt, bold: true, color: palette.coverAccent });
    }
    let next = metricY + labelH + valueH + unitH;
    if (metric.delta) {
      textBox(slide, metric.delta, COVER_METRIC_X, next, COVER_METRIC_W, 274_320, { font_size: 13, color: palette.coverMuted });
      next += 274_320;
    }
    metricY = next + 182_880;
  }
};

const drawSection = (state: RenderState, slide: SlideHandle, page: PlannedPage): void => {
  const { palette, styled } = state;
  const ink = styled ? palette.sectionText : COLOR.ink;
  const muted = styled ? palette.sectionMuted : COLOR.muted;
  const accent = styled ? palette.accent2 : COLOR.accent;
  if (styled) slide.back = palette.sectionBg;
  const detail = page.section;
  if (!detail) {
    if (styled) decoRect(slide, MARGIN, 1_920_240, 1_097_280, 54_864, palette.accent2);
    if (page.kicker) textBox(slide, page.kicker, MARGIN, 2_103_120, BODY_W, 365_760, { font_size: 14, bold: true, color: accent });
    textBox(slide, page.title, MARGIN, 2_514_600, BODY_W, 914_400, { font_size: 34, bold: true, color: ink });
    const text = page.details.join("\n");
    if (text) textBox(slide, text, MARGIN, 3_520_440, BODY_W, 1_005_840, { font_size: 16, color: muted });
    return;
  }
  // Chapter number, rule, kicker, title and text on the left; the chapter's key points on the right.
  const { layout } = detail;
  textBox(slide, detail.number, layout.number.x, layout.number.y, layout.number.w, layout.number.h, { font_size: layout.number.fontPt, bold: true, color: accent, bodyProp: { anchor: "b" } });
  decoRect(slide, layout.bar.x, layout.bar.y, layout.bar.w, layout.bar.h, accent);
  if (page.kicker) textBox(slide, page.kicker, layout.kicker.x, layout.kicker.y, layout.kicker.w, layout.kicker.h, { font_size: 14, bold: true, color: accent });
  textBox(slide, page.title, layout.title.x, layout.title.y, layout.title.w, layout.title.h, { font_size: layout.title.fontPt, bold: true, color: ink, bodyProp: { anchor: "t" } });
  const text = page.details.join("\n");
  if (text && layout.text.h > 0) textBox(slide, text, layout.text.x, layout.text.y, layout.text.w, layout.text.h, { font_size: 14, color: muted, bodyProp: { anchor: "t" } });
  if (detail.points.length) {
    textBox(slide, "本章要点", layout.pointsLabel.x, layout.pointsLabel.y, layout.pointsLabel.w, layout.pointsLabel.h, { font_size: 14, bold: true, color: accent });
    detail.points.forEach((point, index) => {
      const row = layout.points[index]!;
      const tileY = row.y + Math.floor((row.h - layout.tile) / 2);
      textBox(slide, String(index + 1), row.x, tileY, layout.tile, layout.tile, { shape: "ellipse", font_size: 14, bold: true, color: COLOR.headerText, fill: accent, line: accent, align: "center", bodyProp: { anchor: "ctr", lIns: "0emu", rIns: "0emu" } });
      textBox(slide, point, row.x + layout.tile + GAP, row.y, row.w - layout.tile - GAP, row.h, { font_size: 16, color: ink, bodyProp: { anchor: "ctr" } });
    });
  }
  if (detail.chain && layout.stepsY !== null) drawSteps(state, slide, detail.chain, layout.stepsY);
};

/** D-9: chapter navigation — one tile per chapter, the chapter this page introduces filled with the accent. */
const drawNav = (state: RenderState, slide: SlideHandle, page: PlannedPage): void => {
  const { palette } = state;
  const nav = page.nav;
  if (!nav || !nav.titles.length) return;
  const plan = navLayout(nav.titles.length);
  nav.titles.forEach((title, index) => {
    const box = plan.boxes[index]!;
    const active = index + 1 === nav.current;
    decoRect(slide, box.x, box.y, box.w, box.h, active ? palette.accent : palette.soft);
    textBox(slide, `${String(index + 1).padStart(2, "0")}　${title}`, box.x + CARD_PAD, box.y, box.w - CARD_PAD * 2, box.h, {
      font_size: plan.fontPt, bold: active, color: active ? COLOR.headerText : palette.accent, align: "center", bodyProp: { anchor: "ctr" },
    });
  });
};

/** D-9: closing disclaimer on a soft panel. */
const drawDisclaimer = (state: RenderState, slide: SlideHandle, page: PlannedPage): void => {
  const { palette } = state;
  const top = BODY_TOP + 457_200;
  const height = BODY_BOTTOM - top - 457_200;
  decoRect(slide, MARGIN, top, BODY_W, height, palette.soft);
  const text = page.details.join("\n");
  if (text) textBox(slide, text, MARGIN + CARD_PAD * 2, top + CARD_PAD * 2, BODY_W - CARD_PAD * 4, height - CARD_PAD * 4, { font_size: 14, color: COLOR.muted, bodyProp: { anchor: "ctr" } });
};

/**
 * PowerPoint: 16:9 deck. Each slide may carry plain `bullets` or typed `blocks` (table / native chart /
 * KPI cards / notes / images). Pagination comes from pages.ts (planDeckPages), the same plan the workbench
 * preview draws, so both always agree on page count and element placement; this function only draws it.
 */
export async function buildPptx(spec: PptxSpec, options: PptxBuildOptions = {}): Promise<Uint8Array> {
  const slides = Array.isArray(spec.slides) ? spec.slides : bad("pptx: slides 必须是数组");
  if (!slides.length) bad("pptx: 至少需要一页幻灯片");
  if (slides.length > LIMITS.slides) bad(`pptx: 最多 ${LIMITS.slides} 页`);
  const plan = planDeckPages(spec, { imageAvailable: (path) => Boolean(options.resolveImage?.(path)) });
  const usesCharts = plan.pages.some((page) => page.items.some((item) => item.kind === "chart"));
  // officegen writes each chart's embedded workbook to tempDir before packaging; keep it out of the cwd.
  const tempDir = usesCharts ? await mkdtemp(join(tmpdir(), "ob-pptx-")) : null;
  try {
    const doc = (tempDir ? officegen({ type: "pptx", tempDir: `${tempDir}${sep}` }) : officegen("pptx")) as PptxDoc & { setWidescreen?: (wide: boolean) => void; makeNewSlide(): SlideHandle };
    doc.setWidescreen?.(true);
    const sources = new Map((Array.isArray(spec.sources) ? spec.sources : []).filter((source) => source && typeof source.id === "string").map((source) => [source.id, source]));
    const state: RenderState = { charts: [], sources, options, palette: plan.palette, styled: plan.styled };
    for (const page of plan.pages) {
      const slide = doc.makeNewSlide() as unknown as SlideHandle;
      if (page.kind === "cover") drawCover(state, slide, page, plan.asOf);
      else if (page.kind === "section") drawSection(state, slide, page);
      else if (page.kind === "nav") {
        drawHeader(state, slide, page);
        drawNav(state, slide, page);
        drawFooter(state, slide, page);
      } else if (page.kind === "disclaimer") {
        drawHeader(state, slide, page);
        drawDisclaimer(state, slide, page);
        drawFooter(state, slide, page);
      } else {
        drawHeader(state, slide, page);
        for (const item of page.items) drawItem(state, slide, item);
        drawFooter(state, slide, page);
      }
      if (page.speakerNotes && typeof slide.setSpeakerNote === "function") slide.setSpeakerNote(page.speakerNotes);
    }
    await Promise.all(state.charts);
    if (!tempDir) return await collect(doc);
    const release = deferUnlinkUnder(tempDir);
    try {
      return await collect(doc);
    } finally {
      release();
    }
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  }
}
