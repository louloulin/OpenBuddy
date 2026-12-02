/**
 * D-3: physical page plan of a deck, the way buildPptx (index.ts) paginates it — synthetic cover, 目录 page,
 * section pages, continuation pages (「（续）」), one chart per page, tables cut by estimated row height —
 * with every block placed at its EMU box. The workbench preview (DeckPreview) draws from this plan so the
 * page count and the element types on each page match the exported PPTX. Pure and browser-safe.
 *
 * Keep in step with SlideCursor / renderCover / renderSection / renderAgenda / buildPptx in index.ts;
 * packages/services/test/office-pages.test.ts compares this plan against real buildPptx output.
 */
import type { PptxBlock, PptxSlideSpec, PptxSpec } from "./index.js";
import {
  type AgendaPlan, agendaLayout, BODY_BOTTOM, BODY_TOP, BODY_W, blockHeight, CAPTION_H, type CardsPlan, cardsLayout,
  type ComparePlan, compareLayout, type CoverMetric, GAP, isNumericCell, MARGIN, normalizePieSlices, paletteOf, type Palette, type PointsPlan, pointsLayout, type SectionLayout, sectionLayout,
  splitMetricValue, type SummaryPlan, summaryLayout, stackCardsLayout, tableFontSize, tableRowHeight,
} from "./layout.js";
import { arrowSteps, type CardItem, type RefinedBlock, type RefinedSlide, refineSlide, refinementEnabled, translateEnums } from "./refine.js";
import { compactSlides } from "./compact.js";
import {
  type ChainPlan, chainLayout, type DiagramPlan, flowChain, flowGraph, funnelFlow, layoutFlowGraph, layoutFunnel, layoutSankey,
  mermaidTable, sankeyFlow, stringOf, type TimelinePlan, timelineLayout,
} from "./diagram.js";
import { scatterXValues } from "./chart-xml.js";

/** Same caps as index.ts LIMITS. */
export const PAGE_LIMITS = { blocks: 12, bullets: 40, kpis: 6, tableRows: 500, slideTableRows: 14, slideTableCols: 12, chartCategories: 24, chartSeries: 6, agenda: 8 } as const;

export type NoteTone = "assumption" | "inference" | "disclaimer";
export const NOTE_LABEL: Readonly<Record<NoteTone, string>> = { assumption: "假设", inference: "推断", disclaimer: "声明" };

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

const cellText = (value: unknown): string => {
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "—";
  return stringOf(String(value ?? ""), 400) || "—";
};

/** Title without spaces / punctuation, for 「页标题 == 图表标题」 duplicate detection. */
const normalizedTitle = (value: string): string => String(value ?? "").replace(/[\s·:：\-—_/\\()（）【】[\]，,。.、；;！!？?]/gu, "").toLowerCase();

type SlideHead = Pick<PptxSlideSpec, "title" | "kicker" | "takeaway" | "speakerNotes">;

/** Height of the blocks below a chart (including the GAP each reserve adds), so a chart can leave room for its notes instead of pushing them onto an empty page. */
const trailingHeight = (blocks: readonly RefinedBlock[], from: number): number =>
  blocks.slice(from).reduce((sum, block) => {
    if (!block) return sum;
    const caption = "caption" in block && typeof block.caption === "string" && block.caption ? CAPTION_H : 0;
    return sum + blockHeight(block as PptxBlock) + caption + GAP;
  }, 0);

/** Free body space below which a page is left as it is (no stretching). */
const FILL_MIN = 457_200;
const TABLE_MAX_PT = 16;

/** The same table at a larger font with taller rows, filling up to `room` (header + rows; caption excluded). */
const stretchTable = (item: Extract<PageItem, { kind: "table" }>, room: number): Extract<PageItem, { kind: "table" }> => {
  const width = item.headers.length;
  const columnWidth = Math.floor(BODY_W / width);
  for (let pt = Math.min(TABLE_MAX_PT, item.fontPt + 4); pt >= item.fontPt; pt -= 1) {
    const headerH = tableRowHeight(item.headers, columnWidth, pt);
    const rows = item.rows.map((row) => tableRowHeight(row, columnWidth, pt));
    const natural = headerH + rows.reduce((sum, h) => sum + h, 0);
    if (natural > room) continue;
    // Spread only a little of the leftover over the rows: padding rows 1.5–2.5x turned sparse tables into
    // giant empty cells. Keep rows close to natural height; the spare becomes balanced whitespace instead.
    const extra = Math.floor((room - natural) / Math.max(1, rows.length + 1));
    const growth = rows.length <= 3 ? 0.32 : 0.2;
    const rowHeights = rows.map((h) => h + Math.min(extra, Math.floor(h * growth)));
    const header = headerH + Math.min(extra, Math.floor(headerH * 0.25));
    const h = header + rowHeights.reduce((sum, value) => sum + value, 0);
    return { ...item, fontPt: pt, headerH: header, rowHeights, h };
  }
  return item;
};

