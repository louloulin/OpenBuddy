/**
 * D-8: native radar and scatter chart parts. officegen 0.6.5 only ships bar / line / pie / area / doughnut
 * templates, so for these two types we hand officegen a chart object whose `toXML()` returns the chart part
 * written here (officegen's `cbMakeCharts` returns any object with `getClass() === "OfficeChart"` unchanged).
 * officegen still writes the embedded workbook, relationships and content types, so the chart stays
 * editable in PowerPoint and Keynote ("Edit data" opens the same numbers).
 *
 * Workbook layout written by officegen's addChart: row 1 = series names from column B, column A = labels
 * from row 2, series i in column B+i. The references below point at exactly those cells, and every
 * reference carries a cache so viewers draw without opening the workbook.
 */

export interface NativeChartSeries {
  readonly name: string;
  readonly values: readonly number[];
  /** Scatter only: x value of each point (same length as `values`). */
  readonly x?: readonly number[];
  readonly color?: string;
}

export interface NativeChartSpec {
  readonly title: string;
  /** Radar: one label per axis. Scatter: point labels (column A of the workbook holds the first series' x). */
  readonly categories: readonly string[];
  readonly series: readonly NativeChartSeries[];
  readonly xTitle?: string;
  readonly yTitle?: string;
}

const esc = (value: string): string =>
  value.replace(/[&<>"]/g, (char) => (char === "&" ? "&amp;" : char === "<" ? "&lt;" : char === ">" ? "&gt;" : "&quot;"))
    // XML 1.0 forbids most C0 controls even when escaped.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");

/** Spreadsheet column letter for a 1-based index (1 → A, 27 → AA). */
export const columnLetter = (index: number): string => {
  let n = index;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
};

const num = (value: number): string => (Number.isFinite(value) ? String(Number(value.toPrecision(15))) : "0");
const range = (column: string, count: number) => `Sheet1!$${column}$2:$${column}$${count + 1}`;

const strRef = (ref: string, values: readonly string[]) =>
  `<c:strRef><c:f>${ref}</c:f><c:strCache><c:ptCount val="${values.length}"/>${values.map((value, idx) => `<c:pt idx="${idx}"><c:v>${esc(value)}</c:v></c:pt>`).join("")}</c:strCache></c:strRef>`;

const numRef = (ref: string, values: readonly number[]) =>
  `<c:numRef><c:f>${ref}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${values.length}"/>${values.map((value, idx) => `<c:pt idx="${idx}"><c:v>${num(value)}</c:v></c:pt>`).join("")}</c:numCache></c:numRef>`;

const numLit = (values: readonly number[]) =>
  `<c:numLit><c:formatCode>General</c:formatCode><c:ptCount val="${values.length}"/>${values.map((value, idx) => `<c:pt idx="${idx}"><c:v>${num(value)}</c:v></c:pt>`).join("")}</c:numLit>`;

const fill = (color: string | undefined) => (color ? `<a:solidFill><a:srgbClr val="${esc(color)}"/></a:solidFill>` : "");

const seriesName = (index: number, name: string) => `<c:tx>${strRef(`Sheet1!$${columnLetter(index + 2)}$1`, [name])}</c:tx>`;

const marker = (color: string | undefined, size: number) =>
  `<c:marker><c:symbol val="circle"/><c:size val="${size}"/>${color ? `<c:spPr>${fill(color)}<a:ln w="9525">${fill(color)}</a:ln></c:spPr>` : ""}</c:marker>`;

/** Rich text run used for chart and axis titles (East Asian font so CJK titles do not fall back). */
const richTitle = (text: string, size: number) =>
  `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}" b="1"/></a:pPr><a:r><a:rPr lang="zh-CN" sz="${size}" b="1"/><a:t>${esc(text)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`;

const TEXT_PROPS = `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1100"/></a:pPr><a:endParaRPr lang="zh-CN"/></a:p></c:txPr>`;
// A restrained grid: hairline, very light, so the data reads first (the samples keep gridlines quiet).
const GRID = `<c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="E5E7EB"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>`;

/** Chart chrome shared with the workbench preview (chat.css `.deck-chart__*`). */
export const CHART_GRID_COLOR = "E5E7EB";
export const CHART_AXIS_COLOR = "D1D5DB";
export const CHART_TICK_COLOR = "6B7280";
export const CHART_LABEL_COLOR = "1F2937";

const AXIS_LINE = `<c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="${CHART_AXIS_COLOR}"/></a:solidFill></a:ln></c:spPr>`;
const AXIS_TEXT = `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1000"><a:solidFill><a:srgbClr val="${CHART_TICK_COLOR}"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="zh-CN"/></a:p></c:txPr>`;
const LEGEND_TEXT = AXIS_TEXT;

/**
 * Number format for printed values: whole numbers print as integers, fractions keep one decimal, large
 * fractions get thousands separators. Keeps labels the same precision across a chart's series.
 */
export const chartValueFormat = (values: readonly number[]): string => {
  const finite = values.filter((value) => Number.isFinite(value));
  if (!finite.length) return "General";
  if (finite.every((value) => Number.isInteger(value))) return "0";
  const max = Math.max(...finite.map((value) => Math.abs(value)));
  return max >= 100 ? "#,##0.0" : "0.0";
};

/** A reference value printed in a series name / legend: integers plain, fractions to two decimals. */
const formatLabel = (value: number): string =>
  Number.isFinite(value) ? (Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)))) : "—";

