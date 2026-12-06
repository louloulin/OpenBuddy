/// <reference path="./officegen.d.ts" />
/**
 * 办公产物公开入口 (B2b / 20261206 ARCH-2)。实现按格式拆到 specs / docx-xlsx / pptx-primitives /
 * pptx-chart，本文件保留 PPTX 页面骨架与 buildPptx，并维持原有导出面不变。
 */
import fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import officegen from "officegen";
import { stringOf } from "@openbuddy/office-preview/diagram";
import { NOTE_LABEL, type PageItem, type PlannedPage, planDeckPages } from "@openbuddy/office-preview/pages";
import type { CardItem } from "@openbuddy/office-preview/refine";
import {
  BADGE_H, BADGE_W, badgeFill, BODY_BOTTOM, BODY_PT, BODY_TOP, BODY_W, type Box, CARD_PAD, CARD_TITLE_PT, COLOR,
  COVER_METRIC_TOP, COVER_METRIC_W, COVER_METRIC_X, DIVIDER_H, FONT, FOOTER_H, FOOTER_Y, GAP, KICKER_H, KICKER_Y, lineHeight,
  MARGIN, navLayout, PAGE_NO_W, POINT_NUM_W, SLIDE_H, SLIDE_W, type Palette, titleLayout,
} from "@openbuddy/office-preview/layout";
import { bad, collect, LIMITS, type PptxBuildOptions, type PptxSource, type PptxSpec } from "./specs.js";
import {
  DECO, decoRect, diagramCaption, drawLine, emu, inlineBox, type PptxDoc, type RenderState, richBox, type SlideHandle,
  textBox, textEmWidth,
} from "./pptx-primitives.js";
import { drawChart, drawKpi } from "./pptx-chart.js";

export {
  PPTX_CHART_TYPES, type PptxChartType, type DocxBlock, type DocxSpec, type XlsxSheetSpec, type XlsxSpec,
  type PptxBlock, type PptxLayout, type PptxSlideSpec, type PptxSource, type PptxSpec, type PptxBuildOptions,
} from "./specs.js";
export { PPTX_THEMES, type PptxTheme } from "@openbuddy/office-preview/layout";
export { readPptxTheme, type PptxThemeReadResult, type PptxThemeScheme, type PptxThemeFonts } from "./theme-read.js";
export { mermaidTable } from "@openbuddy/office-preview/diagram";
export { buildDocx, buildXlsx, deckSpecToXlsx, deckSpecToDocx } from "./docx-xlsx.js";

/** Title band of a content page: kicker, title, optional takeaway, and (themed) the accent bar and rule. */
const drawHeader = (state: RenderState, slide: SlideHandle, page: PlannedPage): void => {
  const { palette, styled } = state;
  const layout = titleLayout(page.title, page.takeaway);
  if (styled) {
    // A thin accent band across the top and a short rule under the title.
    decoRect(slide, 0, 0, SLIDE_W, 73_152, palette.accent);
    decoRect(slide, layout.rule.x, layout.rule.y, layout.rule.w, layout.rule.h, palette.accent2);
  }
  if (page.kicker) textBox(slide, page.kicker, MARGIN, KICKER_Y, BODY_W, KICKER_H, { font_size: 12, color: palette.accent, bold: true });
  const { title: box } = layout;
  textBox(slide, page.title, box.x, box.y, box.w, box.h, { font_size: box.fontPt, bold: true, bodyProp: { anchor: layout.takeaway ? "b" : "ctr" } });
  if (layout.takeaway) {
    const line = layout.takeaway;
    textBox(slide, page.takeaway, line.x, line.y, line.w, line.h, { font_size: line.fontPt, color: palette.accent, bodyProp: { anchor: "t" } });
  }
};

