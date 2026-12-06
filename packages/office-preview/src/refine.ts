/**
 * #8: content-aware rewrite of a deck before pagination, so analysis decks read like the sample reports
 * instead of a run of tables. Pure and browser-safe; pages.ts applies it, so the workbench preview and the
 * exported PPTX get the same result.
 *
 * - English rating enums from the analysis models (favorable / expanding / medium …) become Chinese.
 * - Table columns that are empty ("—") in every row are dropped; a 来源 column with one value in every
 *   row is folded into the slide's source footer (or the caption when the source is not registered).
 * - Small tables become cards (≤ 6 rows, ≤ 4 columns), KPI cards (≤ 4 rows with one numeric column) or a
 *   two-column comparison (2 rows on a 对比 / 比较 slide). Appendix slides keep their tables.
 * - A short "A → B → C" paragraph becomes a step chain.
 * - Conclusion bullets of the form 「产业趋势：…」 on a 结论 / 摘要 slide become side-by-side conclusion
 *   cards with a rating badge.
 */
import type { PptxBlock, PptxSlideSpec, PptxSpec } from "./types.js";
import { isNumericCell } from "./layout.js";

export type BadgeTone = "positive" | "neutral" | "negative" | "missing";

export interface CardItem {
  readonly title: string;
  /** Rating shown as a pill (e.g. 有利), or "". */
  readonly badge: string;
  readonly tone: BadgeTone;
  /** Body lines, already formatted (「得分：100」). */
  readonly lines: string[];
}

export type RefinedBlock =
  | PptxBlock
  | { kind: "cards"; cards: CardItem[]; caption?: string; sourceId?: string }
  | { kind: "compare"; sides: [CardItem, CardItem]; caption?: string; sourceId?: string }
  | { kind: "steps"; steps: string[] }
  | { kind: "summary"; cards: CardItem[] };

export type RefinedSlide = Omit<PptxSlideSpec, "blocks"> & { blocks?: RefinedBlock[] };

/** English enums the analysis models emit, with the wording the sample reports use. */
export const ENUM_ZH: Readonly<Record<string, string>> = {
  favorable: "有利", favourable: "有利", unfavorable: "不利", unfavourable: "不利", neutral: "中性", unknown: "缺证据",
  expanding: "扩张", contracting: "收缩", stable: "平稳", mixed: "分化",
  strong: "强", moderate: "中等", medium: "中等", weak: "弱",
  high: "高", low: "低", attractive: "有吸引力", unattractive: "缺乏吸引力",
  upstream: "上游", midstream: "中游", downstream: "下游",
  positive: "正面", negative: "负面",
};

const TONE: Readonly<Record<string, BadgeTone>> = {
  有利: "positive", 扩张: "positive", 强: "positive", 有吸引力: "positive", 正面: "positive",
  不利: "negative", 收缩: "negative", 弱: "negative", 缺乏吸引力: "negative", 负面: "negative",
  缺证据: "missing",
};

export const badgeTone = (badge: string): BadgeTone => TONE[badge] ?? "neutral";

const CJK = /[\u2e80-\u9fff]/u;
const ENUM_WORD = new RegExp(`(?<![A-Za-z])(${Object.keys(ENUM_ZH).join("|")})(?![A-Za-z])`, "giu");

/** Translates enum words in Chinese text (English-only text is left alone); returns the ratings found, in order. */
export const translateEnums = (text: string): { text: string; ratings: string[] } => {
  const ratings: string[] = [];
  const whole = ENUM_ZH[text.trim().toLowerCase()];
  if (whole) return { text: whole, ratings: [whole] };
  if (!CJK.test(text)) return { text, ratings };
  const out = text.replace(ENUM_WORD, (word: string) => {
    const zh = ENUM_ZH[word.toLowerCase()]!;
    ratings.push(zh);
    return zh;
  });
  return { text: out, ratings };
};

const zh = (value: unknown): string => translateEnums(String(value ?? "")).text;
const cellOf = (value: unknown): string | number => (typeof value === "number" ? value : zh(value));
const blank = (value: unknown): boolean => {
  const text = String(value ?? "").trim();
  return !text || text === "—" || text === "-" || text === "–";
};

