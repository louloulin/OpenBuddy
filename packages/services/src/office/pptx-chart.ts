/// <reference path="./officegen.d.ts" />
/**
 * PowerPoint KPI cards and native charts (20261206 ARCH-2 split). Chart XML comes from officegen for the
 * native families and from chart-xml.ts for radar / scatter; the final chrome is normalised here.
 */
import { stringOf } from "@openbuddy/office-preview/diagram";
import {
  addAxisUnit, addReferenceLines, chartValueFormat, decorateChartXml, polishChartXml, prebuiltChart, radarChartXml, scatterChartXml, type ReferenceLine,
} from "@openbuddy/office-preview/chart-xml";
import { BODY_W, CARD_PAD, chartDecorations, chartSeriesColors, COLOR, GAP, MARGIN, splitMetricValue } from "@openbuddy/office-preview/layout";
import type { PageItem } from "@openbuddy/office-preview/pages";
import { decoRect, inlineBox, type RenderState, type SlideHandle, textBox, textEmWidth } from "./pptx-primitives.js";

/** Merged into officegen's column / line chart XML: category axis at the bottom, value axis on the left. */
const VERTICAL_AXES = {
  "c:chart": { "c:plotArea": { "c:catAx": { "c:axPos": { "@val": "b" } }, "c:valAx": { "c:axPos": { "@val": "l" } } } },
};

export const drawKpi = (state: RenderState, slide: SlideHandle, item: Extract<PageItem, { kind: "kpi" }>): void => {
  const { y, h: height, items } = item;
  const cardW = Math.floor((BODY_W - GAP * (items.length - 1)) / items.length);
  const { palette, styled } = state;
  // Sample-style KPI cards: no panel, a small label, a big number with its unit in the highlight colour,
  // and the delta in the highlight colour below. A KPI page of its own prints the number at 52pt.
  const tall = height >= 2_286_000;
  const short = height < 1_097_280;
  const valuePt = tall ? 52 : short ? 30 : 44;
  items.forEach(({ value, label, delta }, index) => {
    const x = MARGIN + index * (cardW + GAP);
    if (!styled) {
      textBox(slide, [value, label, delta].filter(Boolean).join("\n"), x, y, cardW, height, { font_size: 18, bold: true, color: COLOR.accent, fill: COLOR.kpiFill, align: "center" });
      return;
    }
    // Hairline divider between cards, centred in the gap.
    if (index > 0) decoRect(slide, x - Math.floor(GAP / 2), y + Math.floor(height * 0.18), 9_144, Math.floor(height * 0.64), "E5E7EB");
    const pad = CARD_PAD;
    const inner = cardW - pad * 2;
    const split = splitMetricValue(value);
    // A non-numeric KPI (「成长期」) has no big-number treatment: cap its size like a label.
    const numeric = /^[-+]?\d/u.test(split.value);
    let size = numeric ? valuePt : Math.min(valuePt, 28);
    // Narrow cards (5–6 KPIs) step the number down so it never overruns the card and can share its line
    // with the unit.
    while (size > 20 && (textEmWidth(split.value) + textEmWidth(split.unit) * 0.5) * size * 12_700 > inner * 0.92) size -= 2;
    const unitSize = Math.max(13, Math.round(size * 0.5));
    const labelH = 228_600;
    const valueH = Math.round(size * 12_700 * 1.05);
    const deltaH = delta ? 228_600 : 0;
    const contentH = labelH + valueH + deltaH;
    const top = tall ? y + Math.floor((height - contentH) / 2) : y + 27_432;
    if (label) textBox(slide, label, x + pad, top, inner, labelH, { font_size: 13, color: COLOR.muted });
    // Number and unit share one paragraph so the unit sits right after the number at a smaller size.
    inlineBox(slide, [
      { text: split.value, size, color: palette.accent, bold: true },
      ...(split.unit ? [{ text: ` ${split.unit}`, size: unitSize, color: palette.highlight, bold: true }] : []),
    ], x + pad, top + labelH, inner, valueH);
    if (delta) textBox(slide, delta, x + pad, top + labelH + valueH, inner, deltaH, { font_size: 13, bold: true, color: palette.highlight });
  });
};

