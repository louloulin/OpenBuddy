/**
 * Office 产物与预览共享的纯类型（20261206 ARCH-1）。
 *
 * 从 `packages/services/src/office/specs.ts` 抽出：web 预览与 services 导出器共用，
 * 不依赖 node / electron / react。`chart-xml` 的 ReferenceLine 与 `layout` 的 PptxTheme
 * 仍由各模块定义，这里只做引用。
 */
import type { ReferenceLine } from "./chart-xml.js";
import type { PptxTheme } from "./layout.js";

export type { PptxTheme } from "./layout.js";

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