type TableBlock = Extract<PptxBlock, { kind: "table" }>;

const SOURCE_HEADER = /^(来源|出处|数据来源|source)$/i;
const BADGE_HEADER = /判断|水平|评级|结论|状态|方向|级别/;
const SCORE_HEADER = /得分|评分|分数/;
const UNIT_HEADER = /^单位$/;
const VALUE_HEADER = /数值|数据|值$|率$|占比|规模|金额|增速/;

interface CleanTable {
  headers: string[];
  rows: Array<Array<string | number>>;
  caption?: string;
  sourceId?: string;
  /** Columns whose cells were rating enums (before translation). */
  enumColumns: Set<number>;
}

/** Translates enums, drops all-empty columns and folds a uniform 来源 column. */
const cleanTable = (block: TableBlock, sources: ReadonlySet<string>): CleanTable => {
  const headers = (Array.isArray(block.headers) ? block.headers : []).map((cell) => zh(cell));
  const raw = (Array.isArray(block.rows) ? block.rows : []).filter(Array.isArray) as Array<Array<string | number>>;
  const width = Math.max(headers.length, ...raw.map((row) => row.length));
  const enumColumns = new Set<number>();
  for (let column = 0; column < width; column += 1) {
    const cells = raw.map((row) => row[column]).filter((cell) => !blank(cell));
    if (cells.length && cells.every((cell) => typeof cell === "string" && ENUM_ZH[cell.trim().toLowerCase()])) enumColumns.add(column);
  }
  const rows = raw.map((row) => Array.from({ length: width }, (_, column) => cellOf(row[column] ?? "—")));
  let caption = block.caption;
  let sourceId = block.sourceId;
  const keep: number[] = [];
  for (let column = 0; column < width; column += 1) {
    const values = rows.map((row) => row[column]);
    if (column > 0 && rows.length && values.every(blank)) continue;
    const first = String(values[0] ?? "");
    if (column > 0 && rows.length && SOURCE_HEADER.test(String(headers[column] ?? "").trim()) && !blank(first) && values.every((value) => String(value) === first)) {
      if (!(typeof sourceId === "string" && sources.has(sourceId))) {
        caption = caption ? `${caption}；来源：${first}` : `来源：${first}`;
        sourceId = undefined;
      }
      continue;
    }
    keep.push(column);
  }
  // Keep at least two columns so a table never collapses to a bare list.
  if (keep.length < 2) for (let column = 0; column < width && keep.length < Math.min(2, width); column += 1) if (!keep.includes(column)) keep.push(column);
  keep.sort((a, b) => a - b);
  return {
    headers: keep.map((column) => headers[column] ?? ""),
    rows: rows.map((row) => keep.map((column) => row[column]!)),
    ...(caption ? { caption } : {}),
    ...(sourceId ? { sourceId } : {}),
    enumColumns: new Set(keep.map((column, index) => (enumColumns.has(column) ? index : -1)).filter((index) => index >= 0)),
  };
};

const text = (value: string | number): string => String(value).trim();
const MAX_CARD_CELL = 60;

/** One card per row: first cell is the title, a rating column becomes the badge, the rest are lines. */
const rowCards = (table: CleanTable): CardItem[] => {
  const badgeColumn = table.headers.findIndex((header, column) => column > 0 && (table.enumColumns.has(column) || BADGE_HEADER.test(header)));
  // When the first column repeats (e.g. every row is dated 2024), title the cards by the first column whose
  // values are distinct and keep the first column as a line.
  const distinct = (column: number): boolean => {
    const values = table.rows.map((row) => text(row[column] ?? ""));
    return values.every((value) => !blank(value)) && new Set(values).size === values.length;
  };
  const titleColumn = table.rows.length > 1 && !distinct(0)
    ? Math.max(0, table.headers.findIndex((_, column) => column > 0 && column !== badgeColumn && distinct(column)))
    : 0;
  return table.rows.map((row) => {
    const badge = badgeColumn > 0 && !blank(row[badgeColumn]) ? text(row[badgeColumn]!) : "";
    const fields = row.map((cell, column) => ({ header: table.headers[column] ?? "", cell, column }))
      .filter(({ cell, column }) => column !== titleColumn && column !== badgeColumn && !blank(cell));
    const lines = fields.length === 1 && !SCORE_HEADER.test(fields[0]!.header)
      ? [text(fields[0]!.cell)]
      : fields.map(({ header, cell }) => (header ? `${header}：${text(cell)}` : text(cell)));
    return { title: text(row[titleColumn] ?? ""), badge, tone: badgeTone(badge), lines };
  });
};