/** Source footer for the numbers the page shows, and (themed) the page number. */
const drawFooter = (state: RenderState, slide: SlideHandle, page: PlannedPage): void => {
  const names = page.sourceIds.map((id) => state.sources.get(id)).filter((source): source is PptxSource => Boolean(source));
  if (names.length) {
    const footer = `来源：${names.map((source) => `${source.name}（${source.asOf}）`).join("；")}`;
    textBox(slide, stringOf(footer, 400), MARGIN, FOOTER_Y, state.styled ? BODY_W - PAGE_NO_W - GAP : BODY_W, FOOTER_H, { font_size: 10, color: COLOR.muted });
  }
  if (state.styled) {
    textBox(slide, String(page.number), SLIDE_W - MARGIN - PAGE_NO_W, FOOTER_Y, PAGE_NO_W, FOOTER_H, { font_size: 10, color: COLOR.muted, align: "right", name: DECO });
  }
};

const drawTable = (state: RenderState, slide: SlideHandle, item: Extract<PageItem, { kind: "table" }>): void => {
  const width = item.headers.length;
  const columnWidth = Math.floor(BODY_W / width);
  const base = { font_size: item.fontPt, font_face: FONT, align: "l" };
  // A column whose body cells all read as numbers is right-aligned (header included) so digits line up.
  const cellOpts = (column: number, extra: Record<string, unknown> = {}) => ({ ...base, ...(item.numeric[column] ? { align: "r" } : {}), ...extra });
  const data = [
    item.headers.map((cell, column) => ({ val: cell, opts: cellOpts(column, { bold: "1", fill_color: state.palette.accent, font_color: COLOR.headerText }) })),
    ...item.rows.map((row, index) => row.map((cell, column) => ({ val: cell, opts: cellOpts(column, index % 2 === 1 ? { fill_color: state.palette.rowAlt } : {}) }))),
  ];
  // officegen reads options.rowHeight once per <a:tr>, in row order; a getter hands each row its planned
  // height so stretched rows keep their size (a single shared height let Keynote shrink them back).
  const heights = [item.headerH, ...item.rowHeights];
  let row = 0;
  const options: Record<string, unknown> = { ...base, x: MARGIN, y: item.y, cx: BODY_W, cy: item.h, columnWidth, bodyProp: { anchor: "ctr" } };
  Object.defineProperty(options, "rowHeight", { enumerable: true, get: () => heights[row++ % heights.length] });
  slide.addTable(data, options);
  if (item.caption) textBox(slide, item.caption, MARGIN, item.y + item.h + 27_432, BODY_W, 246_888, { font_size: 11, color: COLOR.muted });
};

/** Rating pill (有利 / 中性 / 缺证据 …), coloured by tone. */
const drawBadge = (state: RenderState, slide: SlideHandle, card: CardItem, x: number, y: number, w = BADGE_W, h = BADGE_H, pt = 11): void => {
  if (!card.badge) return;
  textBox(slide, card.badge, x, y, w, h, { shape: "roundRect", font_size: pt, bold: true, color: COLOR.headerText, fill: badgeFill(card.tone, state.palette), line: badgeFill(card.tone, state.palette), align: "center", bodyProp: { anchor: "ctr", lIns: "0emu", rIns: "0emu", tIns: "0emu", bIns: "0emu" } });
};

/** One card of a grid: soft panel, accent edge, title with its rating pill, then the body lines. */
const drawCard = (state: RenderState, slide: SlideHandle, card: CardItem, box: Box, top: number, titleH: number, linePt: number, offset = 0): void => {
  const { palette } = state;
  const y = top + box.y;
  slide.addShape("rect", { x: emu(box.x), y: emu(y), cx: emu(box.w), cy: emu(box.h), fill: palette.soft, line: palette.soft, name: DECO });
  // Title and body move down together inside a stretched card (cardsLayout bodyOffsets), like the conclusion cards.
  const titleY = y + CARD_PAD + offset;
  decoRect(slide, box.x, titleY, 45_720, titleH, palette.accent);
  const inner = box.w - CARD_PAD * 2;
  const titleW = card.badge ? inner - BADGE_W - GAP : inner;
  textBox(slide, card.title, box.x + CARD_PAD, titleY, titleW, titleH, { font_size: CARD_TITLE_PT, bold: true, color: palette.accent, bodyProp: { anchor: "ctr" } });
  drawBadge(state, slide, card, box.x + box.w - CARD_PAD - BADGE_W, titleY + Math.floor((titleH - BADGE_H) / 2));
  const bodyY = titleY + titleH + GAP / 2;
  if (card.lines.length) textBox(slide, card.lines.join("\n"), box.x + CARD_PAD, bodyY, inner, box.h - (bodyY - y) - CARD_PAD, { font_size: linePt, color: COLOR.ink, bodyProp: { anchor: "t" } });
};

