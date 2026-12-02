import { BODY_W, chartDecorations, COLOR, PT, type Palette } from "@openbuddy/services/office/layout";
import { chartValueFormat } from "@openbuddy/services/office/chart-xml";
import type { PageItem } from "@openbuddy/services/office/pages";

/**
 * D-3: SVG drawing of a planned chart item (pages.ts), for every chart type buildPptx writes natively:
 * column / line / area / pie / doughnut / radar / scatter. Colours come from the deck palette, labels and
 * legend follow chartDecorations and the exporter's chartValueFormat (the same rules the PPTX chart XML
 * uses). Only numbers from the file are drawn.
 *
 * TODO(D-13P / pptx-render): reference lines (block.referenceLines, chart-xml.ts addReferenceLines) are not
 * drawn here yet — its colours live in a private REFERENCE_COLOR map that is not exported. Once the exporter
 * exports that palette (shared constant, not a copy), import it and overlay the target / average line here.
 */

type ChartItem = Extract<PageItem, { kind: "chart" }>;

/** viewBox width; the height keeps the item's aspect ratio. */
const W = 1000;
/** viewBox units per point at the chart's slide width. */
const U = W / (BODY_W / PT);
const TEXT = 11 * U;

const fmt = (value: number): string => {
  if (!Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 10_000) return value.toLocaleString("zh-CN", { maximumFractionDigits: 0 });
  return String(Number(value.toFixed(Math.abs(value) >= 100 ? 1 : 2)));
};

/** Data label text in the precision the exporter prints (`chartValueFormat`), so preview matches the PPTX. */
const formatByCode = (value: number, code: string): string => {
  if (!Number.isFinite(value)) return "—";
  switch (code) {
    case "0": return String(Math.round(value));
    case "0.0": return value.toFixed(1);
    case "#,##0.0": return value.toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    default: return fmt(value);
  }
};

/** Round axis ticks covering [min, max]. */
function niceTicks(min: number, max: number, count = 5): number[] {
  if (min === max) { min -= 1; max += 1; }
  const span = max - min;
  const magnitude = 10 ** Math.floor(Math.log10(span / count));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => span / s <= count) ?? magnitude * 10;
  const ticks: number[] = [];
  for (let v = Math.floor(min / step) * step; v <= Math.ceil(max / step) * step + step / 1e6; v += step) ticks.push(Number(v.toPrecision(12)));
  return ticks;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

function Legend({ names, colors, x, y, width }: { names: string[]; colors: string[]; x: number; y: number; width: number }) {
  const slot = Math.min(180, width / Math.max(1, names.length));
  const start = x + (width - slot * names.length) / 2;
  return (
    <g className="deck-chart__legend">
      {names.map((name, index) => (
        <g key={index} transform={`translate(${start + index * slot}, ${y})`}>
          <rect width={TEXT * 0.8} height={TEXT * 0.8} y={-TEXT * 0.7} fill={colors[index % colors.length]} />
          <text x={TEXT * 1.1} fontSize={TEXT}>{clip(name, 10)}</text>
        </g>
      ))}
    </g>
  );
}