const toKpi = (table: CleanTable): Extract<PptxBlock, { kind: "kpi" }> | null => {
  if (table.rows.length < 1 || table.rows.length > 4 || table.headers.length > 4) return null;
  const numeric = table.headers.map((_, column) => column > 0 && table.rows.every((row) => isNumericCell(row[column]!)));
  const value = numeric.findIndex((flag, column) => flag && (VALUE_HEADER.test(table.headers[column]!) || numeric.filter(Boolean).length === 1));
  if (value < 0) return null;
  const unit = table.headers.findIndex((header) => UNIT_HEADER.test(header));
  const other = table.headers.findIndex((_, column) => column > 0 && column !== value && column !== unit && !numeric[column]);
  return {
    kind: "kpi",
    items: table.rows.map((row) => {
      const suffix = unit >= 0 && !blank(row[unit]) ? text(row[unit]!) : "";
      const number = text(row[value]!);
      return {
        label: text(row[0] ?? ""),
        value: suffix ? `${number}${/^[%‰]$/.test(suffix) ? "" : " "}${suffix}` : number,
        ...(other >= 0 && !blank(row[other]) ? { delta: text(row[other]!) } : {}),
      };
    }),
    ...(table.sourceId ? { sourceId: table.sourceId } : {}),
  };
};

const COMPARE_TITLE = /对比|比较|vs|VS|差异/;

/** Table → cards / KPI / comparison when it is small enough to read better that way; otherwise a clean table. */
const refineTable = (block: TableBlock, slide: PptxSlideSpec, sources: ReadonlySet<string>, appendix: boolean, keepTable = false): RefinedBlock[] => {
  const table = cleanTable(block, sources);
  const plain: TableBlock = {
    kind: "table", headers: table.headers, rows: table.rows,
    ...(table.caption ? { caption: table.caption } : {}), ...(table.sourceId ? { sourceId: table.sourceId } : {}),
  };
  // keepTable: the caller will merge this table with its chart, so keep it a table (still translated / cleaned).
  if (keepTable) return [plain];
  const meta = { ...(table.caption ? { caption: table.caption } : {}), ...(table.sourceId ? { sourceId: table.sourceId } : {}) };
  const fits = table.rows.every((row) => row.every((cell) => text(cell).length <= MAX_CARD_CELL));
  if (appendix || !table.rows.length || !fits) return [plain];
  const kpi = toKpi(table);
  if (kpi) return [kpi, ...(table.caption ? [{ kind: "note", tone: "disclaimer", text: table.caption } as PptxBlock] : [])];
  if (table.rows.length === 2 && table.headers.length >= 2 && table.headers.length <= 6 && COMPARE_TITLE.test(`${slide.title ?? ""}${slide.kicker ?? ""}`)) {
    const side = (row: ReadonlyArray<string | number>): CardItem => ({
      title: text(row[0] ?? ""), badge: "", tone: "neutral",
      lines: table.headers.slice(1).map((header, at) => `${header}：${blank(row[at + 1]) ? "—" : text(row[at + 1]!)}`),
    });
    return [{ kind: "compare", sides: [side(table.rows[0]!), side(table.rows[1]!)], ...meta }];
  }
  if (table.rows.length <= 6 && table.headers.length <= 4) return [{ kind: "cards", cards: rowCards(table), ...meta }];
  return [plain];
};

const ARROW = /\s*(?:→|->|⇒|➔)\s*/u;

