/**
 * Cover / section pages, their KPI metrics, the table stretcher and public deck constants
 * (20261206 ARCH-2 split from pages.ts). Pagination itself stays in pages.ts; shared page types
 * live in page-types.ts so there is no pages ↔ pages-parts cycle.
 */
import { chainLayout, stringOf } from "./diagram.js";
import { BODY_W, MARGIN, sectionLayout, splitMetricValue, tableRowHeight, type CoverMetric } from "./layout.js";
import { arrowSteps, type RefinedBlock, type RefinedSlide, translateEnums } from "./refine.js";
import type { PptxSlideSpec, PptxSpec } from "./types.js";
import type { PageItem, PlannedPage } from "./page-types.js";

const TABLE_MAX_PT = 16;

/** The same table at a larger font with taller rows, filling up to `room` (header + rows; caption excluded). */
export const stretchTable = (item: Extract<PageItem, { kind: "table" }>, room: number): Extract<PageItem, { kind: "table" }> => {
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

export const coverPage = (out: PlannedPage[], spec: PptxSpec, slideSpec: RefinedSlide | null, slide: number | null, coverMetrics: readonly CoverMetric[]): void => {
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
export const coverKpiMetrics = (cover: RefinedSlide | null, slides: readonly (RefinedSlide | null)[]): CoverMetric[] => {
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

export const sectionPage = (out: PlannedPage[], slideSpec: RefinedSlide, slide: number, ordinal: number, pointTitles: readonly string[]): void => {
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
export const sectionPoints = (slides: readonly unknown[]): Map<number, string[]> => {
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

/** Default disclaimers wording for `disclaimer: true`. */
export const DEFAULT_DISCLAIMER =
  "本报告基于公开资料整理，数据以标注来源为准；文中估算、假设与推演仅作分析参考，不构成任何投资建议或承诺，读者应自行判断并承担相应风险。";

/** Left edge of the body column (all blocks start here). */
export const BODY_X = MARGIN;