class Cursor {
  private page: { items: PageItem[]; sourceIds: Set<string>; part: number; whole: Set<PageItem> } | null = null;
  private y = BODY_TOP;
  private charted = false;
  private part = 0;

  constructor(private readonly out: PlannedPage[], private readonly sources: ReadonlySet<string>, private readonly spec: SlideHead, private readonly slide: number | null, private readonly indexes: readonly number[], private readonly options: DeckPlanOptions & { readonly styled?: boolean; readonly figureLabels?: string[] } = {}) {}

  private open() {
    if (this.page) return this.page;
    this.part += 1;
    this.page = { items: [], sourceIds: new Set(), part: this.part, whole: new Set() };
    this.y = BODY_TOP;
    this.charted = false;
    return this.page;
  }

  /**
   * #8: hands the page's free body space to its stretchable blocks (cards, comparison, conclusion cards,
   * whole tables, KPI cards, charts, mermaid chains) so short pages read like the samples instead of a band at the top.
   */
  private fill(): void {
    const page = this.page;
    if (!page || !page.items.length) return;
    let free = BODY_BOTTOM - (this.y - GAP);
    const stretchable = page.items.filter((item) =>
      item.kind === "cards" || item.kind === "compare" || item.kind === "summary" || item.kind === "kpi" || item.kind === "chart" || item.kind === "chain" || (item.kind === "table" && page.whole.has(item)));
    // Short bullet lists take a share too and become point bands (soft fill + accent bar).
    if (this.options.styled) stretchable.push(...page.items.filter((item) => item.kind === "bullets" && item.items.length <= 6));
    stretchable.sort((a, b) => page.items.indexOf(a) - page.items.indexOf(b));
    if (free < FILL_MIN || !stretchable.length) return;
    const solo = stretchable.length === 1;
    // 拉伸总量预算：任何一页的所有增长之和不得超过「正文底 − 拉伸前内容底」，保证不越界 / 不压页脚
    // （拉伸会把后续内容整体下移，必须统一受此上限约束）。
    const initialBottom = Math.max(...page.items.map((item) => item.y + item.h));
    let budget = Math.max(0, BODY_BOTTOM - initialBottom);
    let shift = 0;
    let left = stretchable.length;
    page.items = page.items.map((item) => {
      const moved = shift ? { ...item, y: item.y + shift } as PageItem : item;
      if (!stretchable.includes(item)) return moved;
      const share = Math.min(Math.floor(free / left), budget);
      left -= 1;
      let next: PageItem = moved;
      switch (moved.kind) {
        case "cards": {
          // D-9: a single short row of ≤4 cards becomes full-width stacked bands; 但给高度设上限，
          // 几张稀疏卡片不要被撑成整屏高（撑满反而更空）。剩余空白交给居中处理。
          const room = BODY_BOTTOM - moved.y;
          const target = solo ? Math.min(moved.h + share, 2_400_000) : moved.h + share;
          let plan = cardsLayout(moved.cards, target);
          if (solo && moved.plan.columns > 1 && moved.cards.length <= 4 && plan.height < room * 0.6) plan = stackCardsLayout(moved.cards, Math.min(target, room));
          next = { ...moved, plan, h: plan.height };
          break;
        }
        case "compare": { const plan = compareLayout(moved.sides, moved.h + share); next = { ...moved, plan, h: plan.height }; break; }
        case "summary": { const plan = summaryLayout(moved.cards, moved.h + share); next = { ...moved, plan, h: plan.height }; break; }
        case "kpi": next = { ...moved, h: Math.min(4_114_800, moved.h + share) }; break;
        case "table": next = stretchTable(moved, moved.h + share); break;
        case "chart": next = { ...moved, h: Math.min(4_572_000, moved.h + share) }; break;
        case "bullets": { const points = pointsLayout(moved.items, moved.h + share); if (points && points.height > moved.h) next = { ...moved, points, h: points.height }; break; }
        case "chain": { const plan = chainLayout(moved.plan.boxes.map((box) => box.text), Math.min(1_645_920, moved.plan.captionY + share)); next = { ...moved, plan, h: plan.height }; break; }
        default: break;
      }
      const grown = Math.max(0, next.h - moved.h);
      shift += grown;
      free -= grown;
      budget = Math.max(0, budget - grown);
      return next;
    });
    this.y += shift;
  }