/** "A → B → C" (3–7 short steps) or null. */
export const arrowSteps = (value: string): string[] | null => {
  const body = value.trim().replace(/[。；;.]$/u, "");
  if (body.length > 140) return null;
  const steps = body.split(ARROW).map((step) => step.trim()).filter(Boolean);
  return steps.length >= 3 && steps.length <= 7 && steps.every((step) => step.length <= 24) ? steps : null;
};

const SUMMARY_SLIDE = /结论|摘要|总结|要点|观点/;
const SUMMARY_ITEM = /^\s*([✓✔✗✘×]?)\s*([^：:]{2,10})[：:]\s*(.+)$/u;
const MISSING = /缺少|无法|缺证据|未执行|未提供/;

const summaryCards = (items: readonly unknown[]): CardItem[] | null => {
  if (items.length < 2 || items.length > 4) return null;
  const cards: CardItem[] = [];
  for (const item of items) {
    const match = SUMMARY_ITEM.exec(String(item));
    if (!match) return null;
    const [, mark, title, rest] = match;
    const { text: body, ratings } = translateEnums(rest!.trim());
    const badge = mark && /[✗✘×]/u.test(mark) || MISSING.test(body) ? "缺证据" : ratings[0] ?? "";
    cards.push({ title: title!.trim(), badge, tone: badge ? badgeTone(badge) : "neutral", lines: [body] });
  }
  return cards;
};

/** Options for refineSlide. */
export interface RefineOptions {
  /** Keep a small table as a table instead of converting it to cards / KPI (used when compact.ts merges it with its chart). */
  readonly keepTables?: boolean;
}

/** One slide, rewritten. Section and cover slides only get their text translated. */
export const refineSlide = (slide: PptxSlideSpec, sources: ReadonlySet<string>, options: RefineOptions = {}): RefinedSlide => {
  const title = zh(slide.title);
  const takeaway = typeof slide.takeaway === "string" ? zh(slide.takeaway) : slide.takeaway;
  const blocks = Array.isArray(slide.blocks) ? slide.blocks : [];
  const structural = slide.layout === "cover" || slide.layout === "section";
  const appendix = /^附录/.test(title);
  const summary = !structural && SUMMARY_SLIDE.test(`${title}${slide.kicker ?? ""}`);
  const out: RefinedBlock[] = [];
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    switch (block.kind) {
      case "table":
        out.push(...(structural ? [block] : refineTable(block, slide, sources, appendix, options.keepTables)));
        break;
      case "bullets": {
        const items = Array.isArray(block.items) ? block.items : [];
        const cards = summary ? summaryCards(items) : null;
        out.push(cards ? { kind: "summary", cards } : { ...block, items: items.map((item) => zh(item)) });
        break;
      }
      case "paragraph": {
        const value = zh(block.text);
        const steps = structural ? null : arrowSteps(value);
        out.push(steps ? { kind: "steps", steps } : { ...block, text: value });
        break;
      }
      case "note":
        out.push({ ...block, text: zh(block.text) });
        break;
      case "kpi":
        out.push({ ...block, items: (Array.isArray(block.items) ? block.items : []).map((item) => ({ ...item, label: zh(item?.label), value: zh(item?.value), ...(item?.delta ? { delta: zh(item.delta) } : {}) })) });
        break;
      default:
        out.push(block);
    }
  }
  const legacy = Array.isArray(slide.bullets) ? slide.bullets : undefined;
  const legacyCards = summary && legacy && !blocks.length ? summaryCards(legacy) : null;
  return {
    ...slide,
    title,
    ...(takeaway !== undefined ? { takeaway } : {}),
    ...(legacy ? (legacyCards ? { bullets: [] } : { bullets: legacy.map((item) => zh(item)) }) : {}),
    blocks: legacyCards ? [{ kind: "summary", cards: legacyCards }, ...out] : out,
  };
};

/** Whether a deck asks for the plain (unrefined) layout. */
export const refinementEnabled = (spec: PptxSpec): boolean => spec.autoLayout !== false;
