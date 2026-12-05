/**
 * #8 visual blocks: cards, comparison, conclusion cards, agenda rows, section / nav pages and badges
 * (20261206 ARCH-2 split from layout.ts). Every plan is relative to its block's top (y = 0).
 */
import {
  BODY_BOTTOM, BODY_TOP, BODY_W, GAP, MARGIN, PT, SLIDE_W, type Box, type Palette, wrappedLines,
} from "./layout-geometry.js";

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
