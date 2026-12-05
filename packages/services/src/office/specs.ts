/// <reference path="./officegen.d.ts" />
/**
 * Public Office document specs (20261206 ARCH-2 split): the types the engine tools, the workbench
 * preview and the deck exporters share. Runtime-agnostic: no officegen call, no file access.
 */
import { PassThrough } from "node:stream";
import type { ReferenceLine } from "./chart-xml.js";
import type { PptxTheme } from "./layout.js";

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

export const LIMITS = {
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

export const bad = (message: string): never => {
  throw new Error(message);
};

export type Generator = {
  on(event: "error", listener: (error: Error) => void): unknown;
  generate(stream: NodeJS.WritableStream): void;
};

export const collect = (doc: Generator): Promise<Uint8Array> =>
  new Promise((resolve, reject) => {
    const stream = new PassThrough();
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    stream.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    stream.on("error", reject);
    doc.on("error", reject);
    doc.generate(stream);
  });
