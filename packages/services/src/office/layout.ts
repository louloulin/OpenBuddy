/**
 * Slide geometry, theme palettes and text-fit estimates shared by the PPTX exporter (index.ts) and the
 * workbench deck preview (D-3: the preview measures with the same numbers the export uses).
 *
 * Pure and dependency-free so a browser bundle can import it: no Node APIs, no officegen.
 * All lengths are EMU (914 400 per inch, 12 700 per point) on a 16:9 widescreen slide.
 */

/** Visual presets (palette, cover / section styling); every preset keeps the same layout geometry. */
export type PptxTheme = "business" | "tech" | "academic" | "minimal";
export const PPTX_THEMES: readonly PptxTheme[] = ["business", "tech", "academic", "minimal"];

export const PT = 12_700;
export const SLIDE_W = 12_192_000;
export const SLIDE_H = 6_858_000;
export const MARGIN = 457_200;
export const BODY_W = SLIDE_W - MARGIN * 2;
export const BODY_TOP = 1_325_880;
export const BODY_BOTTOM = SLIDE_H - 502_920;
export const GAP = 137_160;
export const KICKER_Y = 228_600;
export const KICKER_H = 320_040;
/** Title area: from the bottom of the kicker to the accent rule. */
export const TITLE_Y = KICKER_Y + KICKER_H;
export const TITLE_H = 731_520;
export const CAPTION_H = 274_320;
/** Cover metric column on the right (reference decks: 3 big numbers beside the title). */
export const COVER_METRIC_W = 2_286_000;
export const COVER_METRIC_X = SLIDE_W - MARGIN - COVER_METRIC_W;
export const COVER_METRIC_TOP = 1_212_000;

/** One big number on the cover: the value split from its unit, a label above and a note below. */
export interface CoverMetric {
  /** Number part (「150.7」), printed large. */
  readonly value: string;
  /** Unit / suffix (「亿美元」「%」), printed in the highlight colour. */
  readonly unit: string;
  readonly label: string;
  readonly delta: string;
  /** First metric: printed at 64pt; the rest at 32pt. */
  readonly hero: boolean;
}

/**
 * Splits a KPI value into its number and unit so the cover / KPI cards can print the number large and
 * the unit small («150.7 亿美元» → number 150.7, unit 亿美元; «28.5%» → 28.5, %). Values without a leading
 * number come back whole with an empty unit.
 */