  close(): void {
    if (!this.page) return;
    this.fill();
    // D-9 版式打磨: a page that is only a flow / timeline sits centred in the body instead of clinging to the top.
    const flow = this.page.items.length && this.page.items.some((item) => item.kind === "chain" || item.kind === "steps" || item.kind === "timeline" || item.kind === "diagram");
    const solid = this.page.items.some((item) => item.kind === "table" || item.kind === "chart" || item.kind === "image" || item.kind === "cards" || item.kind === "compare" || item.kind === "summary" || item.kind === "kpi");
    // 流程图/时间轴，以及孤立的数据页（表格 / 图表 + 说明）：把正文区剩余空白上下平分，消除头重脚轻。
    if (this.page.items.length && (flow || solid)) {
      const bottom = Math.max(...this.page.items.map((item) => item.y + item.h));
      const spare = BODY_BOTTOM - bottom;
      if (spare > FILL_MIN) {
        // 平分后底边 = bottom + spare/2 ≤ BODY_BOTTOM，绝不会压到页脚。
        const shift = Math.floor(spare / 2);
        this.page.items = this.page.items.map((item) => ({ ...item, y: item.y + shift }));
      }
    }
    const { spec } = this;
    this.out.push({
      number: this.out.length + 1,
      kind: this.slide === null && spec.title === "目录" ? "agenda" : "content",
      slide: this.slide,
      part: this.page.part,
      title: stringOf(spec.title, 200) + (this.page.part > 1 ? "（续）" : ""),
      kicker: spec.kicker ? stringOf(spec.kicker, 60) : "",
      takeaway: typeof spec.takeaway === "string" ? stringOf(spec.takeaway, 200) : "",
      items: this.page.items,
      details: [],
      sourceIds: [...this.page.sourceIds],
      speakerNotes: this.page.part === 1 && spec.speakerNotes ? stringOf(spec.speakerNotes, 8000) : "",
      ...(this.indexes.length > 1 ? { slides: this.indexes } : {}),
    });
    this.page = null;
  }

  private reserve(height: number, flexible = false, leave = 0): { page: NonNullable<Cursor["page"]>; y: number; height: number } {
    let page = this.open();
    const room = BODY_BOTTOM - this.y;
    if (height > room && this.y > BODY_TOP && (!flexible || room < 1_828_800)) {
      this.close();
      page = this.open();
    }
    const available = BODY_BOTTOM - this.y;
    // `leave` keeps room for the blocks after a flexible chart so they do not spill onto an empty page.
    const usable = Math.max(0, available - leave);
    const used = Math.floor(flexible
      ? Math.max(Math.min(usable, height * 1.4), Math.min(height, usable))
      : Math.min(height, available));
    const y = this.y;
    this.y += used + GAP;
    return { page, y, height: used };
  }

  private source(id: unknown): void {
    if (typeof id === "string" && this.sources.has(id)) this.page?.sourceIds.add(id);
  }

  bullets(items: readonly unknown[]): void {
    const clean = items.map((item) => stringOf(String(item), 1000)).filter(Boolean).slice(0, PAGE_LIMITS.bullets);
    if (!clean.length) return;
    const { page, y, height } = this.reserve(blockHeight({ kind: "bullets", items: clean }));
    page.items.push({ kind: "bullets", y, h: height, items: clean });
  }

  paragraph(text: string): void {
    const value = stringOf(text, 4000);
    if (!value) return;
    const { page, y, height } = this.reserve(blockHeight({ kind: "paragraph", text: value }));
    page.items.push({ kind: "paragraph", y, h: height, text: value });
  }

  note(text: string, tone: NoteTone): void {
    const body = stringOf(text, 1000);
    const { page, y, height } = this.reserve(blockHeight({ kind: "note", text: `${NOTE_LABEL[tone]}｜${body}` }));
    page.items.push({ kind: "note", y, h: height, tone, text: body });
  }