/** Thin rule between the field bands of a comparison column. */
const drawCaption = (slide: SlideHandle, caption: string, y: number): void => {
  if (caption) textBox(slide, caption, MARGIN, y + 27_432, BODY_W, 246_888, { font_size: 11, color: COLOR.muted });
};

/** Step chain: rounded boxes joined by right arrows (diagram.ts chainLayout), no caption. */
const drawSteps = (state: RenderState, slide: SlideHandle, plan: Extract<PageItem, { kind: "steps" }>["plan"], y: number): void => {
  const { palette } = state;
  plan.boxes.forEach((box, index) => {
    textBox(slide, box.text, box.x, y + box.y, box.w, box.h, { shape: "roundRect", font_size: 14, bold: true, color: palette.accent, fill: palette.soft, line: palette.accent, line_size: 1, align: "center", bodyProp: { anchor: "ctr" } });
    const arrow = plan.arrows[index];
    if (arrow) slide.addShape("rightArrow", { x: emu(arrow.x), y: emu(y + arrow.y), cx: emu(arrow.w), cy: emu(arrow.h), fill: palette.accent2, line: palette.accent2 });
  });
};

const drawItem = (state: RenderState, slide: SlideHandle, item: PageItem): void => {
  const { palette } = state;
  switch (item.kind) {
    case "bullets":
      if (item.points) {
        // §12.7 #6: numbered judgment cards — ① in the highlight colour, a bold title, a muted support line.
        const { points } = item;
        points.rows.forEach((row) => {
          const y = item.y + row.y;
          textBox(slide, row.number, MARGIN, y, POINT_NUM_W - GAP, row.h, { font_size: points.fontPt, bold: true, color: palette.highlight, align: "right", bodyProp: { anchor: "ctr" } });
          const x = MARGIN + POINT_NUM_W;
          const w = BODY_W - POINT_NUM_W;
          if (row.body) {
            richBox(slide, [
              { text: row.title, size: points.fontPt, color: palette.accent, bold: true },
              { text: row.body, size: points.bodyPt, color: COLOR.muted, bold: false },
            ], x, y, w, row.h, { bodyProp: { anchor: "ctr" } });
          } else {
            textBox(slide, row.title, x, y, w, row.h, { font_size: points.fontPt, bold: true, color: palette.accent, bodyProp: { anchor: "ctr" } });
          }
        });
        return;
      }
      textBox(slide, item.items.map((entry) => `• ${entry}`).join("\n"), MARGIN, item.y, BODY_W, item.h, { font_size: BODY_PT });
      return;
    case "paragraph":
      textBox(slide, item.text, MARGIN, item.y, BODY_W, item.h, { font_size: BODY_PT });
      return;
    case "note":
      textBox(slide, `${NOTE_LABEL[item.tone]}｜${item.text}`, MARGIN, item.y, BODY_W, item.h, { font_size: 12, color: COLOR.muted, fill: COLOR[item.tone] });
      return;
    case "table":
      drawTable(state, slide, item);
      return;
    case "kpi":
      drawKpi(state, slide, item);
      return;
    case "chart":
      drawChart(state, slide, item);
      return;
    case "image": {
      // The plan only keeps images resolveImage accepted; resolve again for the absolute path.
      const resolved = state.options.resolveImage?.(item.path) ?? null;
      if (resolved) slide.addImage(resolved, { x: emu(MARGIN), y: emu(item.y), cx: emu(Math.min(BODY_W, item.h * 1.6)), cy: emu(item.h) });
      return;
    }
    case "chain": {
      // Left-to-right chain (diagram.ts chainLayout): rounded boxes joined by right arrows.
      const { plan, y } = item;
      plan.boxes.forEach((box, index) => {
        textBox(slide, box.text, box.x, y + box.y, box.w, box.h, { shape: "roundRect", font_size: plan.fontPt, fill: palette.soft, line: palette.accent, line_size: 1, align: "center", bodyProp: { anchor: "ctr" } });
        const arrow = plan.arrows[index];
        if (arrow) slide.addShape("rightArrow", { x: emu(arrow.x), y: emu(y + arrow.y), cx: emu(arrow.w), cy: emu(arrow.h), fill: palette.accent });
      });
      diagramCaption(slide, item.caption, y + plan.captionY);
      return;
    }
    case "diagram":
      // Lines under boxes, caption below.
      for (const line of item.plan.lines) drawLine(slide, line, item.y);
      for (const box of item.plan.boxes) textBox(slide, box.text, box.x, item.y + box.y, box.w, box.h, box.style);
      diagramCaption(slide, item.caption, item.y + item.plan.height);
      return;
    case "timeline": {
      // Horizontal timeline (diagram.ts timelineLayout): axis line, a rounded marker per milestone, date above, event below.
      const { plan, y } = item;
      slide.addShape("line", { x: emu(plan.axis.x1), y: emu(y + plan.axis.y), cx: emu(plan.axis.x2 - plan.axis.x1), cy: 0, line: COLOR.muted, line_size: 2 });
      for (const { time, event, date, marker, label } of plan.milestones) {
        if (time) textBox(slide, time, date.x, y + date.y, date.w, date.h, { font_size: 12, bold: true, color: palette.accent, align: "center" });
        slide.addShape("roundRect", { x: emu(marker.x), y: emu(y + marker.y), cx: emu(marker.w), cy: emu(marker.h), fill: palette.accent, line: palette.accent });
        textBox(slide, event, label.x, y + label.y, label.w, label.h, { font_size: 12, align: "center" });
      }
      diagramCaption(slide, item.caption, y + plan.captionY);
      return;
    }
    case "agenda": {
      // Numbered agenda rows: an accent number tile, the section title and (when known) its key topics.
      const { plan } = item;
      const columnW = Math.floor((BODY_W - GAP * (item.columns - 1)) / item.columns);
      const titlePt = plan.rowH >= 914_400 ? 20 : 18;
      item.titles.forEach((title, index) => {
        const x = MARGIN + Math.floor(index / item.perColumn) * (columnW + GAP);
        const top = item.y + (index % item.perColumn) * plan.rowH;
        const description = item.descriptions[index] ?? "";
        textBox(slide, String(index + 1).padStart(2, "0"), x, top, plan.tile, plan.tile, { font_size: titlePt, bold: true, color: COLOR.headerText, fill: palette.accent, align: "center", bodyProp: { anchor: "ctr" } });
        const textX = x + plan.tile + GAP;
        const textW = columnW - plan.tile - GAP;
        if (description) {
          richBox(slide, [
            { text: stringOf(title, 80), size: titlePt, color: COLOR.ink, bold: true },
            { text: stringOf(description, 120), size: 12, color: COLOR.muted },
          ], textX, top, textW, plan.tile, { bodyProp: { anchor: "ctr" } });
        } else textBox(slide, stringOf(title, 80), textX, top, textW, plan.tile, { font_size: titlePt, bodyProp: { anchor: "ctr" } });
        if (index % item.perColumn < item.perColumn - 1 && index < item.titles.length - 1) {
          decoRect(slide, textX, top + plan.rowH - Math.floor(GAP / 2), textW, 9_144, palette.rowAlt === COLOR.rowAlt ? "D9DEE5" : palette.link);
        }
      });
      return;
    }
    case "cards":
      item.cards.forEach((card, index) => drawCard(state, slide, card, item.plan.boxes[index]!, item.y, item.plan.titleH, item.plan.linePt, item.plan.bodyOffsets[index] ?? 0));
      drawCaption(slide, item.caption, item.y + item.h);
      return;
    case "compare": {
      // Two columns facing each other with a 「VS」 disc between them.
      const { plan, y } = item;
      item.sides.forEach((side, index) => {
        const box = plan.sides[index]!;
        slide.addShape("rect", { x: emu(box.x), y: emu(y), cx: emu(box.w), cy: emu(box.h), fill: palette.soft, line: palette.soft, name: DECO });
        textBox(slide, side.title, box.x, y, box.w, plan.headerH, { shape: "rect", font_size: 18, bold: true, color: COLOR.headerText, fill: index === 0 ? palette.accent : palette.accent2, line: index === 0 ? palette.accent : palette.accent2, align: "center", bodyProp: { anchor: "ctr" } });
        const bodyX = box.x + CARD_PAD;
        const bodyW = box.w - CARD_PAD * 2;
        const bodyTop = y + plan.headerH + CARD_PAD;
        const bodyH = box.h - plan.headerH - CARD_PAD * 2;
        const rowH = side.lines.length ? Math.floor(bodyH / side.lines.length) : 0;
        // With room to spare, each 「字段：值」 line gets its own band (small label above a larger value, thin
        // dividers between bands) so a short comparison fills the columns instead of floating in the middle.
        const fields = side.lines.map((line) => /^([^：:]{1,12})[：:]\s*(.+)$/u.exec(line));
        if (rowH >= lineHeight(plan.linePt) * 2.4 && fields.every(Boolean)) {
          fields.forEach((match, row) => {
            const rowY = bodyTop + row * rowH;
            if (row > 0) decoRect(slide, bodyX, rowY - DIVIDER_H / 2, bodyW, DIVIDER_H, palette.accent2);
            richBox(slide, [
              { text: match![1]!, size: Math.max(12, plan.linePt - 6), color: COLOR.muted, bold: true },
              { text: match![2]!, size: plan.linePt + 2, color: COLOR.ink, bold: true },
            ], bodyX, rowY + DIVIDER_H, bodyW, rowH - DIVIDER_H * 2, { bodyProp: { anchor: "ctr" } });
          });
        } else {
          textBox(slide, side.lines.join("\n"), bodyX, bodyTop, bodyW, bodyH, { font_size: plan.linePt, color: COLOR.ink, bodyProp: { anchor: "t" } });
        }
      });
      textBox(slide, "VS", plan.vs.x, y + plan.vs.y, plan.vs.w, plan.vs.h, { shape: "ellipse", font_size: 18, bold: true, color: COLOR.headerText, fill: palette.accent2, line: COLOR.headerText, align: "center", bodyProp: { anchor: "ctr", lIns: "0emu", rIns: "0emu" } });
      drawCaption(slide, item.caption, y + item.h);
      return;
    }
    case "summary": {
      // Side-by-side conclusion cards: coloured header with the pillar, a large rating pill, then the finding.
      const { plan, y } = item;
      item.cards.forEach((card, index) => {
        const box = plan.boxes[index]!;
        slide.addShape("rect", { x: emu(box.x), y: emu(y), cx: emu(box.w), cy: emu(box.h), fill: palette.soft, line: palette.soft, name: DECO });
        textBox(slide, card.title, box.x, y, box.w, plan.headerH, { shape: "rect", font_size: 20, bold: true, color: COLOR.headerText, fill: palette.accent, line: palette.accent, align: "center", bodyProp: { anchor: "ctr" } });
        const pillW = Math.min(box.w - CARD_PAD * 2, 1_463_040);
        const offset = plan.bodyOffsets?.[index] ?? 0;
        if (card.badge) drawBadge(state, slide, card, box.x + Math.floor((box.w - pillW) / 2), y + plan.headerH + CARD_PAD + offset, pillW, plan.badgeH - CARD_PAD * 2, 18);
        // 有胶囊：正文紧接胶囊；无胶囊：正文紧贴标题栏（否则会预留一大段胶囊高度，卡片上半全空）。
        const bodyY = card.badge ? y + plan.headerH + plan.badgeH + CARD_PAD + offset : y + plan.headerH + CARD_PAD + offset;
        textBox(slide, card.lines.join("\n"), box.x + CARD_PAD, bodyY, box.w - CARD_PAD * 2, box.h - (bodyY - y) - CARD_PAD, { font_size: plan.linePt, color: COLOR.ink, bodyProp: { anchor: "t" } });
      });
      return;
    }
    case "steps":
      drawSteps(state, slide, item.plan, item.y);
      return;
    default:
      return;
  }
};

