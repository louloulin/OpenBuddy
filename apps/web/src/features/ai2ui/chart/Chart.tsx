import type { ReactNode } from "react";

/**
 * AI2UI 图表（20261128-ui §8.5 M2-4）：只画 5 种基础图，SVG 自绘，不引入图表库。
 * 数据来自组件 props，已经是校验后的有限点集（≤ 2000 点）。
 */
export interface ChartPoint {
  x: number;
  y: number;
}

export interface ChartSeries {
  name?: string;
  points: ChartPoint[];
}

export interface ChartValues {
  series: ChartSeries[];
  slices: { label: string; value: number }[];
}

const obj = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const num = (value: unknown): number | null => {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/** 把 line/bar/area/scatter 的 points / series，以及 pie 的 values 统一成绘图数据。 */
export function chartValuesOf(props: Record<string, unknown>): ChartValues {
  const slices = arr(props.values ?? props.slices ?? props.data)
    .map((item) => obj(item))
    .map((item) => ({ label: String(item.label ?? item.key ?? ""), value: num(item.value) ?? 0 }))
    .filter((item) => item.label);
  if (slices.length) return { series: [], slices };

  const toPoints = (raw: unknown, offset = 0): ChartPoint[] =>
    arr(raw)
      .map((item, index) => {
        if (Array.isArray(item)) {
          const x = num(item[0]);
          const y = num(item[1]);
          return x === null || y === null ? null : { x, y };
        }
        const record = obj(item);
        const y = num(record.y ?? record.value);
        if (y === null) return null;
        const x = num(record.x) ?? index + offset;
        return { x, y };
      })
      .filter((point): point is ChartPoint => point !== null);

  const rawSeries = arr(props.series);
  if (rawSeries.length) {
    return {
      series: rawSeries.map((item) => {
        const record = obj(item);
        return { name: record.name === undefined ? undefined : String(record.name), points: toPoints(record.points ?? record.values) };
      }),
      slices: [],
    };
  }
  const points = toPoints(props.points);
  const name = props.name === undefined ? undefined : String(props.name);
  return { series: points.length ? [{ name, points }] : [], slices: [] };
}

const PALETTE = [
  "var(--ob-accent, #3d7bfd)",
  "var(--ob-success, #3fa66a)",
  "var(--ob-warning, #d99a2b)",
  "var(--ob-danger, #d9534f)",
  "var(--ob-info, #4a90d9)",
];

const PAD = { left: 34, right: 10, top: 10, bottom: 20 };
const WIDTH = 320;

function scale(value: number, min: number, max: number, from: number, to: number): number {
  if (max === min) return (from + to) / 2;
  return from + ((value - min) / (max - min)) * (to - from);
}

function Axis({ min, max, height }: { min: number; max: number; height: number }) {
  const lines = [0, 0.5, 1];
  return (
    <g className="a2ui-chart__axis" aria-hidden>
      {lines.map((ratio) => {
        const y = PAD.top + ratio * (height - PAD.top - PAD.bottom);
        const value = max - ratio * (max - min);
        return (
          <g key={ratio}>
            <line x1={PAD.left} x2={WIDTH - PAD.right} y1={y} y2={y} stroke="var(--ob-border-subtle, rgba(0,0,0,.08))" strokeWidth={1} />
            <text x={PAD.left - 6} y={y + 3} textAnchor="end" fontSize={8} fill="var(--ob-fg-tertiary, #8a8f98)">
              {Math.abs(value) >= 1000 ? `${Math.round(value / 100) / 10}k` : Math.round(value * 10) / 10}
            </text>
          </g>
        );
      })}
    </g>
  );
}

function linePath(points: ChartPoint[], xScale: (x: number) => number, yScale: (y: number) => number): string {
  return points.map((point, index) => `${index === 0 ? "M" : "L"}${xScale(point.x)},${yScale(point.y)}`).join(" ");
}

/** 图表本体。`values` 由 chartValuesOf 产出；空数据渲染一行提示。 */
export function Chart({ kind, values, height, ariaLabel }: { kind: string; values: ChartValues; height: number; ariaLabel: string }): ReactNode {
  const innerW = WIDTH - PAD.left - PAD.right;
  const allPoints = values.series.flatMap((series) => series.points);

  if (kind === "pie") {
    const total = values.slices.reduce((sum, slice) => sum + Math.max(slice.value, 0), 0);
    if (!total) return <div className="a2ui-chart a2ui-chart--empty">暂无数据</div>;
    const cx = WIDTH / 2;
    const cy = height / 2;
    const radius = Math.min(cx, cy) - 10;
    let angle = -Math.PI / 2;
    return (
      <div className="a2ui-chart">
        <svg viewBox={`0 0 ${WIDTH} ${height}`} width="100%" height={height} role="img" aria-label={ariaLabel}>
          {values.slices.map((slice, index) => {
            const portion = (Math.max(slice.value, 0) / total) * Math.PI * 2;
            const end = angle + portion;
            const x1 = cx + radius * Math.cos(angle);
            const y1 = cy + radius * Math.sin(angle);
            const x2 = cx + radius * Math.cos(end);
            const y2 = cy + radius * Math.sin(end);
            const large = portion > Math.PI ? 1 : 0;
            const path = `M${cx},${cy} L${x1},${y1} A${radius},${radius} 0 ${large} 1 ${x2},${y2} Z`;
            angle = end;
            return <path key={index} d={path} fill={PALETTE[index % PALETTE.length]} opacity={0.9} />;
          })}
        </svg>
        <ul className="a2ui-chart__legend">
          {values.slices.map((slice, index) => (
            <li key={index}>
              <span className="a2ui-chart__swatch" style={{ background: PALETTE[index % PALETTE.length] }} />
              {slice.label} {((slice.value / total) * 100).toFixed(0)}%
            </li>
          ))}
        </ul>
      </div>
    );
  }

  if (!allPoints.length) return <div className="a2ui-chart a2ui-chart--empty">暂无数据</div>;

  const xMin = Math.min(...allPoints.map((point) => point.x));
  const xMax = Math.max(...allPoints.map((point) => point.x));
  const yMin = Math.min(0, ...allPoints.map((point) => point.y));
  const yMax = Math.max(...allPoints.map((point) => point.y), 1);
  const xScale = (x: number) => scale(x, xMin, xMax, PAD.left, WIDTH - PAD.right);
  const yScale = (y: number) => scale(y, yMin, yMax, height - PAD.bottom, PAD.top);

  if (kind === "bar") {
    const groups = Math.max(...values.series.map((series) => series.points.length), 1);
    const groupWidth = innerW / groups;
    const barWidth = Math.max(2, (groupWidth * 0.7) / Math.max(values.series.length, 1));
    return (
      <div className="a2ui-chart">
        <svg viewBox={`0 0 ${WIDTH} ${height}`} width="100%" height={height} role="img" aria-label={ariaLabel}>
          <Axis min={yMin} max={yMax} height={height} />
          {values.series.map((series, seriesIndex) =>
            series.points.map((point, index) => {
              const x = PAD.left + groupWidth * index + groupWidth * 0.15 + barWidth * seriesIndex;
              const y = yScale(point.y);
              return (
                <rect
                  key={`${seriesIndex}-${index}`}
                  x={x}
                  y={Math.min(y, yScale(0))}
                  width={barWidth}
                  height={Math.max(Math.abs(yScale(0) - y), 1)}
                  rx={3}
                  fill={PALETTE[seriesIndex % PALETTE.length]}
                >
                  <title>{`${series.name ?? ""} ${point.x}: ${point.y}`}</title>
                </rect>
              );
            }),
          )}
        </svg>
      </div>
    );
  }

  return (
    <div className="a2ui-chart">
      <svg viewBox={`0 0 ${WIDTH} ${height}`} width="100%" height={height} role="img" aria-label={ariaLabel}>
        <Axis min={yMin} max={yMax} height={height} />
        {values.series.map((series, index) => {
          const color = PALETTE[index % PALETTE.length];
          const points = [...series.points].sort((a, b) => a.x - b.x);
          if (kind === "scatter") {
            return (
              <g key={index}>
                {points.map((point, pointIndex) => (
                  <circle key={pointIndex} cx={xScale(point.x)} cy={yScale(point.y)} r={3.5} fill={color}>
                    <title>{`${series.name ?? ""} ${point.x}: ${point.y}`}</title>
                  </circle>
                ))}
              </g>
            );
          }
          const path = linePath(points, xScale, yScale);
          return (
            <g key={index}>
              {kind === "area" ? (
                <path
                  d={`${path} L${xScale(points[points.length - 1]!.x)},${yScale(0)} L${xScale(points[0]!.x)},${yScale(0)} Z`}
                  fill={color}
                  opacity={0.16}
                />
              ) : null}
              <path d={path} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
            </g>
          );
        })}
      </svg>
    </div>
  );
}