  table(block: Extract<PptxBlock, { kind: "table" }>): void {
    const headers = (Array.isArray(block.headers) ? block.headers : []).slice(0, PAGE_LIMITS.slideTableCols).map(cellText);
    const width = Math.max(headers.length, ...(Array.isArray(block.rows) ? block.rows : []).map((row) => (Array.isArray(row) ? Math.min(row.length, PAGE_LIMITS.slideTableCols) : 0)));
    if (!width) return;
    const rows = (Array.isArray(block.rows) ? block.rows : []).slice(0, PAGE_LIMITS.tableRows).map((row) => Array.from({ length: width }, (_, index) => cellText(Array.isArray(row) ? row[index] : "")));
    const fontPt = tableFontSize(width);
    const columnWidth = Math.floor(BODY_W / width);
    const numeric = Array.from({ length: width }, (_, column) => rows.length > 0 && rows.every((row) => row[column] === "—" || isNumericCell(row[column]!)) && rows.some((row) => row[column] !== "—"));
    const header = headers.concat(Array.from({ length: Math.max(0, width - headers.length) }, () => ""));
    const headerH = tableRowHeight(header, columnWidth, fontPt);
    const rowH = rows.map((row) => tableRowHeight(row, columnWidth, fontPt));
    const captionText = block.caption ? stringOf(block.caption, 200) : "";
    const captionH = captionText ? CAPTION_H : 0;
    let start = 0;
    do {
      const caption = start === 0 ? captionH : 0;
      const fits = (room: number): number => {
        let used = headerH + caption;
        let count = 0;
        while (start + count < rows.length && count < PAGE_LIMITS.slideTableRows && used + rowH[start + count]! <= room) used += rowH[start + count++]!;
        return count;
      };
      let count = fits(BODY_BOTTOM - this.y);
      if (!count && rows.length && this.y > BODY_TOP) {
        this.close();
        count = fits(BODY_BOTTOM - BODY_TOP);
      }
      if (!count && rows.length) count = 1;
      const heights = rowH.slice(start, start + count);
      const tableH = headerH + heights.reduce((sum, h) => sum + h, 0);
      const { page, y } = this.reserve(tableH + caption);
      const tableItem: PageItem = { kind: "table", y, h: tableH, headers: header, rows: rows.slice(start, start + count), numeric, fontPt, rowHeights: heights, headerH, caption: caption ? captionText : "", continued: start > 0 };
      page.items.push(tableItem);
      if (start === 0 && count === rows.length) page.whole.add(tableItem);
      this.source(block.sourceId);
      start += count;
    } while (start < rows.length);
  }

  kpi(items: Extract<PptxBlock, { kind: "kpi" }>["items"], sourceId?: string): void {
    const usable = (Array.isArray(items) ? items : []).slice(0, PAGE_LIMITS.kpis);
    if (!usable.length) return;
    const { page, y, height } = this.reserve(blockHeight({ kind: "kpi" }));
    page.items.push({ kind: "kpi", y, h: height, items: usable.map((item) => ({ value: stringOf(String(item.value ?? "—"), 40), label: stringOf(String(item.label ?? ""), 60), delta: item.delta ? stringOf(String(item.delta), 80) : "" })) });
    this.source(sourceId);
  }

  chart(block: ChartBlock, following = 0): void {
    let categories = (Array.isArray(block.categories) ? block.categories : []).slice(0, PAGE_LIMITS.chartCategories).map((item) => stringOf(String(item), 60));
    const round = block.chartType === "pie" || block.chartType === "doughnut";
    let series = (Array.isArray(block.series) ? block.series : []).slice(0, round ? 1 : PAGE_LIMITS.chartSeries)
      .map((entry) => ({ name: stringOf(String(entry?.name ?? ""), 60) || "系列", values: categories.map((_, index) => Number(entry?.values?.[index])) }))
      .filter((entry) => entry.values.every((value) => Number.isFinite(value)));
    if (!categories.length || !series.length) {
      this.note(`图表「${stringOf(block.title, 80)}」缺少可绘制的数据，未生成。`, "disclaimer");
      return;
    }
    // Pie / doughnut slices sort large → small and fold the tail into 「其他」 so the ring stays readable.
    if (round) {
      const pie = normalizePieSlices(categories, series);
      if (!pie) {
        this.note(`图表「${stringOf(block.title, 80)}」缺少可绘制的数据，未生成。`, "disclaimer");
        return;
      }
      categories = pie.categories;
      series = [{ name: pie.name, values: pie.values }];
    }
    if (this.charted) this.close();
    // D-9: figure number (「图 n-m」) when the deck asks for it, else the block's own caption.
    const figure = this.options.figureLabels?.shift();
    const unitText = block.unit ? `（${stringOf(block.unit, 16)}）` : "";
    const caption = figure
      ? `图 ${figure}　${stringOf(block.title, 100)}${unitText}`
      : block.caption ? stringOf(block.caption, 200) : "";
    // §12.7 #9: a chart whose title repeats the page title gets no in-chart title (the page header owns it).
    const chartTitle = stringOf(block.title, 120);
    const slideTitle = stringOf(this.spec.title, 200);
    const hideTitle = Boolean(chartTitle) && (normalizedTitle(chartTitle) === normalizedTitle(slideTitle) || (chartTitle.length >= 4 && slideTitle.includes(chartTitle)));
    const natural = blockHeight(block) + (caption ? CAPTION_H : 0);
    // Keep room for the blocks after the chart; a chart may shrink (down to a readable floor) to make
    // room for its notes on the same page instead of pushing them onto an empty page.
    const available = BODY_BOTTOM - this.y;
    const leave = following > 0 && following + 1_600_000 <= available ? following : 0;
    const { page, y, height } = this.reserve(natural, true, leave);
    this.charted = true;
    const chartH = caption ? Math.max(blockHeight(block), height - CAPTION_H) : height;
    const withX = block.chartType === "scatter"
      ? series.map((entry, index) => ({ ...entry, x: scatterXValues({ categories }, { values: entry.values, x: Array.isArray(block.series?.[index]?.x) ? block.series[index]!.x!.map(Number) : undefined }) }))
      : series;
    page.items.push({ kind: "chart", y, h: chartH, block, categories, series: withX, caption, ...(figure ? { figure } : {}), ...(hideTitle ? { hideTitle } : {}) });
    this.source(block.sourceId);
  }