/**
 * officegen 0.6.5 opens each chart workbook with a lazy ReadStream and then calls `fs.unlinkSync` on it in
 * the same tick, so the stream fails with ENOENT. While a deck is packaged we skip deletions inside our own
 * temp directories (they are removed as a whole afterwards); every other path is deleted normally.
 */
const guardedRoots = new Set<string>();
let originalUnlinkSync: typeof fs.unlinkSync | null = null;
const deferUnlinkUnder = (root: string): (() => void) => {
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  guardedRoots.add(prefix);
  if (!originalUnlinkSync) {
    const original = fs.unlinkSync;
    originalUnlinkSync = original;
    fs.unlinkSync = ((target: fs.PathLike) => {
      const value = String(target);
      for (const guarded of guardedRoots) if (value.startsWith(guarded)) return;
      original(target);
    }) as typeof fs.unlinkSync;
  }
  return () => {
    guardedRoots.delete(prefix);
    if (!guardedRoots.size && originalUnlinkSync) {
      fs.unlinkSync = originalUnlinkSync;
      originalUnlinkSync = null;
    }
  };
};

const drawCover = (state: RenderState, slide: SlideHandle, page: PlannedPage, asOf: string): void => {
  const { title, details } = page;
  if (!state.styled) {
    textBox(slide, title, MARGIN, 2_011_680, BODY_W, 1_097_280, { font_size: 40, bold: true, color: COLOR.accent, align: "center" });
    const lines = [...details, asOf].filter(Boolean);
    if (lines.length) textBox(slide, lines.join("\n"), MARGIN, 3_200_400, BODY_W, 1_280_160, { font_size: 18, color: COLOR.muted, align: "center" });
    return;
  }
  // Left-aligned title block beside a vertical accent bar on the theme's cover background; the right column
  // carries up to three big numbers (§12.7 #7), so the title block stops a GAP short of it.
  const { palette } = state;
  slide.back = palette.coverBg;
  const metrics = page.coverMetrics ?? [];
  const left = MARGIN + 365_760;
  const leftW = metrics.length ? COVER_METRIC_X - GAP - left : BODY_W - 365_760;
  decoRect(slide, MARGIN, 1_828_800, 91_440, 2_743_200, palette.coverAccent);
  textBox(slide, title, left, 1_828_800, leftW, 1_371_600, { font_size: 40, bold: true, color: palette.coverText, bodyProp: { anchor: "b" } });
  if (details.length) textBox(slide, details.join("\n"), left, 3_291_840, leftW, 1_280_160, { font_size: 18, color: palette.coverMuted });
  if (asOf) textBox(slide, asOf, left, SLIDE_H - 1_005_840, leftW, 365_760, { font_size: 14, color: palette.coverMuted });
  // Right column: label 13pt above, number 64pt (first) / 32pt, unit 24pt / 16pt in the accent below it,
  // delta 13pt underneath. The unit gets its own line: at 64pt a number like 「150.7」 already fills the
  // 2.5-inch column, so a unit beside it would overflow.
  let metricY = COVER_METRIC_TOP;
  for (const metric of metrics) {
    let valuePt = metric.hero ? 64 : 32;
    // Only an unusually long hero number is stepped down; secondary numbers share their line with the unit.
    while (valuePt > 32 && textEmWidth(metric.value) * valuePt * 12_700 > COVER_METRIC_W * 0.95) valuePt -= 2;
    const unitPt = metric.hero ? 24 : 16;
    const labelH = 274_320;
    const valueH = Math.round(valuePt * 12_700 * 1.05);
    // The hero unit sits on its own line (a 64pt number already fills the column); a secondary metric
    // prints 「54.14 GW」 on one line like the reference decks.
    const unitInline = !metric.hero && Boolean(metric.unit);
    const unitH = metric.unit && !unitInline ? Math.round(unitPt * 12_700 * 1.2) : 0;
    textBox(slide, metric.label, COVER_METRIC_X, metricY, COVER_METRIC_W, labelH, { font_size: 13, bold: true, color: palette.coverMuted });
    if (unitInline) {
      inlineBox(slide, [
        { text: metric.value, size: valuePt, color: palette.coverText, bold: true },
        { text: ` ${metric.unit}`, size: unitPt, color: palette.coverAccent, bold: true },
      ], COVER_METRIC_X, metricY + labelH, COVER_METRIC_W, valueH);
    } else {
      textBox(slide, metric.value, COVER_METRIC_X, metricY + labelH, COVER_METRIC_W, valueH, { font_size: valuePt, bold: true, color: palette.coverText });
      if (metric.unit) textBox(slide, metric.unit, COVER_METRIC_X, metricY + labelH + valueH, COVER_METRIC_W, unitH, { font_size: unitPt, bold: true, color: palette.coverAccent });
    }
    let next = metricY + labelH + valueH + unitH;
    if (metric.delta) {
      textBox(slide, metric.delta, COVER_METRIC_X, next, COVER_METRIC_W, 274_320, { font_size: 13, color: palette.coverMuted });
      next += 274_320;
    }
    metricY = next + 182_880;
  }
};