export const splitMetricValue = (value: string): { value: string; unit: string } => {
  const match = /^\s*([-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(.*)$/u.exec(String(value ?? ""));
  if (!match) return { value: String(value ?? "").trim(), unit: "" };
  return { value: match[1]!, unit: (match[2] ?? "").trim() };
};
/** Short alias used by the tests / callers that split a KPI value into number + unit. */
export const splitValue = splitMetricValue;
/** Tallest diagram that still leaves room for its caption on an empty slide. */
export const DIAGRAM_MAX_H = BODY_BOTTOM - BODY_TOP - CAPTION_H;
/** Footer (sources, page number) baseline box. */
export const FOOTER_Y = SLIDE_H - 457_200;
export const FOOTER_H = 320_040;
export const PAGE_NO_W = 640_080;
export const FONT = "Microsoft YaHei";

/** Body text (bullets, paragraphs): size and line pitch. The samples set body copy at 12–14pt. */
export const BODY_PT = 14;
export const BODY_LINE = 280_035;
export const NOTE_PT = 12;
export const NOTE_LINE = 274_320;

export const COLOR = {
  ink: "1F2937",
  muted: "6B7280",
  accent: "1F4E79",
  headerText: "FFFFFF",
  rowAlt: "F3F6FA",
  kpiFill: "EEF3F9",
  assumption: "FFF4E5",
  inference: "EAF2FB",
  disclaimer: "F3F4F6",
  link: "A9BCD6",
} as const;

/**
 * Theme palette. Content slides stay light in every theme (ink / muted / note fills are shared) so tables,
 * charts and diagrams read the same; the theme changes accents, chart series and the cover / section look.
 */
export interface Palette {
  readonly accent: string;
  readonly accent2: string;
  readonly soft: string;
  readonly rowAlt: string;
  readonly link: string;
  /** Emphasis colour for numbers / units / deltas (gold on the reference decks). */
  readonly highlight: string;
  readonly series: readonly string[];
  readonly coverBg: string;
  readonly coverText: string;
  readonly coverMuted: string;
  readonly coverAccent: string;
  readonly sectionBg: string;
  readonly sectionText: string;
  readonly sectionMuted: string;
}

export const THEMES: Readonly<Record<PptxTheme, Palette>> = {
  // The original navy palette; accent / soft / rowAlt / link are unchanged.
  business: {
    accent: COLOR.accent, accent2: "2E75B6", soft: COLOR.kpiFill, rowAlt: COLOR.rowAlt, link: COLOR.link,
    highlight: "C8A45D",
    series: ["1F4E79", "2E75B6", "9DC3E6", "F4B183", "A9D18E", "FFD966"],
    coverBg: "1F4E79", coverText: "FFFFFF", coverMuted: "D6E4F0", coverAccent: "C8A45D",
    sectionBg: "EEF3F9", sectionText: "1F4E79", sectionMuted: COLOR.muted,
  },
  tech: {
    accent: "0369A1", accent2: "0891B2", soft: "E0F2FE", rowAlt: "F0F9FF", link: "7DD3FC",
    highlight: "22D3EE",
    series: ["0369A1", "06B6D4", "8B5CF6", "22C55E", "F59E0B", "EC4899"],
    coverBg: "0F172A", coverText: "F8FAFC", coverMuted: "94A3B8", coverAccent: "22D3EE",
    sectionBg: "0F172A", sectionText: "F8FAFC", sectionMuted: "94A3B8",
  },
  academic: {
    accent: "7F1D1D", accent2: "B45309", soft: "F7F1EA", rowAlt: "FAF7F2", link: "D6B9A6",
    highlight: "B45309",
    series: ["7F1D1D", "B45309", "4B5563", "15803D", "1D4ED8", "A16207"],
    coverBg: "FAF7F2", coverText: "7F1D1D", coverMuted: "57534E", coverAccent: "B45309",
    sectionBg: "FAF7F2", sectionText: "7F1D1D", sectionMuted: "57534E",
  },
  minimal: {
    accent: "111827", accent2: "4B5563", soft: "F3F4F6", rowAlt: "F9FAFB", link: "D1D5DB",
    highlight: "2563EB",
    series: ["111827", "6B7280", "2563EB", "9CA3AF", "374151", "D1D5DB"],
    coverBg: "FFFFFF", coverText: "111827", coverMuted: COLOR.muted, coverAccent: "2563EB",
    sectionBg: "FFFFFF", sectionText: "111827", sectionMuted: COLOR.muted,
  },
};

export const paletteOf = (theme: unknown): Palette =>
  typeof theme === "string" && Object.hasOwn(THEMES, theme) ? THEMES[theme as PptxTheme] : THEMES.business;

/** Text-box / table-cell inset on both sides (0.1" each, the OOXML default). */
export const TEXT_INSET = 182_880;

/** CJK punctuation that renderers never place at the start of a line. */
const NO_LINE_START = /^[，。、；：！？）》」』】〕…—％]$/u;

/**
 * Wrapped line count for text set in a box `width` EMU wide: CJK and full-width glyphs take a full em,
 * other glyphs about half. Character-count limits underestimate Chinese text, which then overflows.
 */
export const wrappedLines = (value: string, width: number, fontPt: number): number => {
  const perLine = Math.max(1, (width - TEXT_INSET) / (fontPt * PT));
  return value.split("\n").reduce((sum, line) => {
    // Fill lines greedily the way renderers do: a CJK glyph may break anywhere, a Latin/digit run moves
    // to the next line whole, so the slack at each line end is counted instead of averaged away.
    let lines = 1;
    let used = 0;
    let previous = 0;
    for (const token of line.match(/[\u2e80-\u{10ffff}]|[^\u2e80-\u{10ffff}\s]+|\s+/gu) ?? []) {
      const space = /^\s+$/.test(token);
      // Spaces set at about 0.3em in YaHei / PingFang (measured in Keynote), other Latin glyphs about half.
      const ems = (token.codePointAt(0) ?? 0) >= 0x2e80 ? 1 : token.length * (space ? 0.3 : 0.55);
      if (space) {
        used = Math.min(perLine, used + ems);
        previous = 0;
        continue;
      }
      if (used > 0 && used + ems > perLine) {
        lines += 1;
        // Line-start rule (kinsoku): closing punctuation may not begin a line, so the glyph before it
        // moves down with it.
        used = NO_LINE_START.test(token) && previous <= perLine - ems ? previous : 0;
      }
      previous = ems;
      const extra = Math.max(0, Math.ceil(ems / perLine) - 1);
      lines += extra;
      used += ems - extra * perLine;
    }
    return sum + lines;
  }, 0);
};

/**
 * Minimum table row height; rows with wrapped cells grow by one line each. Keynote renders CJK table text
 * at about 1.5x the font size per line (measured on a 14pt calibration table), so estimate with that.
 */
export const TABLE_ROW_H = 338_328;
export const tableRowHeight = (cells: readonly string[], columnWidth: number, fontPt: number): number =>
  Math.max(TABLE_ROW_H, Math.max(...cells.map((cell) => wrappedLines(cell, columnWidth, fontPt))) * Math.round(fontPt * PT * 1.5) + 91_440);

/** Table text size by column count (the samples set tables at 10–12pt). */
export const tableFontSize = (columns: number): number => (columns > 8 ? 10 : columns > 5 ? 11 : 12);

/** A cell that reads as a number (1,234 / -5.2% / ¥3.1亿 is not) is right-aligned so digits line up. */
export const isNumericCell = (value: string | number): boolean =>
  typeof value === "number" ? Number.isFinite(value) : /^[-+]?\d[\d,]*(\.\d+)?%?$/.test(value.trim());

/** The block fields height estimates read; every PptxBlock satisfies it. */
export type LayoutBlock =
  | { kind: "bullets"; items: readonly unknown[] }
  | { kind: "paragraph"; text: string }
  | { kind: "note"; text: string }
  | { kind: "kpi" | "mermaid" | "chart" | "image" | "table" };

/** Estimated height (EMU) a block needs; charts and images take what is left. Tables are measured row by row. */
export const blockHeight = (block: LayoutBlock): number => {
  switch (block.kind) {
    case "bullets":
      return block.items.reduce<number>((sum, item) => sum + wrappedLines(`• ${String(item)}`, BODY_W, BODY_PT) * BODY_LINE, 0) + 91_440;
    case "paragraph":
      return wrappedLines(block.text, BODY_W, BODY_PT) * BODY_LINE + 91_440;
    case "kpi":
      return 1_097_280;
    case "note":
      return wrappedLines(block.text, BODY_W, NOTE_PT) * NOTE_LINE + 137_160;
    case "mermaid":
      return 548_640;
    case "chart":
      return 2_743_200;
    case "image":
      return 2_286_000;
    default:
      return 0;
  }
};

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface TitleLayout {
  readonly title: Box & { readonly fontPt: number };
  /** Conclusion sentence under the title, when the slide has one. */
  readonly takeaway: (Box & { readonly fontPt: number }) | null;
  /** Short accent rule under the title area (themed decks). */
  readonly rule: Box;
}

/**
 * Title area of a content slide. Without a takeaway the title gets the whole band (24pt, 20pt when it
 * wraps); with one, the title takes the upper line (22pt / 18pt) and the conclusion sentence the lower
 * (13pt / 12pt). Either way the band ends above BODY_TOP, so body blocks never move.
 */
export const titleLayout = (title: string, takeaway?: string): TitleLayout => {
  const rule = { x: MARGIN, y: TITLE_Y + TITLE_H + 9_144, w: 822_960, h: 27_432 };
  if (!takeaway) {
    const fontPt = wrappedLines(title, BODY_W, 28) > 1 ? 20 : 28;
    return { title: { x: MARGIN, y: TITLE_Y, w: BODY_W, h: TITLE_H, fontPt }, takeaway: null, rule };
  }
  // A takeaway that wraps gets two 11pt lines and a slightly lower title band, so it never runs into the rule.
  const wraps = wrappedLines(takeaway, BODY_W, 13) > 1;
  const titleH = wraps ? 384_048 : 457_200;
  // The rule becomes a short vertical bar left of the conclusion sentence, so it never underlines the text.
  const takeawayY = TITLE_Y + titleH;
  const takeawayH = TITLE_H - titleH;
  const bar = 45_720;
  return {
    title: { x: MARGIN, y: TITLE_Y, w: BODY_W, h: titleH, fontPt: wrappedLines(title, BODY_W, 24) > 1 || wraps ? 18 : 24 },
    takeaway: { x: MARGIN + bar + 45_720, y: takeawayY, w: BODY_W - bar - 45_720, h: takeawayH, fontPt: wraps ? 11 : 13 },
    rule: { x: MARGIN, y: takeawayY + 45_720, w: bar, h: Math.min(wraps ? 320_040 : 201_168, takeawayH - 91_440) },
  };
};

export type ChartKind = "column" | "line" | "area" | "pie" | "doughnut" | "radar" | "scatter";

export interface ChartDecorations {
  /** Print values on bars / points (pie and doughnut: percentages). */
  readonly dataLabels: boolean;
  readonly legend: boolean;
}

/** Most points that still get value labels; denser charts stay readable without them. */
export const CHART_LABEL_MAX_POINTS = 16;

/**
 * Labels and legend for a chart, the way the sample decks do it: values printed when the chart is sparse
 * enough to read them, no legend for a single-series bar / line / area chart (the title names it).
 */
export const chartDecorations = (kind: ChartKind, categories: number, series: number): ChartDecorations => {
  const round = kind === "pie" || kind === "doughnut";
  return {
    dataLabels: round ? categories <= 8 : kind === "radar" || kind === "scatter" ? false : categories * series <= CHART_LABEL_MAX_POINTS,
    legend: round || series > 1,
  };
};

/** A deck never uses more than six series colours (the reference reports cap it there). */
export const MAX_CHART_SERIES = 6;

/**
 * Series colours for a chart, in theme order and capped at six (a seventh series reuses the palette
 * rather than inventing a hue). Every theme lists its series cool → warm so adjacent series stay distinct.
 */
export const chartSeriesColors = (palette: Palette, count: number): string[] => {
  const used = Math.max(1, Math.min(count, MAX_CHART_SERIES));
  return Array.from({ length: used }, (_, index) => palette.series[index % palette.series.length]!);
};

/** Pie / doughnut slices sorted large → small, with the tail folded into 「其他」. */
export interface PieSlices {
  readonly categories: string[];
  readonly values: number[];
  /** Name of the single series kept (pie charts read one series). */
  readonly name: string;
}

/** Most slices a pie / doughnut shows before the tail is summed into 「其他」. */
export const PIE_MAX_SLICES = 6;

/**
 * Makes a pie / doughnut readable the way the sample decks do: slices are sorted by value (largest
 * first) and, when there are more than `maxSlices`, everything past the first `maxSlices - 1` is summed
 * into a single trailing 「其他」 slice. Non-finite values count as 0. Returns null when there is nothing
 * to draw.
 */
export const normalizePieSlices = (
  categories: readonly string[],
  series: readonly { readonly name: string; readonly values: readonly number[] }[],
  maxSlices = PIE_MAX_SLICES,
): PieSlices | null => {
  const first = series[0];
  if (!first || !categories.length) return null;
  const slices = categories.map((category, index) => ({
    category: category || `项目${index + 1}`,
    value: Number.isFinite(first.values[index]!) ? Number(first.values[index]) : 0,
  }));
  slices.sort((a, b) => b.value - a.value || a.category.localeCompare(b.category, "zh"));
  const keep = Math.max(1, maxSlices);
  if (slices.length <= keep) {
    return { categories: slices.map((slice) => slice.category), values: slices.map((slice) => slice.value), name: first.name };
  }
  const head = slices.slice(0, keep - 1);
  const tail = slices.slice(keep - 1);
  const other = tail.reduce((sum, slice) => sum + slice.value, 0);
  return {
    categories: [...head.map((slice) => slice.category), "其他"],
    values: [...head.map((slice) => slice.value), other],
    name: first.name,
  };
};

// ---------------------------------------------------------------------------
// #8 visual blocks: cards, comparison, conclusion cards, agenda rows, section pages.
// Every plan is relative to its block's top (y = 0) so a page can move or stretch it.
// ---------------------------------------------------------------------------

/** Line pitch for card / comparison text (Keynote sets CJK at about 1.4x the size). */
export const lineHeight = (pt: number): number => Math.round(pt * PT * 1.4);
export const CARD_PAD = 137_160;
export const CARD_TITLE_PT = 16;
export const BADGE_W = 822_960;
export const BADGE_H = 256_032;
/** Body sizes tried from largest down when a card block has room to spare (up to the 16pt card title). */
const CARD_SIZES = [20, 18, 16, 15, 14, 13, 12] as const;

export interface CardContent {
  readonly title: string;
  readonly badge: string;
  readonly lines: readonly string[];
}

/** Columns of a card grid: 1–3 cards side by side, 4 as 2×2, 5–6 as 3 per row. */
export const cardColumns = (count: number): number => (count <= 3 ? Math.max(1, count) : count === 4 ? 2 : 3);

const cardHeight = (card: CardContent, width: number, linePt: number): number => {
  const inner = width - CARD_PAD * 2;
  const titleW = card.badge ? inner - BADGE_W - GAP : inner;
  const titleH = Math.max(card.badge ? BADGE_H : 0, wrappedLines(card.title, titleW, CARD_TITLE_PT) * lineHeight(CARD_TITLE_PT));
  const body = card.lines.reduce((sum, line) => sum + wrappedLines(line, inner, linePt) * lineHeight(linePt), 0);
  return CARD_PAD * 2 + titleH + (body ? GAP / 2 + body : 0);
};

export interface CardsPlan {
  readonly height: number;
  readonly columns: number;
  /** Body text size of every card. */
  readonly linePt: number;
  /** One box per card, relative to the block top. */
  readonly boxes: readonly Box[];
  /** Title band height inside each card (the badge sits at its right). */
  readonly titleH: number;
  /**
   * Per card, how far its title and body move down inside a stretched card. Cards in a row share one offset
   * (from the row's tallest content) so titles line up; like the conclusion cards it is 40% of the spare height.
   */
  readonly bodyOffsets: readonly number[];
}

/** Hairline divider between 「字段：值」 bands on compare cards (EMU). */
export const DIVIDER_H = 9_144;

/**
 * Card grid. Without `room` the natural height at 12pt; with `room` the largest body size that fits,
 * rows stretched towards it, up to twice their natural height (cards in a row share one height).
 */
export const cardsLayout = (cards: readonly CardContent[], room?: number): CardsPlan => {
  const columns = cardColumns(cards.length);
  const rows = Math.ceil(cards.length / columns);
  const width = Math.floor((BODY_W - GAP * (columns - 1)) / columns);
  const measure = (linePt: number) => Array.from({ length: rows }, (_, row) =>
    Math.max(...cards.slice(row * columns, row * columns + columns).map((card) => cardHeight(card, width, linePt))));
  const natural = (heights: number[]) => heights.reduce((sum, h) => sum + h, 0) + GAP * (rows - 1);
  let linePt: number = CARD_SIZES[CARD_SIZES.length - 1]!;
  let heights = measure(linePt);
  if (room !== undefined) {
    for (const size of CARD_SIZES) {
      const candidate = measure(size);
      if (natural(candidate) <= room) {
        linePt = size;
        heights = candidate;
        break;
      }
    }
  }
  const content = heights;
  if (room !== undefined) {
    // Rows grow to fill the room, but at most to twice their natural height so a short card does not
    // become a mostly empty panel.
    const extra = Math.max(0, room - natural(heights));
    heights = heights.map((h) => h + Math.min(h, Math.floor(extra / rows)));
  }
  const tops = heights.map((_, row) => heights.slice(0, row).reduce((sum, h) => sum + h + GAP, 0));
  const titleH = Math.max(BADGE_H, lineHeight(CARD_TITLE_PT));
  const boxes = cards.map((_, index) => ({
    x: MARGIN + (index % columns) * (width + GAP),
    y: tops[Math.floor(index / columns)]!,
    w: width,
    h: heights[Math.floor(index / columns)]!,
  }));
  const bodyOffsets = cards.map((_, index) => {
    const row = Math.floor(index / columns);
    return Math.floor(Math.max(0, heights[row]! - content[row]!) * 0.4);
  });
  return { height: natural(heights), columns, linePt, boxes, titleH, bodyOffsets };
};

/**
 * D-9 版式打磨: a sparse card grid (a single short row of ≤4 cards) drawn as full-width stacked bands
 * that fill the body, so the page does not read as three small blocks over a large empty lower half.
 * Same plan shape as cardsLayout (columns = 1); the renderer draws each box full width.
 */
export const stackCardsLayout = (cards: readonly CardContent[], room: number): CardsPlan => {
  const rows = Math.max(1, cards.length);
  const width = BODY_W;
  const rowH = Math.max(731_520, Math.floor((Math.max(room, rows * 731_520) - GAP * (rows - 1)) / rows));
  let linePt: number = CARD_SIZES[CARD_SIZES.length - 1]!;
  for (const size of CARD_SIZES) {
    if (cards.every((card) => cardHeight(card, width, size) <= rowH)) {
      linePt = size;
      break;
    }
  }
  const titleH = Math.max(BADGE_H, lineHeight(CARD_TITLE_PT));
  const boxes = cards.map((_, index) => ({ x: MARGIN, y: index * (rowH + GAP), w: width, h: rowH }));
  const bodyOffsets = cards.map((card) => Math.floor(Math.max(0, rowH - cardHeight(card, width, linePt)) * 0.25));
  return { height: rowH * rows + GAP * (rows - 1), columns: 1, linePt, boxes, titleH, bodyOffsets };
};

export interface ComparePlan {
  readonly height: number;
  readonly linePt: number;
  readonly headerH: number;
  /** Left and right column boxes, relative to the block top. */
  readonly sides: readonly [Box, Box];
  /** The 「VS」 disc between the columns. */
  readonly vs: Box;
}

const VS_W = 640_080;

/** Two columns facing each other: a coloured header with the name, then one line per compared field. */
export const compareLayout = (sides: readonly [CardContent, CardContent], room?: number): ComparePlan => {
  const width = Math.floor((BODY_W - VS_W - GAP * 2) / 2);
  const headerH = 548_640;
  const measure = (linePt: number) => headerH + CARD_PAD * 2 + Math.max(...sides.map((side) =>
    side.lines.reduce((sum, line) => sum + wrappedLines(line, width - CARD_PAD * 2, linePt) * lineHeight(linePt) + GAP / 2, 0)));
  let linePt: number = CARD_SIZES[CARD_SIZES.length - 1]!;
  let height = measure(linePt);
  if (room !== undefined) {
    const size = CARD_SIZES.find((pt) => measure(pt) <= room);
    if (size) linePt = size;
    height = Math.max(measure(linePt), room);
  }
  const right = MARGIN + width + GAP * 2 + VS_W;
  return {
    height, linePt, headerH,
    sides: [{ x: MARGIN, y: 0, w: width, h: height }, { x: right, y: 0, w: width, h: height }],
    vs: { x: MARGIN + width + GAP, y: Math.floor(height / 2 - VS_W / 2), w: VS_W, h: VS_W },
  };
};

export interface SummaryPlan {
  readonly height: number;
  readonly linePt: number;
  readonly headerH: number;
  readonly badgeH: number;
  readonly boxes: readonly Box[];
  /** Per card: offset of the badge + finding group below the header, so it sits in the upper-middle of a tall card. */
  readonly bodyOffsets: readonly number[];
}

/** Conclusion cards side by side (2–4): coloured header with the pillar name, a rating badge, the finding. */
export const summaryLayout = (cards: readonly CardContent[], room?: number): SummaryPlan => {
  const count = Math.max(1, cards.length);
  const width = Math.floor((BODY_W - GAP * (count - 1)) / count);
  const headerH = 640_080;
  const badgeH = 594_360;
  const measure = (linePt: number) => headerH + badgeH + CARD_PAD * 2 + Math.max(...cards.map((card) =>
    card.lines.reduce((sum, line) => sum + wrappedLines(line, width - CARD_PAD * 2, linePt) * lineHeight(linePt), 0)));
  const textH = (card: CardContent, linePt: number) =>
    card.lines.reduce((sum, line) => sum + wrappedLines(line, width - CARD_PAD * 2, linePt) * lineHeight(linePt), 0);
  let linePt = 13;
  let height = measure(linePt);
  if (room !== undefined) {
    // Short findings read at 20pt like the samples' conclusion cards; long ones step down until they fit.
    const size = [20, 18, 16, 15, 14, 13, 12].find((pt) => measure(pt) <= room * 0.8) ?? [13, 12].find((pt) => measure(pt) <= room);
    linePt = size ?? 12;
    height = Math.max(measure(linePt), room);
  }
  // The tallest group defines one shared offset so badges line up across cards; it is placed at ~40% of the spare height.
  const groupH = Math.max(...cards.map((card) => badgeH + CARD_PAD + textH(card, linePt)));
  const spare = Math.max(0, height - headerH - CARD_PAD - groupH);
  const offset = Math.floor(spare * 0.4);
  return {
    height, linePt, headerH, badgeH,
    boxes: cards.map((_, index) => ({ x: MARGIN + index * (width + GAP), y: 0, w: width, h: height })),
    bodyOffsets: cards.map(() => offset),
  };
};

export interface PointRow {
  readonly y: number;
  readonly h: number;
  /** Circled ordinal (「①」, 「②」 …; 「11.」 past ten). */
  readonly number: string;
  /** Bold judgment line. */
  readonly title: string;
  /** Supporting sentence; "" when the bullet has no second clause. */
  readonly body: string;
}

export interface PointsPlan {
  readonly height: number;
  /** Title size. */
  readonly fontPt: number;
  /** Support-sentence size. */
  readonly bodyPt: number;
  /** Row offsets from the block top, one per bullet. */
  readonly rows: readonly PointRow[];
}

export const POINT_BAR_W = 54_864;
/** Left column of the circled ordinal on a numbered point card. */
export const POINT_NUM_W = 457_200;
const POINT_SIZES = [16, 15, 14];
const CIRCLED = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩"] as const;

export const pointNumber = (index: number): string => CIRCLED[index] ?? `${index + 1}.`;

/**
 * Splits a bullet into a bold judgment line and its supporting sentence, the way the reference decks
 * write numbered points («① 固执判断。支撑句带数字»). A short «标签：内容» split wins; otherwise the first
 * sentence (≤32 chars) becomes the title; otherwise the whole bullet is the title.
 */
export const splitPoint = (value: string): { title: string; body: string } => {
  const text = String(value ?? "").trim();
  // Reference decks never end a judgment line with a list separator (「某光模块厂商；」); keep 。！？
  // which close the sentence on purpose.
  const trimTail = (head: string): string => head.replace(/[；;，,、]+$/u, "").trim();
  const colon = text.search(/[：:]/u);
  if (colon > 0) {
    const head = trimTail(text.slice(0, colon));
    const rest = text.slice(colon + 1).trim();
    if (head && head.length <= 12 && rest) return { title: head, body: rest };
  }
  const stop = text.search(/[。！？；]/u);
  if (stop > 0) {
    const head = trimTail(text.slice(0, stop + 1));
    const rest = text.slice(stop + 1).trim();
    if (head && head.length <= 32 && rest) return { title: head, body: rest };
  }
  return { title: trimTail(text), body: "" };
};

/**
 * 对标样例: a sparse bullets page as numbered judgments (① bold line + support sentence) spread over
 * `room`, at the largest size whose text fits; null when even 14pt does not fit.
 */
export const pointsLayout = (items: readonly string[], room: number): PointsPlan | null => {
  if (!items.length) return null;
  const textW = BODY_W - POINT_NUM_W - CARD_PAD;
  const gaps = GAP * (items.length - 1);
  for (const fontPt of POINT_SIZES) {
    // Reference decks set the judgment at 16pt and its support sentence at 13pt; smaller titles step the body down.
    const bodyPt = Math.max(12, Math.min(13, fontPt - 3));
    const natural = items.map((item) => {
      const point = splitPoint(item);
      const title = wrappedLines(point.title, textW, fontPt) * lineHeight(fontPt);
      const body = point.body ? GAP / 2 + wrappedLines(point.body, textW, bodyPt) * lineHeight(bodyPt) : 0;
      return CARD_PAD * 2 + title + body;
    });
    const used = natural.reduce((sum, h) => sum + h, 0) + gaps;
    if (used > room) continue;
    // Each card may grow to twice its natural height so a two-item page does not become two slabs.
    const extra = Math.floor((room - used) / items.length);
    let y = 0;
    const rows = items.map((item, index) => {
      const point = splitPoint(item);
      const h = natural[index]! + Math.min(extra, natural[index]!);
      const row: PointRow = { y, h, number: pointNumber(index), title: point.title, body: point.body };
      y += h + GAP;
      return row;
    });
    return { height: y - GAP, fontPt, bodyPt, rows };
  }
  return null;
};

export interface AgendaPlan {
  readonly height: number;
  readonly columns: number;
  readonly perColumn: number;
  readonly rowH: number;
  readonly tile: number;
}

/** Agenda rows sized to the body: one column up to four sections, two beyond that. */
export const agendaLayout = (count: number, room = BODY_BOTTOM - BODY_TOP): AgendaPlan => {
  const columns = count > 4 ? 2 : 1;
  const perColumn = Math.max(1, Math.ceil(count / columns));
  const rowH = Math.min(1_737_360, Math.floor(room / perColumn));
  return { height: rowH * perColumn, columns, perColumn, rowH, tile: Math.min(731_520, rowH - GAP) };
};

export interface NavPlan {
  readonly height: number;
  /** One box per chapter, laid out as a grid (up to 4 per row). */
  readonly boxes: readonly Box[];
  readonly tile: number;
  readonly fontPt: number;
}

/**
 * D-9: chapter navigation page. Chapters sit as numbered tiles in a grid (≤4 per row) centred in the
 * body; the renderer fills the current chapter's tile with the accent and the others with the soft tint.
 */
export const navLayout = (count: number, room = BODY_BOTTOM - BODY_TOP): NavPlan => {
  const perRow = Math.min(4, Math.max(1, count));
  const rows = Math.max(1, Math.ceil(count / perRow));
  const tileW = Math.floor((BODY_W - GAP * (perRow - 1)) / perRow);
  const tileH = Math.min(1_371_600, Math.floor((room - GAP * (rows - 1)) / rows));
  const height = tileH * rows + GAP * (rows - 1);
  const top = BODY_TOP + Math.max(0, Math.floor((room - height) / 2));
  return {
    height,
    tile: Math.min(tileW, tileH + 320_040),
    fontPt: tileW < 1_828_800 ? 14 : 16,
    boxes: Array.from({ length: count }, (_, index) => ({
      x: MARGIN + (index % perRow) * (tileW + GAP),
      y: top + Math.floor(index / perRow) * (tileH + GAP),
      w: tileW,
      h: tileH,
    })),
  };
};

export interface SectionLayout {
  readonly number: Box & { readonly fontPt: number };
  readonly bar: Box;
  readonly kicker: Box;
  readonly title: Box & { readonly fontPt: number };
  readonly text: Box;
  readonly pointsLabel: Box;
  /** One row per key point (number tile at the left of each row). */
  readonly points: readonly Box[];
  readonly tile: number;
  /** Top of the step chain across the bottom, or null without steps. */
  readonly stepsY: number | null;
}

/**
 * Section page: big chapter number, kicker and title on the left; the chapter's key points (titles of the
 * slides it contains) on the right; an optional step chain across the bottom.
 */
export const sectionLayout = (title: string, points: number, steps: boolean): SectionLayout => {
  const leftW = 5_029_200;
  const rightX = MARGIN + leftW + 457_200;
  const rightW = SLIDE_W - MARGIN - rightX;
  const top = 1_371_600;
  const stepsY = steps ? 4_754_880 : null;
  const pointsBottom = (stepsY ?? BODY_BOTTOM) - GAP;
  const pointsTop = top + 457_200;
  const rowH = points ? Math.min(822_960, Math.floor((pointsBottom - pointsTop) / points)) : 0;
  const titlePt = wrappedLines(title, leftW, 32) > 2 ? 24 : 32;
  return {
    number: { x: MARGIN, y: top, w: leftW, h: 1_280_160, fontPt: 80 },
    bar: { x: MARGIN, y: top + 1_371_600, w: 1_097_280, h: 54_864 },
    kicker: { x: MARGIN, y: top + 1_517_904, w: leftW, h: 365_760 },
    title: { x: MARGIN, y: top + 1_883_664, w: leftW, h: 1_005_840, fontPt: titlePt },
    text: { x: MARGIN, y: top + 2_935_224, w: leftW, h: (stepsY ?? BODY_BOTTOM) - (top + 2_935_224) - GAP },
    pointsLabel: { x: rightX, y: top, w: rightW, h: 365_760 },
    points: Array.from({ length: points }, (_, index) => ({ x: rightX, y: pointsTop + index * rowH, w: rightW, h: rowH })),
    tile: Math.min(457_200, Math.max(0, rowH - GAP)),
    stepsY,
  };
};

/** Badge pill fills by tone (refine.ts BadgeTone); "neutral" uses the theme's second accent. */
export const BADGE_FILL: Readonly<Record<"positive" | "negative" | "missing", string>> = {
  positive: "15803D",
  negative: "B91C1C",
  missing: "B45309",
};
export const badgeFill = (tone: string, palette: Palette): string =>
  tone in BADGE_FILL ? BADGE_FILL[tone as keyof typeof BADGE_FILL] : palette.accent2;