  image(block: Extract<PptxBlock, { kind: "image" }>): void {
    if (this.options.imageAvailable && !this.options.imageAvailable(String(block.path ?? ""))) {
      this.note(`图片「${stringOf(block.alt ?? block.path, 120)}」未导出（路径不在工作区或不可读）。`, "disclaimer");
      return;
    }
    const { page, y, height } = this.reserve(blockHeight(block), true);
    page.items.push({ kind: "image", y, h: height, path: stringOf(String(block.path ?? ""), 400), alt: stringOf(String(block.alt ?? ""), 200) });
  }

  agenda(titles: readonly string[], descriptions: readonly string[] = []): void {
    if (!titles.length) return;
    const plan = agendaLayout(titles.length, BODY_BOTTOM - BODY_TOP);
    const { page, y } = this.reserve(plan.height);
    page.items.push({ kind: "agenda", y, h: plan.height, titles: [...titles], columns: plan.columns, perColumn: plan.perColumn, plan, descriptions: titles.map((_, index) => descriptions[index] ?? "") });
  }

  cards(block: Extract<RefinedBlock, { kind: "cards" }>): void {
    if (!block.cards.length) return;
    const plan = cardsLayout(block.cards);
    const caption = block.caption ? stringOf(block.caption, 200) : "";
    const { page, y } = this.reserve(plan.height + (caption ? CAPTION_H : 0));
    page.items.push({ kind: "cards", y, h: plan.height, plan, cards: block.cards, caption });
    this.source(block.sourceId);
  }

  compare(block: Extract<RefinedBlock, { kind: "compare" }>): void {
    const plan = compareLayout(block.sides);
    const caption = block.caption ? stringOf(block.caption, 200) : "";
    const { page, y } = this.reserve(plan.height + (caption ? CAPTION_H : 0));
    page.items.push({ kind: "compare", y, h: plan.height, plan, sides: block.sides, caption });
    this.source(block.sourceId);
  }

  summary(block: Extract<RefinedBlock, { kind: "summary" }>): void {
    if (!block.cards.length) return;
    const plan = summaryLayout(block.cards);
    const { page, y } = this.reserve(plan.height);
    page.items.push({ kind: "summary", y, h: plan.height, plan, cards: block.cards });
  }

  steps(steps: readonly string[]): void {
    const plan = chainLayout(steps);
    const { page, y } = this.reserve(plan.captionY);
    page.items.push({ kind: "steps", y, h: plan.captionY, plan });
  }

