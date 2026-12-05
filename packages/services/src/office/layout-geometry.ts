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