export const drawChart = (state: RenderState, slide: SlideHandle, item: Extract<PageItem, { kind: "chart" }>): void => {
  const { block, categories, series, y, h: height, caption, figure } = item;
  const round = block.chartType === "pie" || block.chartType === "doughnut";
  // officegen 0.6.5 ships native column / line / pie / doughnut / area chart frames (lib/pptx/charts.js);
  // radar / scatter parts come from chart-xml.ts through officegen's prebuilt-chart hook.
  const renderType = (["pie", "doughnut", "line", "area"] as const).find((type) => type === block.chartType) ?? "column";
  const { palette } = state;
  // Pie / doughnut colour slices (one series), the rest colour series; both capped at six hues.
  const colors = chartSeriesColors(palette, round ? categories.length : series.length);
  const titleText = stringOf(block.title, 120);
  const unitText = block.unit ? `（${stringOf(block.unit, 16)}）` : "";
  // D-9: with a figure caption below, the chart keeps no in-chart title (the caption carries the number).
  const title = figure || item.hideTitle ? "" : unitText && !titleText.replace(/\(/g, "（").replace(/\)/g, "）").endsWith(unitText) ? `${titleText}${unitText}` : titleText;
  const custom = block.chartType === "radar" || block.chartType === "scatter" ? block.chartType : null;
  const styled = state.styled || custom !== null;
  const decorations = chartDecorations(block.chartType, categories.length, series.length);
  const values = series.flatMap((entry) => entry.values).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const numberFormat = chartValueFormat(values);
  // Reference lines only apply to the cartesian families we draw natively; a legend names them.
  const references: ReferenceLine[] = !custom && !round && Array.isArray(block.referenceLines)
    ? block.referenceLines.filter((line) => line && Number.isFinite(line.value))
    : [];
  const legend = decorations.legend || references.length > 0;
  const chartInfo: Record<string, unknown> = {
    title,
    renderType,
    x: MARGIN,
    y,
    cx: BODY_W,
    cy: height,
    data: series.map((entry, index) => ({
      name: entry.name,
      // Scatter writes the first series' x values into the workbook's label column.
      labels: custom === "scatter" && series[0]?.x ? series[0].x : categories,
      values: entry.values,
      // Themed decks colour series (or, for pie / doughnut, slices) from the palette (≤ 6 series colours).
      ...(styled ? (round ? { colors: categories.map((_, at) => colors[at % colors.length]!) } : { color: colors[index % colors.length]! }) : {}),
    })),
    // officegen's column / line / area templates put the category axis on the left and the value axis at
    // the bottom (copied from its horizontal bar template); Keynote refuses to open such files.
    ...(round || custom ? {} : { xml: VERTICAL_AXES }),
  };
  // Chart part XML: ours for radar / scatter, officegen's otherwise; both get labels / legend / text size.
  const partXml = custom
    ? (custom === "radar" ? radarChartXml : scatterChartXml)({
        title,
        categories,
        series: series.map((entry, index) => ({ ...entry, color: colors[index % colors.length]! })),
        ...(block.xTitle ? { xTitle: stringOf(block.xTitle, 60) } : {}),
        ...(block.yTitle ? { yTitle: stringOf(block.yTitle, 60) } : {}),
      })
    : typeof slide.createChart === "function" ? slide.createChart(chartInfo).toXML() : null;
  // Small whole-number counts: step the value axis by 1 so Keynote does not label 0.5 steps as "1, 1, 2, 2".
  const wholeSteps = !round && !custom && values.length > 0 && values.every((value) => Number.isInteger(value)) && Math.max(...values.map(Math.abs)) <= 8;
  // Keynote ignores majorUnit and always draws four intervals, so the axis maximum is also fixed to a multiple of 4.
  const axisMax = wholeSteps ? Math.max(4, Math.ceil(Math.max(...values) / 4) * 4) : 0;
  const axisXml = partXml && wholeSteps && values.every((value) => value >= 0)
    ? partXml.replace(/(<c:valAx>[\s\S]*?<c:orientation val="minMax"\/>)/, `$1<c:max val="${axisMax}"/><c:min val="0"/>`)
      .replace(/<\/c:valAx>/, `<c:majorUnit val="${axisMax / 4}"/></c:valAx>`)
    : partXml;
  // D-11: put the unit on the value axis (cartesian charts with a unit).
  const axisWithUnit = axisXml && block.unit && !custom && !round ? addAxisUnit(axisXml, stringOf(block.unit, 16)) : axisXml;
  // Reference lines go in after decorateChartXml so their own series never gets a bar-style label position.
  const decorated = axisWithUnit ? decorateChartXml(axisWithUnit, { dataLabels: decorations.dataLabels, legend, numberFormat, textSize: 1100 }) : null;
  const withRefs = decorated && references.length ? addReferenceLines(decorated, references, categories.length) : decorated;
  // #8: finally normalise the visual chrome (E5E7EB hairline grid on value axes only, D1D5DB axis lines,
  // 6B7280 tick / legend labels, 60 % bar gap) on every chart family, our parts and officegen's alike.
  const polished = withRefs ? polishChartXml(withRefs) : null;
  const prebuilt = polished ? prebuiltChart(polished) : null;
  // officegen swallows workbook.save errors (e.g. ENOSPC) without calling back: fail instead of hanging.
  state.charts.push(new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("pptx: 图表数据写入临时目录失败（超时）")), 15_000);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    const fail = (error: unknown) => {
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    slide.addChart({ ...chartInfo, ...(prebuilt ?? {}) }, done, fail);
  }));
  // D-9: figure caption under the chart; when figure numbering is on it carries 「图 n-m」 + title.
  if (caption) textBox(slide, caption, MARGIN, y + height + 27_432, BODY_W, 246_888, { font_size: 11, color: COLOR.muted });
};