/** A horizontal target / average line drawn over a bar, line or area chart. */
export interface ReferenceLine {
  readonly label: string;
  readonly value: number;
  /** "target" (red) or "average" (grey); default target. */
  readonly kind?: "target" | "average";
}

const REFERENCE_COLOR: Readonly<Record<string, string>> = { target: "C00000", average: "595959" };

/**
 * D-9: paints reference lines (target / industry average) over a bar / line / area chart part as an extra
 * dashed line series in a sibling `c:lineChart` that shares the chart's axes (the combo-chart layout
 * PowerPoint and Keynote both open). Values are written as `c:numLit`, so no workbook column is needed;
 * the series name carries the figure ("目标 30") and the renderer keeps the legend visible. Returns the
 * part unchanged for pie / doughnut / radar / scatter or when an axis id is missing.
 */
export const addReferenceLines = (xml: string, lines: readonly ReferenceLine[], points: number): string => {
  if (!lines.length || points <= 0) return xml;
  const family = /<c:(barChart|lineChart|areaChart)>/.exec(xml)?.[1];
  if (!family) return xml;
  const ids = [...xml.matchAll(/<c:axId val="([^"]+)"\/>/g)].map((match) => match[1]!).filter((value, index, all) => all.indexOf(value) === index).slice(0, 2);
  if (ids.length < 2) return xml;
  const series = lines
    .filter((line) => Number.isFinite(line.value))
    .map((line, index) => {
      const color = REFERENCE_COLOR[line.kind ?? "target"] ?? REFERENCE_COLOR.target!;
      const name = `${line.label} ${formatLabel(line.value)}`;
      const literals = Array.from({ length: points }, (_, at) => `<c:pt idx="${at}"><c:v>${num(line.value)}</c:v></c:pt>`).join("");
      return `<c:ser><c:idx val="${900 + index}"/><c:order val="${900 + index}"/>` +
        `<c:tx>${strRef(`Sheet1!$ZZ$1`, [name])}</c:tx>` +
        `<c:spPr><a:ln w="19050"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:prstDash val="dash"/></a:ln></c:spPr>` +
        `<c:marker><c:symbol val="none"/></c:marker>` +
        `<c:val><c:numLit><c:formatCode>General</c:formatCode><c:ptCount val="${points}"/>${literals}</c:numLit></c:val></c:ser>`;
    })
    .join("");
  if (!series) return xml;
  const overlay = `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}<c:marker val="1"/>` +
    ids.map((id) => `<c:axId val="${id}"/>`).join("") + `</c:lineChart>`;
  // Insert right after the base chart element so the shared axes follow it, as the plot-area schema requires.
  return xml.replace(new RegExp(`</c:${family}>`), (close) => `${close}${overlay}`);
};