  mermaid(block: Extract<PptxBlock, { kind: "mermaid" }>, palette: Palette): void {
    const caption = block.caption ? stringOf(block.caption, 120) : "";
    const chain = flowChain(block.source);
    if (chain) {
      const plan = chainLayout(chain);
      const { page, y } = this.reserve(plan.height);
      page.items.push({ kind: "chain", y, h: plan.height, plan, caption });
      return;
    }
    const graph = flowGraph(block.source);
    const graphPlan = graph && layoutFlowGraph(graph, palette);
    if (graphPlan) {
      const { page, y } = this.reserve(graphPlan.height + CAPTION_H);
      page.items.push({ kind: "diagram", y, h: graphPlan.height, plan: graphPlan, caption, diagram: "graph" });
      return;
    }
    const sankey = sankeyFlow(block.source);
    const sankeyPlan = sankey && layoutSankey(sankey, palette);
    if (sankey && sankeyPlan) {
      const { page, y } = this.reserve(sankeyPlan.height + CAPTION_H);
      page.items.push({ kind: "diagram", y, h: sankeyPlan.height, plan: sankeyPlan, caption, diagram: "sankey" });
      this.table({ kind: "table", headers: ["来源", "去向", "数值"], rows: sankey.links.map((link) => [link.from, link.to, link.raw]), caption: "桑基图数据" });
      return;
    }
    const funnel = funnelFlow(block.source);
    const funnelPlan = funnel && layoutFunnel(funnel, palette);
    if (funnel && funnelPlan) {
      const { page, y } = this.reserve(funnelPlan.height + CAPTION_H);
      page.items.push({ kind: "diagram", y, h: funnelPlan.height, plan: funnelPlan, caption, diagram: "funnel" });
      this.table({ kind: "table", headers: ["阶段", "数值"], rows: funnel.map((stage) => [stage.label, stage.value]), caption: "漏斗数据" });
      return;
    }
    const table = mermaidTable(block.source);
    if (table && table.headers[0] === "时间") {
      const plan = timelineLayout(table.rows);
      const { page, y } = this.reserve(plan.height);
      page.items.push({ kind: "timeline", y, h: plan.height, plan, caption });
      if (plan.rest.length) this.table({ kind: "table", headers: ["时间", "事件"], rows: plan.rest as (string | number)[][], caption: `时间轴其余 ${plan.rest.length} 项；PPTX 以数据表呈现` });
      return;
    }
    if (table) {
      this.table({ kind: "table", headers: table.headers, rows: table.rows, caption: `${caption ? `${caption}；` : ""}图形在工作台预览（DeckPreview）中渲染，PPTX 以数据表呈现` });
      return;
    }
    this.note(`${caption ? `${caption}：` : ""}流程图在工作台预览（DeckPreview）中渲染，PPTX 导出保留文字说明。`, "inference");
  }
}

const coverPage = (out: PlannedPage[], spec: PptxSpec, slideSpec: RefinedSlide | null, slide: number | null, coverMetrics: readonly CoverMetric[]): void => {
  const details = [
    spec.subtitle ? stringOf(spec.subtitle, 200) : "",
    ...(slideSpec?.blocks ?? []).flatMap((block) => (block.kind === "paragraph" ? [stringOf(block.text, 400)] : block.kind === "bullets" ? block.items.map((item) => stringOf(String(item), 200)) : [])),
    ...(slideSpec?.bullets ?? []).map((item) => stringOf(String(item), 200)),
  ].filter(Boolean);
  out.push({
    number: out.length + 1, kind: "cover", slide, part: 1, title: stringOf(slideSpec?.title ?? spec.title ?? "", 200), kicker: "", takeaway: "",
    items: [], details, sourceIds: [], speakerNotes: slideSpec?.speakerNotes ? stringOf(slideSpec.speakerNotes, 8000) : "",
    ...(coverMetrics.length ? { coverMetrics } : {}),
  });
};

/** First KPI block in the deck (preferring the cover slide's own), reduced to its first three numeric items. */
const coverKpiMetrics = (cover: RefinedSlide | null, slides: readonly (RefinedSlide | null)[]): CoverMetric[] => {
  const kpiOf = (item: RefinedSlide | null): Extract<RefinedBlock, { kind: "kpi" }> | null =>
    item?.blocks?.find((block): block is Extract<RefinedBlock, { kind: "kpi" }> => Boolean(block) && block.kind === "kpi") ?? null;
  const block = kpiOf(cover) ?? slides.map(kpiOf).find((candidate): candidate is Extract<RefinedBlock, { kind: "kpi" }> => candidate !== null) ?? null;
  if (!block) return [];
  const metrics: CoverMetric[] = [];
  for (const item of block.items) {
    const split = splitMetricValue(String(item?.value ?? ""));
    // Non-numeric values (「成长期」, 「—」) get no big-number treatment.
    if (!/^[-+]?\d/u.test(split.value)) continue;
    metrics.push({
      value: split.value,
      unit: split.unit,
      label: stringOf(item?.label, 60),
      delta: item?.delta ? stringOf(item.delta, 80) : "",
      hero: metrics.length === 0,
    });
    if (metrics.length === 3) break;
  }
  return metrics;
};

const SECTION_POINTS = 5;