const drawSection = (state: RenderState, slide: SlideHandle, page: PlannedPage): void => {
  const { palette, styled } = state;
  const ink = styled ? palette.sectionText : COLOR.ink;
  const muted = styled ? palette.sectionMuted : COLOR.muted;
  const accent = styled ? palette.accent2 : COLOR.accent;
  if (styled) slide.back = palette.sectionBg;
  const detail = page.section;
  if (!detail) {
    if (styled) decoRect(slide, MARGIN, 1_920_240, 1_097_280, 54_864, palette.accent2);
    if (page.kicker) textBox(slide, page.kicker, MARGIN, 2_103_120, BODY_W, 365_760, { font_size: 14, bold: true, color: accent });
    textBox(slide, page.title, MARGIN, 2_514_600, BODY_W, 914_400, { font_size: 34, bold: true, color: ink });
    const text = page.details.join("\n");
    if (text) textBox(slide, text, MARGIN, 3_520_440, BODY_W, 1_005_840, { font_size: 16, color: muted });
    return;
  }
  // Chapter number, rule, kicker, title and text on the left; the chapter's key points on the right.
  const { layout } = detail;
  textBox(slide, detail.number, layout.number.x, layout.number.y, layout.number.w, layout.number.h, { font_size: layout.number.fontPt, bold: true, color: accent, bodyProp: { anchor: "b" } });
  decoRect(slide, layout.bar.x, layout.bar.y, layout.bar.w, layout.bar.h, accent);
  if (page.kicker) textBox(slide, page.kicker, layout.kicker.x, layout.kicker.y, layout.kicker.w, layout.kicker.h, { font_size: 14, bold: true, color: accent });
  textBox(slide, page.title, layout.title.x, layout.title.y, layout.title.w, layout.title.h, { font_size: layout.title.fontPt, bold: true, color: ink, bodyProp: { anchor: "t" } });
  const text = page.details.join("\n");
  if (text && layout.text.h > 0) textBox(slide, text, layout.text.x, layout.text.y, layout.text.w, layout.text.h, { font_size: 14, color: muted, bodyProp: { anchor: "t" } });
  if (detail.points.length) {
    textBox(slide, "本章要点", layout.pointsLabel.x, layout.pointsLabel.y, layout.pointsLabel.w, layout.pointsLabel.h, { font_size: 14, bold: true, color: accent });
    detail.points.forEach((point, index) => {
      const row = layout.points[index]!;
      const tileY = row.y + Math.floor((row.h - layout.tile) / 2);
      textBox(slide, String(index + 1), row.x, tileY, layout.tile, layout.tile, { shape: "ellipse", font_size: 14, bold: true, color: COLOR.headerText, fill: accent, line: accent, align: "center", bodyProp: { anchor: "ctr", lIns: "0emu", rIns: "0emu" } });
      textBox(slide, point, row.x + layout.tile + GAP, row.y, row.w - layout.tile - GAP, row.h, { font_size: 16, color: ink, bodyProp: { anchor: "ctr" } });
    });
  }
  if (detail.chain && layout.stepsY !== null) drawSteps(state, slide, detail.chain, layout.stepsY);
};