export function DeckChart({ item, palette }: { item: ChartItem; palette: Palette }) {
  const { block, categories, series } = item;
  const H = Math.round((W * item.h) / BODY_W);
  const colors = palette.series.map((c) => `#${c}`);
  const deco = chartDecorations(block.chartType, categories.length, series.length);
  // Same value precision the PPTX prints (chart-xml.ts chartValueFormat), so labels read identically.
  const labelCode = chartValueFormat(series.flatMap((entry) => entry.values));
  const label = (value: number) => formatByCode(value, labelCode);
  const unit = block.unit ? `（${block.unit}）` : "";
  const fullTitle = unit && block.title.endsWith(unit) ? block.title : `${block.title}${unit}`;
  // §12.7 #9: a chart that repeats the page title draws no in-chart title (the slide header owns it).
  const title = item.hideTitle ? "" : fullTitle;
  const titleH = title ? TEXT * 2.2 : TEXT;
  const legendH = deco.legend ? TEXT * 2.2 : 0;
  const round = block.chartType === "pie" || block.chartType === "doughnut";
  let body: React.ReactNode;

  if (round) {
    const values = series[0]!.values.map((v) => Math.max(0, v));
    const total = values.reduce((a, b) => a + b, 0);
    const r = Math.max(10, Math.min(H - titleH - TEXT, W) / 2 - TEXT);
    const cx = W * 0.36, cy = titleH + (H - titleH) / 2;
    const inner = block.chartType === "doughnut" ? r * 0.5 : 0;
    let angle = -Math.PI / 2;
    body = (
      <>
        {total > 0 && values.map((value, index) => {
          const start = angle;
          const sweep = (value / total) * Math.PI * 2;
          angle += sweep;
          if (value <= 0) return null;
          const mid = start + sweep / 2;
          const color = colors[index % colors.length];
          const shape = sweep >= Math.PI * 2 - 1e-6
            ? <circle cx={cx} cy={cy} r={r} fill={color} />
            : <path d={`M${cx},${cy} L${cx + r * Math.cos(start)},${cy + r * Math.sin(start)} A${r},${r} 0 ${sweep > Math.PI ? 1 : 0} 1 ${cx + r * Math.cos(angle)},${cy + r * Math.sin(angle)} Z`} fill={color} />;
          return (
            <g key={index}>
              {shape}
              {deco.dataLabels && sweep > 0.25 && <text x={cx + (r + inner) / 2 * Math.cos(mid)} y={cy + (r + inner) / 2 * Math.sin(mid) + TEXT / 3} textAnchor="middle" fontSize={TEXT} className="deck-chart__value deck-chart__value--on">{`${((value / total) * 100).toFixed(1)}%`}</text>}
              <title>{`${categories[index]}：${fmt(series[0]!.values[index]!)}`}</title>
            </g>
          );
        })}
        {inner > 0 && <circle cx={cx} cy={cy} r={inner} className="deck-chart__hole" />}
        {categories.map((category, index) => (
          <g key={index} transform={`translate(${W * 0.66}, ${titleH + TEXT * 1.6 * (index + 1)})`}>
            <rect width={TEXT * 0.8} height={TEXT * 0.8} y={-TEXT * 0.7} fill={colors[index % colors.length]} />
            <text x={TEXT * 1.1} fontSize={TEXT} className="deck-chart__tick">{clip(category, 14)}</text>
          </g>
        ))}
      </>
    );
  } else if (block.chartType === "radar") {
    const cx = W / 2, cy = titleH + (H - titleH - legendH) / 2;
    const r = Math.max(10, (H - titleH - legendH) / 2 - TEXT * 1.6);
    const max = Math.max(...niceTicks(0, Math.max(0, ...series.flatMap((s) => s.values))));
    const point = (index: number, value: number) => {
      const a = -Math.PI / 2 + (index / categories.length) * Math.PI * 2;
      const k = max > 0 ? Math.max(0, value) / max : 0;
      return [cx + r * k * Math.cos(a), cy + r * k * Math.sin(a)] as const;
    };
    body = (
      <>
        {[0.25, 0.5, 0.75, 1].map((k) => <polygon key={k} className="deck-chart__grid" fill="none" points={categories.map((_, i) => point(i, max * k).join(",")).join(" ")} />)}
        {categories.map((category, i) => {
          const [x, y] = point(i, max * 1.12);
          const [ex, ey] = point(i, max);
          return (
            <g key={i}>
              <line x1={cx} y1={cy} x2={ex} y2={ey} className="deck-chart__grid" />
              <text x={x} y={y + TEXT / 3} textAnchor={Math.abs(x - cx) < 1 ? "middle" : x > cx ? "start" : "end"} fontSize={TEXT} className="deck-chart__tick">{clip(category, 8)}</text>
            </g>
          );
        })}
        {series.map((s, si) => (
          <polygon key={si} points={s.values.map((v, i) => point(i, v).join(",")).join(" ")} fill={colors[si % colors.length]} fillOpacity={0.15} stroke={colors[si % colors.length]} strokeWidth={2 * U}>
            <title>{s.name}</title>
          </polygon>
        ))}
      </>
    );
  } else {
    const scatter = block.chartType === "scatter";
    const left = TEXT * 4.2, right = TEXT, top = titleH, bottom = TEXT * (scatter && block.xTitle ? 3.6 : 2.2) + legendH;
    const plotW = W - left - right, plotH = Math.max(10, H - top - bottom);
    const all = series.flatMap((s) => s.values);
    const yTicks = niceTicks(Math.min(0, ...all), Math.max(0, ...all));
    const yMin = yTicks[0]!, yMax = yTicks[yTicks.length - 1]!;
    const y = (v: number) => top + ((yMax - v) / (yMax - yMin || 1)) * plotH;
    const xs = scatter ? series.flatMap((s) => s.x ?? []) : [];
    const xTicks = scatter ? niceTicks(Math.min(...xs), Math.max(...xs)) : [];
    const xMin = xTicks[0] ?? 0, xMax = xTicks[xTicks.length - 1] ?? 1;
    const step = plotW / Math.max(1, categories.length);
    const cxOf = (i: number) => left + step * i + step / 2;
    const sx = (v: number) => left + ((v - xMin) / (xMax - xMin || 1)) * plotW;
    const barW = (step * 0.7) / series.length;
    body = (
      <>
        {yTicks.map((t) => (
          <g key={t}>
            <line x1={left} x2={W - right} y1={y(t)} y2={y(t)} className="deck-chart__grid" />
            <text x={left - TEXT * 0.5} y={y(t) + TEXT / 3} textAnchor="end" fontSize={TEXT} className="deck-chart__tick">{fmt(t)}</text>
          </g>
        ))}
        <line x1={left} x2={W - right} y1={y(Math.max(yMin, Math.min(0, yMax)))} y2={y(Math.max(yMin, Math.min(0, yMax)))} className="deck-chart__axis" />
        {scatter
          ? xTicks.map((t) => <text key={t} x={sx(t)} y={top + plotH + TEXT * 1.4} textAnchor="middle" fontSize={TEXT} className="deck-chart__tick">{fmt(t)}</text>)
          : categories.map((category, i) => <text key={i} x={cxOf(i)} y={top + plotH + TEXT * 1.4} textAnchor="middle" fontSize={TEXT} className="deck-chart__tick">{clip(category, Math.max(2, Math.floor(step / TEXT)))}</text>)}
        {scatter && block.xTitle && <text x={left + plotW / 2} y={top + plotH + TEXT * 3} textAnchor="middle" fontSize={TEXT} className="deck-chart__axis-title">{block.xTitle}</text>}
        {scatter && block.yTitle && <text transform={`translate(${TEXT}, ${top + plotH / 2}) rotate(-90)`} textAnchor="middle" fontSize={TEXT} className="deck-chart__axis-title">{block.yTitle}</text>}
        {series.map((s, si) => {
          const color = colors[si % colors.length];
          if (scatter) {
            return <g key={si}>{s.values.map((v, i) => <circle key={i} cx={sx(s.x?.[i] ?? i + 1)} cy={y(v)} r={4 * U} fill={color}><title>{`${categories[i] ?? ""}：(${fmt(s.x?.[i] ?? i + 1)}, ${fmt(v)})`}</title></circle>)}</g>;
          }
          if (block.chartType === "line" || block.chartType === "area") {
            const points = s.values.map((v, i) => `${cxOf(i)},${y(v)}`).join(" ");
            const base = y(Math.max(yMin, Math.min(0, yMax)));
            return (
              <g key={si}>
                {block.chartType === "area" && <polygon points={`${cxOf(0)},${base} ${points} ${cxOf(s.values.length - 1)},${base}`} fill={color} fillOpacity={0.35} />}
                <polyline fill="none" stroke={color} strokeWidth={2.5 * U} points={points} />
                {s.values.map((v, i) => (
                  <g key={i}>
                    {block.chartType === "line" && <circle cx={cxOf(i)} cy={y(v)} r={3.5 * U} fill={color}><title>{`${s.name} · ${categories[i]}：${fmt(v)}`}</title></circle>}
                    {deco.dataLabels && <text x={cxOf(i)} y={y(v) - TEXT * 0.6} textAnchor="middle" fontSize={TEXT} className="deck-chart__value">{label(v)}</text>}
                  </g>
                ))}
              </g>
            );
          }
          return s.values.map((v, i) => {
            const x = left + step * i + step * 0.15 + barW * si;
            const base = y(Math.max(yMin, Math.min(0, yMax)));
            return (
              <g key={`${si}-${i}`}>
                <rect x={x} y={Math.min(y(v), base)} width={barW} height={Math.abs(y(v) - base)} fill={color}><title>{`${s.name} · ${categories[i]}：${fmt(v)}`}</title></rect>
                {deco.dataLabels && <text x={x + barW / 2} y={(v >= 0 ? y(v) - TEXT * 0.3 : y(v) + TEXT)} textAnchor="middle" fontSize={TEXT} className="deck-chart__value">{label(v)}</text>}
              </g>
            );
          });
        })}
      </>
    );
  }

  return (
    <svg className="deck-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label={fullTitle} style={{ color: `#${COLOR.ink}` }}>
      {title && <text x={W / 2} y={TEXT * 1.4} textAnchor="middle" fontSize={TEXT * 1.15} className="deck-chart__title">{title}</text>}
      {body}
      {deco.legend && !round && <Legend names={series.map((s) => s.name)} colors={colors} x={0} y={H - TEXT * 0.6} width={W} />}
    </svg>
  );
}