const sectionPage = (out: PlannedPage[], slideSpec: RefinedSlide, slide: number, ordinal: number, pointTitles: readonly string[]): void => {
  const texts = (slideSpec.blocks ?? []).flatMap((block) => (block.kind === "paragraph" || block.kind === "note" ? [stringOf(block.text, 600)] : [])).filter(Boolean);
  // The first 「A → B → C」 paragraph becomes the chapter's step chain; the rest stays as text.
  let steps: string[] = [];
  const text = texts.filter((value) => {
    const found = steps.length ? null : arrowSteps(value);
    if (found) steps = found;
    return !found;
  });
  const title = stringOf(slideSpec.title, 200);
  const points = pointTitles.slice(0, SECTION_POINTS).map((point) => stringOf(point, 80));
  const layout = sectionLayout(title, points.length, steps.length > 0);
  out.push({
    number: out.length + 1, kind: "section", slide, part: 1, title, kicker: slideSpec.kicker ? stringOf(slideSpec.kicker, 60) : "", takeaway: "",
    items: [], details: text, sourceIds: [], speakerNotes: "",
    section: { number: String(ordinal).padStart(2, "0"), points, steps, layout, chain: steps.length ? chainLayout(steps) : null },
  });
};

/** Titles of the content slides after each section slide, up to the next section (keyed by slide index). */
const sectionPoints = (slides: readonly unknown[]): Map<number, string[]> => {
  const map = new Map<number, string[]>();
  let current: string[] | null = null;
  slides.forEach((item, index) => {
    if (!item || typeof item !== "object") return;
    const slide = item as PptxSlideSpec;
    if (slide.layout === "section") {
      current = [];
      map.set(index, current);
    } else if (slide.layout === "cover") current = null;
    else if (current && typeof slide.title === "string" && slide.title.trim()) current.push(translateEnums(slide.title).text);
  });
  return map;
};