/** D-9: chapter navigation — one tile per chapter, the chapter this page introduces filled with the accent. */
const drawNav = (state: RenderState, slide: SlideHandle, page: PlannedPage): void => {
  const { palette } = state;
  const nav = page.nav;
  if (!nav || !nav.titles.length) return;
  const plan = navLayout(nav.titles.length);
  nav.titles.forEach((title, index) => {
    const box = plan.boxes[index]!;
    const active = index + 1 === nav.current;
    decoRect(slide, box.x, box.y, box.w, box.h, active ? palette.accent : palette.soft);
    textBox(slide, `${String(index + 1).padStart(2, "0")}　${title}`, box.x + CARD_PAD, box.y, box.w - CARD_PAD * 2, box.h, {
      font_size: plan.fontPt, bold: active, color: active ? COLOR.headerText : palette.accent, align: "center", bodyProp: { anchor: "ctr" },
    });
  });
};

/** D-9: closing disclaimer on a soft panel. */
const drawDisclaimer = (state: RenderState, slide: SlideHandle, page: PlannedPage): void => {
  const { palette } = state;
  const top = BODY_TOP + 457_200;
  const height = BODY_BOTTOM - top - 457_200;
  decoRect(slide, MARGIN, top, BODY_W, height, palette.soft);
  const text = page.details.join("\n");
  if (text) textBox(slide, text, MARGIN + CARD_PAD * 2, top + CARD_PAD * 2, BODY_W - CARD_PAD * 4, height - CARD_PAD * 4, { font_size: 14, color: COLOR.muted, bodyProp: { anchor: "ctr" } });
};