/**
 * D-11: value-axis unit. Injects a vertical axis title ("单位：亿元", or the unit verbatim when it is
 * already bracketed) into the value axis of a column / line / area chart part, so the scale is readable
 * without repeating the unit everywhere. No-op when the part has no value axis or already has an axis
 * title. The title is placed before `c:numFmt`, where CT_ValAx expects it.
 */
export const addAxisUnit = (xml: string, unit: string): string => {
  const value = unit.trim();
  if (!value) return xml;
  const label = /^[（(]/.test(value) ? value : `单位：${value}`;
  const title = `<c:title><c:tx><c:rich><a:bodyPr rot="-5400000" vert="horz"/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1000"/></a:pPr><a:r><a:rPr lang="zh-CN" sz="1000"/><a:t>${esc(label)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`;
  return xml.replace(/<c:valAx>([\s\S]*?)<\/c:valAx>/, (whole, body: string) => {
    if (body.includes("<c:title>")) return whole;
    const next = body.includes("<c:numFmt ") ? body.replace("<c:numFmt ", `${title}<c:numFmt `) : body.replace(/(<c:crossAx )/, `${title}$1`);
    return `<c:valAx>${next}</c:valAx>`;
  });
};

const chartSpace = (title: string, plotArea: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
  `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
  `<c:date1904 val="0"/><c:lang val="zh-CN"/><c:roundedCorners val="0"/>` +
  `<c:chart>${title ? richTitle(title, 1400) : ""}<c:autoTitleDeleted val="${title ? 0 : 1}"/><c:plotArea><c:layout/>${plotArea}</c:plotArea>` +
  `<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>` +
  `${TEXT_PROPS}<c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`;

/** `c:radarChart` with a category axis (one spoke per category) and a value axis. */
export function radarChartXml(spec: NativeChartSpec): string {
  const count = spec.categories.length;
  const cat = strRef(range("A", count), spec.categories);
  const series = spec.series.map((entry, index) =>
    `<c:ser><c:idx val="${index}"/><c:order val="${index}"/>${seriesName(index, entry.name)}` +
    `<c:spPr><a:ln w="28575">${fill(entry.color)}</a:ln></c:spPr>${marker(entry.color, 6)}` +
    `<c:cat>${cat}</c:cat><c:val>${numRef(range(columnLetter(index + 2), count), entry.values.slice(0, count))}</c:val></c:ser>`).join("");
  const plot =
    `<c:radarChart><c:radarStyle val="marker"/><c:varyColors val="0"/>${series}<c:axId val="50010001"/><c:axId val="50010002"/></c:radarChart>` +
    `<c:catAx><c:axId val="50010001"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/>${GRID}` +
    `<c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>` +
    `<c:crossAx val="50010002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>` +
    `<c:valAx><c:axId val="50010002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/>${GRID}` +
    `<c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="cross"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>` +
    `<c:crossAx val="50010001"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>`;
  return chartSpace(spec.title, plot);
}

/** X values a scatter series is drawn with: its own `x`, else numeric categories, else 1..n. */
export const scatterXValues = (spec: Pick<NativeChartSpec, "categories">, entry: Pick<NativeChartSeries, "x" | "values">): number[] => {
  const n = entry.values.length;
  if (entry.x && entry.x.length >= n && entry.x.slice(0, n).every((value) => Number.isFinite(value))) return entry.x.slice(0, n).map(Number);
  const parsed = spec.categories.slice(0, n).map((label) => Number(String(label).replace(/[,，%\s]/g, "")));
  if (parsed.length === n && parsed.every((value) => Number.isFinite(value))) return parsed;
  return entry.values.map((_, index) => index + 1);
};

/**
 * `c:scatterChart` (markers only) with two value axes. Column A of the workbook holds the first series'
 * x values (pass them as the officegen labels); a series with different x values gets them as literals.
 */
export function scatterChartXml(spec: NativeChartSpec): string {
  const first = spec.series[0] ? scatterXValues(spec, spec.series[0]) : [];
  const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((value, index) => value === b[index]);
  const series = spec.series.map((entry, index) => {
    const xs = scatterXValues(spec, entry);
    const xVal = same(xs, first) ? numRef(range("A", xs.length), xs) : numLit(xs);
    return `<c:ser><c:idx val="${index}"/><c:order val="${index}"/>${seriesName(index, entry.name)}` +
      `<c:spPr><a:ln w="19050"><a:noFill/></a:ln></c:spPr>${marker(entry.color, 8)}` +
      `<c:xVal>${xVal}</c:xVal><c:yVal>${numRef(range(columnLetter(index + 2), entry.values.length), entry.values)}</c:yVal><c:smooth val="0"/></c:ser>`;
  }).join("");
  const axis = (id: number, cross: number, pos: "b" | "l", title?: string) =>
    `<c:valAx><c:axId val="${id}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${pos}"/>${GRID}` +
    `${title ? richTitle(title, 1100) : ""}<c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>` +
    `<c:crossAx val="${cross}"/><c:crosses val="autoZero"/><c:crossBetween val="midCat"/></c:valAx>`;
  const plot =
    `<c:scatterChart><c:scatterStyle val="lineMarker"/><c:varyColors val="0"/>${series}<c:axId val="50020001"/><c:axId val="50020002"/></c:scatterChart>` +
    axis(50020001, 50020002, "b", spec.xTitle) + axis(50020002, 50020001, "l", spec.yTitle);
  return chartSpace(spec.title, plot);
}

/** The object officegen's addChart accepts in place of a chart description (see file header). */
export const prebuiltChart = (xml: string) => ({ getClass: () => "OfficeChart", toXML: () => xml });

export interface ChartXmlDecorations {
  /** Value labels on every series (pie / doughnut: percentages). */
  readonly dataLabels: boolean;
  readonly legend: boolean;
  /** Chart text size in hundredths of a point (officegen defaults to 1800). */
  readonly textSize?: number;
  /** Number format for value labels (see chartValueFormat); pie / doughnut always use 0%. */
  readonly numberFormat?: string;
}

/** Where a value label sits per chart family; area / doughnut / radar / scatter accept no explicit position. */
const LABEL_POSITION: Readonly<Record<string, string>> = { barChart: "outEnd", lineChart: "t", pieChart: "bestFit" };

const dataLabelsXml = (family: string, numberFormat: string): string => {
  const round = family === "pieChart" || family === "doughnutChart";
  const position = LABEL_POSITION[family];
  const format = round ? "0%" : numberFormat;
  return `<c:dLbls><c:numFmt formatCode="${format}" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>` +
    `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1000"><a:solidFill><a:srgbClr val="${CHART_LABEL_COLOR}"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="zh-CN"/></a:p></c:txPr>` +
    `${position ? `<c:dLblPos val="${position}"/>` : ""}<c:showLegendKey val="0"/><c:showVal val="${round ? 0 : 1}"/><c:showCatName val="0"/>` +
    `<c:showSerName val="0"/><c:showPercent val="${round ? 1 : 0}"/><c:showBubbleSize val="0"/>${round ? `<c:showLeaderLines val="1"/>` : ""}</c:dLbls>`;
};

/**
 * D-8/#8: data labels, legend and text size for a chart part (officegen's or ours). Labels go into each
 * `c:ser` right before its `c:cat` / `c:xVal` (CT_*Ser order: … dPt, dLbls, trendline, errBars, cat, val),
 * so the part stays schema-valid; without a legend the `c:legend` element is removed, otherwise it moves
 * to the bottom like the sample decks.
 */
export function decorateChartXml(xml: string, options: ChartXmlDecorations): string {
  const family = /<c:(barChart|lineChart|areaChart|pieChart|doughnutChart|radarChart|scatterChart)>/.exec(xml)?.[1] ?? "";
  let out = xml;
  if (options.dataLabels && family) {
    const labels = dataLabelsXml(family, options.numberFormat ?? "General");
    out = out.replace(/<c:ser>[\s\S]*?<\/c:ser>/g, (ser) => (ser.includes("<c:dLbls>") ? ser : ser.replace(/(\s*)<c:(cat|xVal)>/, (_, space: string, tag: string) => `${space}${labels}${space}<c:${tag}>`)));
  }
  out = options.legend
    ? out.replace(/<c:legendPos val="[a-z]+"\s*\/>/, `<c:legendPos val="b"/>`)
    : out.replace(/\s*<c:legend>[\s\S]*?<\/c:legend>/, "");
  if (options.textSize) {
    // Only the chart-level default (the last c:txPr, a direct child of c:chartSpace) is resized; a chart
    // title without its own size inherits it, so it gets an explicit, larger bold size.
    const at = out.lastIndexOf("<c:txPr>");
    const end = at < 0 ? -1 : out.indexOf("</c:txPr>", at);
    if (end > at) out = out.slice(0, at) + out.slice(at, end).replace(/sz="\d+"/, `sz="${Math.round(options.textSize)}"`) + out.slice(end);
    out = out.replace(/<c:title>[\s\S]*?<\/c:title>/, (title) => title.replace(/<a:defRPr\s*\/>/, `<a:defRPr sz="${Math.round(options.textSize! * 1.3)}" b="1"/>`));
  }
  return out;
}

/** Remove any gridline element from an axis body (either the decorated or the bare form). */
const clearGridlines = (axis: string): string =>
  axis.replace(/<c:majorGridlines>[\s\S]*?<\/c:majorGridlines>/g, "").replace(/<c:majorGridlines\s*\/>/g, "");

/**
 * #8: one axis of the sample-deck look. Value axes carry the E5E7EB hairline grid; category axes never do
 * (a grid there just competes with the bars). Both get a D1D5DB axis line and 6B7280, 10 pt tick labels.
 * New children are only inserted when absent and always before `c:crossAx`, where CT_CatAx/CT_ValAx expect
 * `c:spPr` / `c:txPr`; nothing is ever reordered or renamed.
 */
const styleAxis = (axis: string, withGrid: boolean): string => {
  let out = clearGridlines(axis);
  // Add the axis chrome before the grid: the grid's own `c:spPr` must not stand in for the axis line.
  if (!out.includes("<c:spPr>")) out = out.replace(/(<c:crossAx )/, `${AXIS_LINE}$1`);
  if (!out.includes("<c:txPr>")) out = out.replace(/(<c:crossAx )/, `${AXIS_TEXT}$1`);
  if (withGrid) out = out.replace(/(<c:axPos val="[a-z]"\s*\/>)/, `$1${GRID}`);
  return out;
};

/**
 * #8: chart-part polish for both officegen's parts and the radar / scatter parts above. Value axes get the
 * faint E5E7EB gridline, category axes lose theirs, axes/ticks turn the sample greys, bars get a comfortable
 * 60 % gap and −10 % overlap, and the legend text matches the muted tick colour. Only chart XML is touched;
 * axis ids and the rest of the structure stay as written.
 */
export function polishChartXml(xml: string): string {
  let out = xml;
  // A radar draws its spokes as the category axis' gridlines; keep those (the value axis still carries the
  // concentric polygons). Bar / line / area category axes lose their vertical grid as intended.
  const radar = out.includes("<c:radarChart>");
  out = out.replace(/<c:valAx>[\s\S]*?<\/c:valAx>/g, (axis) => styleAxis(axis, true));
  out = out.replace(/<c:catAx>[\s\S]*?<\/c:catAx>/g, (axis) => styleAxis(axis, radar));
  out = out.replace(/<c:barChart>[\s\S]*?<\/c:barChart>/g, (chart) => {
    let next = chart.replace(/<c:gapWidth val="-?\d+"\s*\/>/, '<c:gapWidth val="60"/>');
    next = next.replace(/<c:overlap val="-?\d+"\s*\/>/, '<c:overlap val="-10"/>');
    if (!next.includes("<c:gapWidth ")) next = next.replace(/(<c:axId val=")/, '<c:gapWidth val="60"/>$1');
    if (!next.includes("<c:overlap ")) next = next.replace(/(<c:gapWidth val="60"\/>)/, '$1<c:overlap val="-10"/>');
    return next;
  });
  out = out.replace(/<c:legend>([\s\S]*?)<\/c:legend>/g, (whole, body: string) => (body.includes("<c:txPr>") ? whole : `<c:legend>${body}${LEGEND_TEXT}</c:legend>`));
  return out;
}