/** The physical pages buildPptx would write for this spec. Malformed slides are skipped the same way. */
export function planDeckPages(spec: PptxSpec, options: DeckPlanOptions = {}): DeckPlan {
  const palette = paletteOf(spec.theme);
  const styled = spec.theme !== undefined && spec.theme !== null;
  const rawSlides = Array.isArray(spec.slides) ? spec.slides : [];
  const sources = new Set((Array.isArray(spec.sources) ? spec.sources : []).filter((source) => source && typeof source.id === "string").map((source) => source.id));
  const refine = refinementEnabled(spec);
  // #8: content-aware rewrite (refine.ts) before pagination; autoLayout: false keeps the plain layout.
  // §12.7 #9: decide merge pairs on the authored slides first, so a small table that refine would turn
  // into cards can stay a table and be merged with its same-topic chart.
  const authored = rawSlides.map((item) => (item && typeof item === "object" ? (item as unknown as RefinedSlide) : null));
  const authoredEntries = compactSlides(authored);
  const keepTables = new Set(authoredEntries.flatMap((entry) => (entry.indexes.length > 1 ? [entry.indexes[0]!] : [])));
  const refined: Array<RefinedSlide | null> = rawSlides.map((item, index) => (item && typeof item === "object" ? (refine ? refineSlide(item, sources, { keepTables: keepTables.has(index) }) : item) : null));
  // A thin 「表」 slide followed by its same-topic 「图」 slide becomes one page, so the deck loses the
  // half-empty pages without dropping content. Every entry keeps its original slide indices.
  const entries = compactSlides(refined);
  const slides: Array<RefinedSlide | null> = entries.map((entry) => entry.slide);
  const points = refine ? sectionPoints(rawSlides) : new Map<number, string[]>();
  const pages: PlannedPage[] = [];
  const hasCover = Boolean(entries[0]?.slide && entries[0].slide.layout === "cover");
  // §12.7 #7: the cover's right-hand numbers come from the deck's first KPI block (the cover's own first).
  const coverMetrics = coverKpiMetrics(slides.find((item) => item && item.layout === "cover") ?? null, slides);
  const sectionIndexes = entries.flatMap((entry, index) => (entry.slide && entry.slide.layout === "section" && stringOf(entry.slide.title, 80) ? [index] : []));
  const allSectionTitles = sectionIndexes.map((index) => stringOf(slides[index]!.title, 80));
  // §12.7 #9: an authored 「目录」 page already lists the chapters; do not add a synthetic agenda on top.
  const hasAuthoredAgenda = rawSlides.some((item) => item && typeof item === "object" && typeof (item as PptxSlideSpec).title === "string" && /^目录/u.test((item as PptxSlideSpec).title!.trim()));
  const sectionTitles = spec.agenda === true && !hasAuthoredAgenda ? allSectionTitles : [];
  const sectionNotes = sectionIndexes.map((index) => (points.get(entries[index]!.indexes[0]!) ?? []).slice(0, 3).join("、"));
  // D-9: chapter ordinal per slide (0 for slides before the first section), for 「图 n-m」 numbering.
  const chapterOf = new Map<number, number>();
  let chapter = 0;
  slides.forEach((item, index) => {
    if (item && item.layout === "section") chapter += 1;
    chapterOf.set(index, chapter);
  });
  const figureCount = new Map<number, number>();
  const figureLabelsFor = (item: RefinedSlide, index: number): string[] | undefined => {
    if (!spec.figureNumbering) return undefined;
    const scope = chapterOf.get(index) ?? 0;
    const labels: string[] = [];
    let count = figureCount.get(scope) ?? 0;
    for (const block of item.blocks ?? []) {
      if (block && block.kind === "chart") {
        count += 1;
        labels.push(`${scope}-${count}`);
      }
    }
    figureCount.set(scope, count);
    return labels;
  };
  const navPage = (current: number): void => {
    pages.push({
      number: pages.length + 1, kind: "nav", slide: null, part: 1, title: "导航", kicker: "CONTENTS", takeaway: "",
      items: [], details: [], sourceIds: [], speakerNotes: "", nav: { titles: allSectionTitles, current },
    });
  };
  let agendaDone = sectionTitles.length < 2;
  const agenda = () => {
    if (agendaDone) return;
    agendaDone = true;
    const cursor = new Cursor(pages, sources, { title: "目录", kicker: "CONTENTS" }, null, []);
    cursor.agenda(sectionTitles.slice(0, PAGE_LIMITS.agenda), sectionNotes);
    cursor.close();
  };
  if (spec.title && !hasCover) {
    coverPage(pages, spec, null, null, coverMetrics);
    agenda();
  }
  entries.forEach((entry, index) => {
    const item = entry.slide;
    if (!item || typeof item !== "object") return;
    const first = entry.indexes[0] ?? null;
    if (item.layout !== "cover") agenda();
    if (item.layout === "cover") {
      coverPage(pages, spec, item, first, coverMetrics);
      agenda();
      return;
    }
    if (item.layout === "section") {
      const ordinal = sectionIndexes.indexOf(index) + 1 || 1;
      if (spec.navigation === true && allSectionTitles.length >= 2) navPage(ordinal);
      sectionPage(pages, item, first ?? index, ordinal, points.get(first ?? index) ?? []);
      return;
    }
    const figureLabels = figureLabelsFor(item, index);
    const cursor = new Cursor(pages, sources, item, first, entry.indexes, { ...options, styled, ...(figureLabels ? { figureLabels } : {}) });
    const blocks = Array.isArray(item.blocks) ? item.blocks.slice(0, PAGE_LIMITS.blocks) : [];
    const legacy = Array.isArray(item.bullets) ? item.bullets : [];
    if (legacy.length) cursor.bullets(legacy);
    for (const [blockIndex, block] of blocks.entries()) {
      if (!block || typeof block !== "object") continue;
      switch (block.kind) {
        case "bullets": cursor.bullets(Array.isArray(block.items) ? block.items : []); break;
        case "paragraph": cursor.paragraph(String(block.text ?? "")); break;
        case "note": cursor.note(String(block.text ?? ""), block.tone in NOTE_LABEL ? block.tone : "disclaimer"); break;
        case "table": cursor.table(block); break;
        case "kpi": cursor.kpi(block.items, block.sourceId); break;
        case "chart": cursor.chart(block, trailingHeight(blocks, blockIndex + 1)); break;
        case "image": cursor.image(block); break;
        case "mermaid": cursor.mermaid(block, palette); break;
        case "cards": cursor.cards(block); break;
        case "compare": cursor.compare(block); break;
        case "summary": cursor.summary(block); break;
        case "steps": cursor.steps(block.steps); break;
        default: break;
      }
    }
    if (!legacy.length && !blocks.length) cursor.paragraph(" ");
    cursor.close();
  });
  // D-9: closing disclaimer page (opt-in; string = the statement, true = default wording).
  if (spec.disclaimer !== undefined && spec.disclaimer !== false) {
    const statement = typeof spec.disclaimer === "string" && spec.disclaimer.trim() ? stringOf(spec.disclaimer.trim(), 2000) : DEFAULT_DISCLAIMER;
    pages.push({
      number: pages.length + 1, kind: "disclaimer", slide: null, part: 1, title: "免责声明", kicker: "DISCLAIMER", takeaway: "",
      items: [], details: [statement], sourceIds: [], speakerNotes: "",
    });
  }
  return { pages, palette, styled, asOf: spec.asOf ? `数据截止 ${stringOf(spec.asOf, 20)}` : "" };
}

/** Default disclaimers wording for `disclaimer: true`. */
export const DEFAULT_DISCLAIMER =
  "本报告基于公开资料整理，数据以标注来源为准；文中估算、假设与推演仅作分析参考，不构成任何投资建议或承诺，读者应自行判断并承担相应风险。";

/** Left edge of the body column (all blocks start here). */
export const BODY_X = MARGIN;