/**
 * PowerPoint: 16:9 deck. Each slide may carry plain `bullets` or typed `blocks` (table / native chart /
 * KPI cards / notes / images). Pagination comes from pages.ts (planDeckPages), the same plan the workbench
 * preview draws, so both always agree on page count and element placement; this function only draws it.
 */
export async function buildPptx(spec: PptxSpec, options: PptxBuildOptions = {}): Promise<Uint8Array> {
  const slides = Array.isArray(spec.slides) ? spec.slides : bad("pptx: slides 必须是数组");
  if (!slides.length) bad("pptx: 至少需要一页幻灯片");
  if (slides.length > LIMITS.slides) bad(`pptx: 最多 ${LIMITS.slides} 页`);
  const plan = planDeckPages(spec, { imageAvailable: (path) => Boolean(options.resolveImage?.(path)) });
  const usesCharts = plan.pages.some((page) => page.items.some((item) => item.kind === "chart"));
  // officegen writes each chart's embedded workbook to tempDir before packaging; keep it out of the cwd.
  const tempDir = usesCharts ? await mkdtemp(join(tmpdir(), "ob-pptx-")) : null;
  try {
    const doc = (tempDir ? officegen({ type: "pptx", tempDir: `${tempDir}${sep}` }) : officegen("pptx")) as PptxDoc & { setWidescreen?: (wide: boolean) => void; makeNewSlide(): SlideHandle };
    doc.setWidescreen?.(true);
    const sources = new Map((Array.isArray(spec.sources) ? spec.sources : []).filter((source) => source && typeof source.id === "string").map((source) => [source.id, source]));
    const state: RenderState = { charts: [], sources, options, palette: plan.palette as Palette, styled: plan.styled };
    for (const page of plan.pages) {
      const slide = doc.makeNewSlide() as unknown as SlideHandle;
      if (page.kind === "cover") drawCover(state, slide, page, plan.asOf);
      else if (page.kind === "section") drawSection(state, slide, page);
      else if (page.kind === "nav") {
        drawHeader(state, slide, page);
        drawNav(state, slide, page);
        drawFooter(state, slide, page);
      } else if (page.kind === "disclaimer") {
        drawHeader(state, slide, page);
        drawDisclaimer(state, slide, page);
        drawFooter(state, slide, page);
      } else {
        drawHeader(state, slide, page);
        for (const item of page.items) drawItem(state, slide, item);
        drawFooter(state, slide, page);
      }
      if (page.speakerNotes && typeof slide.setSpeakerNote === "function") slide.setSpeakerNote(page.speakerNotes);
    }
    await Promise.all(state.charts);
    if (!tempDir) return await collect(doc);
    const release = deferUnlinkUnder(tempDir);
    try {
      return await collect(doc);
    } finally {
      release();
    }
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  }
}
