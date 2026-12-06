/**
 * 分页规划的类型（20261206 ARCH-1）：`pages.ts` 负责生成页面，`pages-parts.ts` 负责单页细节，
 * 两边都要用 `PageItem` / `PlannedPage`。把类型单独放这里，避免 pages ↔ pages-parts 因类型互相引用
 * 形成循环依赖。
 */
import type { PptxBlock } from "./types.js";
import type {
  AgendaPlan, CardsPlan, ComparePlan, CoverMetric, Palette, PointsPlan, SectionLayout, SummaryPlan,
} from "./layout.js";
import type { ChainPlan, DiagramPlan, TimelinePlan } from "./diagram.js";
import type { CardItem } from "./refine.js";

export type NoteTone = "assumption" | "inference" | "disclaimer";

type ChartBlock = Extract<PptxBlock, { kind: "chart" }>;

/** One placed element; `y` / `h` are absolute EMU on the slide (x is always MARGIN, width BODY_W unless noted). */
export type PageItem =
  | { kind: "bullets"; y: number; h: number; items: string[]; points?: PointsPlan }
  | { kind: "paragraph"; y: number; h: number; text: string }
  | { kind: "note"; y: number; h: number; tone: NoteTone; text: string }
  | { kind: "kpi"; y: number; h: number; items: Array<{ label: string; value: string; delta: string }> }
  | { kind: "table"; y: number; h: number; headers: string[]; rows: string[][]; numeric: boolean[]; fontPt: number; rowHeights: number[]; headerH: number; caption: string; continued: boolean }
  | { kind: "chart"; y: number; h: number; block: ChartBlock; categories: string[]; series: Array<{ name: string; values: number[]; x?: number[] }>; caption: string; figure?: string; hideTitle?: boolean }
  | { kind: "image"; y: number; h: number; path: string; alt: string }
  | { kind: "chain"; y: number; h: number; plan: ChainPlan; caption: string }
  | { kind: "diagram"; y: number; h: number; plan: DiagramPlan; caption: string; diagram: "graph" | "sankey" | "funnel" }
  | { kind: "timeline"; y: number; h: number; plan: TimelinePlan; caption: string }
  | { kind: "agenda"; y: number; h: number; titles: string[]; columns: number; perColumn: number; plan: AgendaPlan; descriptions: string[] }
  /** #8 refined blocks (refine.ts): card grid, two-column comparison, conclusion cards, step chain. */
  | { kind: "cards"; y: number; h: number; plan: CardsPlan; cards: CardItem[]; caption: string }
  | { kind: "compare"; y: number; h: number; plan: ComparePlan; sides: [CardItem, CardItem]; caption: string }
  | { kind: "summary"; y: number; h: number; plan: SummaryPlan; cards: CardItem[] }
  | { kind: "steps"; y: number; h: number; plan: ChainPlan };

/** Section page content (#8): chapter number, the chapter's key points and an optional step chain. */
export interface SectionDetail {
  /** 「01」, 「02」 … */
  readonly number: string;
  /** Titles of the content slides in the chapter. */
  readonly points: string[];
  readonly steps: string[];
  readonly layout: SectionLayout;
  /** Step chain, x absolute, y relative to layout.stepsY. */
  readonly chain: ChainPlan | null;
}

export interface PlannedPage {
  /** Physical page number (1-based), as printed in the footer of themed decks. */
  readonly number: number;
  readonly kind: "cover" | "agenda" | "section" | "content" | "nav" | "disclaimer";
  /** Index into spec.slides, or null for the synthetic cover / 目录 / 导航 / 免责 pages. */
  readonly slide: number | null;
  /** Original slide indices this page covers (two when compact.ts merged a thin table + its chart). */
  readonly slides?: readonly number[];
  /** 1 for the first physical page of a slide, 2+ for continuation pages. */
  readonly part: number;
  readonly title: string;
  readonly kicker: string;
  readonly takeaway: string;
  readonly items: PageItem[];
  /** Cover: subtitle and text lines; section: its paragraph / note text; disclaimer: its statement. */
  readonly details: string[];
  /** Sources whose numbers this page shows (printed in the footer). */
  readonly sourceIds: string[];
  /** Speaker notes (PPTX puts them on the first physical page of a slide only). */
  readonly speakerNotes: string;
  /** Section pages only. */
  readonly section?: SectionDetail;
  /** D-9 navigation pages: the chapter titles and the 1-based chapter this page introduces. */
  readonly nav?: { readonly titles: readonly string[]; readonly current: number };
  /** Cover only (§12.7 #7): up to three numeric KPIs from the deck's first KPI block, drawn in the right column. */
  readonly coverMetrics?: readonly CoverMetric[];
}

export interface DeckPlanOptions {
  /** Mirrors PptxBuildOptions.resolveImage: an image it cannot resolve becomes a disclaimer note. Default: every image resolves. */
  readonly imageAvailable?: (path: string) => boolean;
}

export interface DeckPlan {
  readonly pages: PlannedPage[];
  readonly palette: Palette;
  /** Cover line 「数据截止 …」, or "" when the spec has no asOf. */
  readonly asOf: string;
  /** Theme requested: accent bar, page numbers, KPI cards, coloured cover / section pages. */
  readonly styled: boolean;
}
