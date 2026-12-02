/**
 * §12.7 #9 thin-page compaction: turns a small 「表」 slide immediately followed by its same-topic 「图」
 * slide into one page (table on top, chart below). Deterministic and pure, browser-safe (no Node APIs), so
 * pages.ts applies it before pagination and the workbench preview gets the same page count as the PPTX.
 *
 * Only unambiguous pairs merge: a 1–3 row, ≤6 column table followed by a 2+ category, 1–3 series chart,
 * same kicker, matching titles (shared CJK bigram / Latin token) and no appendix. Everything else is kept
 * as-is, so content is never dropped.
 */
import type { RefinedBlock, RefinedSlide } from "./refine.js";

export interface CompactEntry {
  /** The (possibly merged) slide; null for malformed input entries. */
  readonly slide: RefinedSlide | null;
  /** Original indices in `spec.slides` this entry covers, in order (length 2 for a merged page). */
  readonly indexes: readonly number[];
}

type TableBlock = Extract<RefinedBlock, { kind: "table" }>;
type ChartBlock = Extract<RefinedBlock, { kind: "chart" }>;

const blocksOf = (slide: RefinedSlide): readonly RefinedBlock[] => (Array.isArray(slide.blocks) ? slide.blocks : []);
const hasKind = (slide: RefinedSlide, kind: string): boolean => blocksOf(slide).some((block) => Boolean(block) && block.kind === kind);
const firstBlock = <K extends string>(slide: RefinedSlide, kind: K) =>
  blocksOf(slide).find((block): block is Extract<RefinedBlock, { kind: K }> => Boolean(block) && block.kind === kind);

/** CJK bigrams of a string (e.g. 「区域规模」 → 区域 / 域规 / 规模). */
const cjkBigrams = (value: string): Set<string> => {
  const out = new Set<string>();
  for (const run of value.match(/[\u2e80-\u9fff]+/gu) ?? []) {
    for (let index = 0; index + 1 < run.length; index += 1) out.add(run.slice(index, index + 2));
  }
  return out;
};

/** Latin / digit tokens of length ≥2 (「PE 估值」「800G 光模块」 → pe / 800g). */
const latinTokens = (value: string): Set<string> =>
  new Set((value.match(/[A-Za-z0-9][A-Za-z0-9.%+_-]*/gu) ?? []).filter((token) => token.length >= 2).map((token) => token.toLowerCase()));

/**
 * Titles that plausibly talk about the same subject: a shared CJK bigram or a length ≥2 Latin / digit
 * token. A title shorter than two characters passes (too little to judge).
 */
export const titleSimilar = (a: string, b: string): boolean => {
  const left = String(a ?? "").trim();
  const right = String(b ?? "").trim();
  if (left.length < 2 || right.length < 2) return true;
  const rightBigrams = cjkBigrams(right);
  for (const gram of cjkBigrams(left)) if (rightBigrams.has(gram)) return true;
  const rightTokens = latinTokens(right);
  for (const token of latinTokens(left)) if (rightTokens.has(token)) return true;
  return false;
};

const tableColumns = (table: TableBlock): number =>
  Math.max(Array.isArray(table.headers) ? table.headers.length : 0, ...(Array.isArray(table.rows) ? table.rows : []).map((row) => (Array.isArray(row) ? row.length : 0)));

/**
 * Whether a thin table slide can absorb the chart slide that follows it. Both slides keep their own
 * layout for the merge decision (`table` + `chart`); the merged slide keeps the table's layout.
 */
export const canMergeTableChart = (tableSlide: RefinedSlide | null, chartSlide: RefinedSlide | null): boolean => {
  if (!tableSlide || !chartSlide) return false;
  if (tableSlide.layout !== "table" || chartSlide.layout !== "chart") return false;
  const kicker = (slide: RefinedSlide): string => String(slide.kicker ?? "").trim();
  if (kicker(tableSlide) !== kicker(chartSlide)) return false;
  // Appendix tables/charts stay one per page (they are reference material, not a narrative pair).
  if (/附录/u.test(`${tableSlide.title ?? ""}${chartSlide.title ?? ""}${kicker(tableSlide)}`)) return false;
  // A slide that already has the other kind, or a KPI block, is not a clean pair.
  if (hasKind(tableSlide, "chart") || hasKind(chartSlide, "table") || hasKind(chartSlide, "kpi")) return false;
  const table = firstBlock(tableSlide, "table");
  const chart = firstBlock(chartSlide, "chart");
  if (!table || !chart) return false;
  const rows = Array.isArray(table.rows) ? table.rows.length : 0;
  if (rows < 1 || rows > 3 || tableColumns(table) > 6) return false;
  const categories = Array.isArray(chart.categories) ? chart.categories.length : 0;
  const series = Array.isArray(chart.series) ? chart.series.length : 0;
  if (categories < 2 || series < 1 || series > 3) return false;
  return titleSimilar(tableSlide.title ?? "", chartSlide.title ?? "");
};

const unionStrings = (left: unknown, right: unknown): string[] => {
  const out: string[] = [];
  for (const value of [...(Array.isArray(left) ? left : []), ...(Array.isArray(right) ? right : [])]) {
    if (typeof value === "string" && !out.includes(value)) out.push(value);
  }
  return out;
};

/** Merged slide: table blocks first, chart blocks after (the chart slide's notes follow naturally). */
const mergeTableChart = (tableSlide: RefinedSlide, chartSlide: RefinedSlide): RefinedSlide => {
  // evidenceIds / contentBlocks are upup sidecar fields not in PptxSlideSpec; carry their union through.
  type ExtraMeta = { evidenceIds?: unknown; contentBlocks?: unknown };
  const left = tableSlide as unknown as ExtraMeta;
  const right = chartSlide as unknown as ExtraMeta;
  const extra: Record<string, string[]> = {};
  for (const key of ["evidenceIds", "contentBlocks"] as const) {
    const merged = unionStrings(left[key], right[key]);
    if (merged.length) extra[key] = merged;
  }
  const notes = [tableSlide.speakerNotes, chartSlide.speakerNotes].filter((value): value is string => typeof value === "string" && value.trim() !== "").join("\n");
  return {
    ...tableSlide,
    blocks: [...blocksOf(tableSlide), ...blocksOf(chartSlide)],
    title: tableSlide.title,
    takeaway: typeof tableSlide.takeaway === "string" && tableSlide.takeaway.trim() ? tableSlide.takeaway : chartSlide.takeaway,
    ...(notes ? { speakerNotes: notes } : {}),
    ...extra,
  } as RefinedSlide;
};

/** Compacts adjacent 「小表 + 同主题图」 pairs; every other slide maps 1:1 with its original index. */
export const compactSlides = (slides: readonly (RefinedSlide | null)[]): CompactEntry[] => {
  const out: CompactEntry[] = [];
  for (let index = 0; index < slides.length; index += 1) {
    const current = slides[index] ?? null;
    const next = slides[index + 1] ?? null;
    if (current && next && canMergeTableChart(current, next)) {
      out.push({ slide: mergeTableChart(current, next), indexes: [index, index + 1] });
      index += 1;
      continue;
    }
    out.push({ slide: current, indexes: [index] });
  }
  return out;
};
