/**
 * Native diagram layout shared by the PPTX exporter (index.ts) and the workbench deck preview (D-3):
 * mermaid parsing (flowchart chains / branched graphs, sankey-beta, timeline) and the box / line plans the
 * exporter draws. Pure and browser-safe: no Node APIs, no officegen. Lengths are EMU; x is absolute on the
 * slide, y is relative to the top of the block the diagram is placed in.
 */
import { BODY_W, type Box, COLOR, DIAGRAM_MAX_H, MARGIN, type Palette, PT } from "./layout.js";

/** Truncates a string (non-strings become ""). */
export const stringOf = (value: unknown, max: number): string => {
  if (typeof value !== "string") return "";
  return value.length > max ? value.slice(0, max) : value;
};

export const MERMAID_ROWS = 40;
export const csvCells = (line: string): string[] => {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') { current += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else current += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { cells.push(current); current = ""; }
    else current += char;
  }
  cells.push(current);
  return cells.map((cell) => cell.trim());
};
export const nodeText = (label: string) => label.replace(/<br\s*\/?>/gi, " · ").replace(/\s+/g, " ").trim();

/**
 * Data behind a mermaid diagram as a table, for exports that cannot render mermaid (PPTX / Word / Excel).
 * Supports `sankey-beta` (来源 / 去向 / 数值), `timeline` (时间 / 事件) and `flowchart` / `graph`
 * edges (上游 / 下游, node labels resolved). Anything else returns null and the caller keeps a text note.
 */
export function mermaidTable(source: string): { headers: string[]; rows: (string | number)[][] } | null {
  const lines = String(source ?? "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("%%"));
  const head = lines[0]?.toLowerCase() ?? "";
  if (head.startsWith("sankey")) {
    // Unparseable rows keep their text (value cell as written) instead of disappearing.
    const rows = sankeyRows(lines).map(({ cells, link }) => (link ? [link.from, link.to, link.value] : [cells[0] ?? "", cells[1] ?? "", cells.slice(2).join(",")]));
    return rows.length ? { headers: ["来源", "去向", "数值"], rows: rows.slice(0, MERMAID_ROWS) } : null;
  }
  if (head.startsWith("timeline")) {
    const rows: string[][] = [];
    for (const line of lines.slice(1)) {
      if (/^(title|section)\b/i.test(line)) continue;
      const [time, ...events] = line.split(/\s+:\s+|\s*:\s*/);
      if (!time || !events.length) continue;
      rows.push([time === "·" ? "" : time, events.filter(Boolean).join("；")]);
    }
    return rows.length ? { headers: ["时间", "事件"], rows: rows.slice(0, MERMAID_ROWS) } : null;
  }
  if (/^(flowchart|graph)\b/.test(head)) {
    const { labels, edges } = flowchartGraph(lines);
    const name = (id: string) => (labels.has(id) ? nodeText(labels.get(id)!) : id);
    const rows = edges.map(([from, to]) => [name(from), name(to)]);
    return rows.length ? { headers: ["上游", "下游"], rows: rows.slice(0, MERMAID_ROWS) } : null;
  }
  return null;
}

/** Raw node labels (by id, `<br/>` kept) and edges (id pairs, in source order) of a mermaid flowchart. */
export const flowchartGraph = (lines: readonly string[]): { labels: Map<string, string>; edges: [string, string][] } => {
  const labels = new Map<string, string>();
  const node = /([A-Za-z_][\w-]*)\s*(?:\[\"?(.*?)\"?\]|\(\"?(.*?)\"?\)|\{\"?(.*?)\"?\})/g;
  for (const line of lines.slice(1)) for (const match of line.matchAll(node)) {
    const label = match[2] ?? match[3] ?? match[4];
    if (label) labels.set(match[1]!, label);
  }
  const edges: [string, string][] = [];
  for (const line of lines.slice(1)) {
    const ids = line.replace(/\[.*?\]|\(.*?\)|\{.*?\}/g, "").split(/\s*(?:-->|---|-\.->|==>)(?:\|[^|]*\|)?\s*/).map((id) => id.trim()).filter(Boolean);
    for (let index = 1; index < ids.length; index += 1) edges.push([ids[index - 1]!, ids[index]!]);
  }
  return { labels, edges };
};

export const FLOW_NODES = 6;
export const TIMELINE_MILESTONES = 8;

/**
 * A left-to-right flowchart that is a single unbranched chain (A --> B --> C), as display labels
 * (`<br/>` → newline). Returns null for other directions, branches / merges / cycles, isolated nodes,
 * fewer than 2 or more than FLOW_NODES nodes: those stay a data table.
 */
export const flowChain = (source: string): string[] | null => {
  const lines = String(source ?? "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("%%"));
  if (!/^(flowchart|graph)\s+lr\b/i.test(lines[0] ?? "")) return null;
  const { labels, edges } = flowchartGraph(lines);
  const next = new Map<string, string>();
  const incoming = new Map<string, number>();
  for (const [from, to] of edges) {
    if (from === to || (next.has(from) && next.get(from) !== to)) return null;
    if (next.get(from) === to) continue;
    next.set(from, to);
    incoming.set(to, (incoming.get(to) ?? 0) + 1);
  }
  if ([...incoming.values()].some((count) => count > 1)) return null;
  const ids = new Set([...labels.keys(), ...edges.flat()]);
  if (ids.size < 2 || ids.size > FLOW_NODES) return null;
  const starts = [...ids].filter((id) => !incoming.has(id));
  if (starts.length !== 1) return null;
  const chain: string[] = [];
  for (let id: string | undefined = starts[0]; id !== undefined && chain.length <= ids.size; id = next.get(id)) chain.push(id);
  if (chain.length !== ids.size) return null;
  return chain.map((id) => flowLabel(labels, id));
};

/** Display label of a flowchart node: `<br/>` → newline, each line capped. */
export const flowLabel = (labels: ReadonlyMap<string, string>, id: string): string =>
  (labels.get(id) ?? id).split(/<br\s*\/?>/i).map((part) => stringOf(part.replace(/\s+/g, " ").trim(), 40)).filter(Boolean).join("\n") || id;

export const mermaidLines = (source: string): string[] =>
  String(source ?? "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("%%"));

/**
 * Longest-path layering of an acyclic graph (Kahn). Returns null on a cycle or self-loop.
 * `edges` must reference ids in `ids`.
 */
export const longestPathLayers = (ids: readonly string[], edges: readonly (readonly [string, string])[]): Map<string, number> | null => {
  const succ = new Map(ids.map((id) => [id, [] as string[]]));
  const indegree = new Map(ids.map((id) => [id, 0]));
  for (const [from, to] of edges) {
    if (from === to) return null;
    succ.get(from)!.push(to);
    indegree.set(to, indegree.get(to)! + 1);
  }
  const layer = new Map(ids.map((id) => [id, 0]));
  const queue = ids.filter((id) => indegree.get(id) === 0);
  let visited = 0;
  while (queue.length) {
    const id = queue.shift()!;
    visited += 1;
    for (const to of succ.get(id)!) {
      layer.set(to, Math.max(layer.get(to)!, layer.get(id)! + 1));
      indegree.set(to, indegree.get(to)! - 1);
      if (indegree.get(to) === 0) queue.push(to);
    }
  }
  return visited === ids.length ? layer : null;
};

/** Reorders each layer by the mean position of its neighbours (down, up, down) to cut edge crossings. */
export const orderLayers = (layers: string[][], pairs: readonly (readonly [string, string])[]): void => {
  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  for (const [from, to] of pairs) {
    preds.set(to, [...(preds.get(to) ?? []), from]);
    succs.set(from, [...(succs.get(from) ?? []), to]);
  }
  const sweep = (index: number, neighbours: Map<string, string[]>, ref: readonly string[]) => {
    const position = new Map(ref.map((id, at) => [id, at]));
    const key = (id: string, at: number) => {
      const near = (neighbours.get(id) ?? []).map((other) => position.get(other)).filter((at): at is number => at !== undefined);
      return near.length ? near.reduce((sum, at) => sum + at, 0) / near.length : at;
    };
    layers[index] = layers[index]!.map((id, at) => ({ id, at, key: key(id, at) })).sort((a, b) => a.key - b.key || a.at - b.at).map((entry) => entry.id);
  };
  for (let index = 1; index < layers.length; index += 1) sweep(index, preds, layers[index - 1]!);
  for (let index = layers.length - 2; index >= 0; index -= 1) sweep(index, succs, layers[index + 1]!);
  for (let index = 1; index < layers.length; index += 1) sweep(index, preds, layers[index - 1]!);
};

export const FLOW_GRAPH_NODES = 10;
/** Virtual pass-through points that carry an edge across skipped layers start with this prefix. */
export const DUMMY = "\u0000";

export interface FlowGraph {
  readonly direction: "LR" | "TD";
  /** Node ids per layer, in drawing order; ids starting with DUMMY are edge bends. */
  readonly layers: string[][];
  /** Each edge as the id sequence it passes (source, bends…, target). */
  readonly paths: string[][];
  readonly labels: ReadonlyMap<string, string>;
}

/**
 * A left-to-right or top-down flowchart with branches / merges: acyclic, 2..FLOW_GRAPH_NODES nodes and at
 * least one edge. Edges that skip layers get bend points so they never cross a box. Null otherwise.
 */
export const flowGraph = (source: string): FlowGraph | null => {
  const lines = mermaidLines(source);
  const direction = lines[0]?.match(/^(?:flowchart|graph)\s+(LR|TD|TB)\b/i)?.[1]?.toUpperCase();
  if (!direction) return null;
  const { labels, edges: raw } = flowchartGraph(lines);
  const seen = new Set<string>();
  const edges = raw.filter(([from, to]) => {
    const key = `${from}\u0001${to}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const ids = [...new Set([...labels.keys(), ...edges.flat()])];
  if (!edges.length || ids.length < 2 || ids.length > FLOW_GRAPH_NODES) return null;
  const layer = longestPathLayers(ids, edges);
  if (!layer) return null;
  const layers: string[][] = Array.from({ length: Math.max(...layer.values()) + 1 }, () => []);
  for (const id of ids) layers[layer.get(id)!]!.push(id);
  let bends = 0;
  const paths = edges.map(([from, to]) => {
    const path = [from];
    for (let index = layer.get(from)! + 1; index < layer.get(to)!; index += 1) {
      const bend = `${DUMMY}${bends++}`;
      layers[index]!.push(bend);
      path.push(bend);
    }
    path.push(to);
    return path;
  });
  orderLayers(layers, paths.flatMap((path) => path.slice(1).map((to, at) => [path[at]!, to] as const)));
  return { direction: direction === "LR" ? "LR" : "TD", layers, paths, labels: new Map(ids.map((id) => [id, flowLabel(labels, id)])) };
};

export const SANKEY_NODES = 12;

export interface SankeyFlow {
  readonly links: readonly SankeyLink[];
  readonly layers: string[][];
  /** Height weight of each node: max(inflow, outflow). */
  readonly weight: ReadonlyMap<string, number>;
  /** Value printed on each node (see sankeyNodeValue); null prints the name only. */
  readonly shown: ReadonlyMap<string, string | null>;
}

/** A sankey value as a plain number string: trimmed, thousands separators (`1,000`) removed. Null if not a number. */
export const sankeyNumber = (raw: string): string | null => {
  let text = raw.trim();
  if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text)) text = text.replace(/,/g, "");
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text) && Number.isFinite(Number(text)) ? text : null;
};

export interface SankeyRow {
  readonly cells: readonly string[];
  /** The link, when the row is `来源,去向,数值` with a numeric value. */
  readonly link: { from: string; to: string; raw: string; number: string; value: number } | null;
}

/** Every data row of a `sankey-beta` source, parsed or not: nothing is dropped silently. */
export const sankeyRows = (lines: readonly string[]): SankeyRow[] =>
  lines.slice(1).map(csvCells).map((cells) => {
    const number = cells.length === 3 && cells[0] && cells[1] ? sankeyNumber(cells[2]!) : null;
    return { cells, link: number === null ? null : { from: cells[0]!, to: cells[1]!, raw: cells[2]!, number, value: Number(number) } };
  });

/** Exact fixed-point form of a plain number string (exponent applied), for sums without float rounding. */
const exactDecimal = (text: string): { digits: bigint; scale: number } => {
  const match = text.replace(/^\+/, "").match(/^(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/)!;
  const fraction = match[2] ?? "";
  let digits = BigInt(`${match[1] ?? ""}${fraction}` || "0");
  let scale = fraction.length - Number(match[3] ?? 0);
  if (scale < 0) {
    digits *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { digits, scale };
};
const exactSum = (texts: readonly string[]): { digits: bigint; scale: number } => {
  const parts = texts.map(exactDecimal);
  const scale = Math.max(0, ...parts.map((part) => part.scale));
  return { digits: parts.reduce((sum, part) => sum + part.digits * 10n ** BigInt(scale - part.scale), 0n), scale };
};
const exactCompare = (a: { digits: bigint; scale: number }, b: { digits: bigint; scale: number }): number => {
  const scale = Math.max(a.scale, b.scale);
  const left = a.digits * 10n ** BigInt(scale - a.scale);
  const right = b.digits * 10n ** BigInt(scale - b.scale);
  return left === right ? 0 : left > right ? 1 : -1;
};

/**
 * Value printed on a sankey node: only a figure written in the source. A side with one link gives that
 * link's value as written. When the node has both sides and their exact sums differ, the larger side's
 * single value is used. A node whose only figure would be a sum of several links shows its name only; the
 * data table after the diagram keeps every value.
 */
const sankeyNodeValue = (incoming: readonly SankeyLink[], outgoing: readonly SankeyLink[]): string | null => {
  const sides = [incoming, outgoing].filter((side) => side.length).map((side) => ({ side, total: exactSum(side.map((link) => link.number)) }));
  const single = (entry: (typeof sides)[number]) => (entry.side.length === 1 ? entry.side[0]!.raw : null);
  if (sides.length === 1) return single(sides[0]!);
  const [into, out] = sides as [(typeof sides)[number], (typeof sides)[number]];
  const order = exactCompare(into.total, out.total);
  if (order === 0) return single(into) ?? single(out);
  return single(order > 0 ? into : out);
};

export type SankeyLink = NonNullable<SankeyRow["link"]>;

/**
 * A `sankey-beta` diagram as layered nodes: null when a row is not `来源,去向,数值`, a value is not a positive
 * number, a link loops, or there are more than SANKEY_NODES nodes (those stay a data table).
 */
export const sankeyFlow = (source: string): SankeyFlow | null => {
  const lines = mermaidLines(source);
  if (!lines[0]?.toLowerCase().startsWith("sankey")) return null;
  const rows = sankeyRows(lines);
  if (!rows.length || rows.some((row) => !row.link)) return null;
  const links = rows.map((row) => row.link!);
  if (links.some((link) => !(link.value > 0))) return null;
  const ids = [...new Set(links.flatMap((link) => [link.from, link.to]))];
  if (ids.length > SANKEY_NODES) return null;
  const layer = longestPathLayers(ids, links.map((link) => [link.from, link.to] as const));
  if (!layer) return null;
  const layers: string[][] = Array.from({ length: Math.max(...layer.values()) + 1 }, () => []);
  for (const id of ids) layers[layer.get(id)!]!.push(id);
  orderLayers(layers, links.map((link) => [link.from, link.to] as const));
  const weight = new Map<string, number>();
  const shown = new Map<string, string | null>();
  for (const id of ids) {
    const incoming = links.filter((link) => link.to === id);
    const outgoing = links.filter((link) => link.from === id);
    const sum = (list: typeof links) => list.reduce((total, link) => total + link.value, 0);
    weight.set(id, Math.max(sum(incoming), sum(outgoing)));
    shown.set(id, sankeyNodeValue(incoming, outgoing));
  }
  return { links, layers, weight, shown };
};

export const lineCount = (value: string, perLine: number): number =>
  value.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / perLine)), 0);

/** A native diagram: x is absolute (EMU), y is relative to the top of the reserved block. */
export interface DiagramPlan {
  readonly height: number;
  readonly boxes: { x: number; y: number; w: number; h: number; text: string; style: Record<string, unknown> }[];
  readonly lines: { x1: number; y1: number; x2: number; y2: number; arrow?: boolean; size: number; color: string }[];
}

export interface FunnelStage {
  readonly label: string;
  readonly value: number;
}

/**
 * P3-4 漏斗：解析 `funnel` 块（首行 `funnel`，其后每行 `阶段: 数值`），至少 2 个正数阶段。
 * 用于流程转化率、产业链环节产值递减这类「上一层 → 下一层收窄」的数据。
 */
export const funnelFlow = (source: string): FunnelStage[] | null => {
  const lines = mermaidLines(source);
  if (!lines[0]?.toLowerCase().startsWith("funnel")) return null;
  const stages: FunnelStage[] = [];
  for (const line of lines.slice(1)) {
    const match = /^(.+?)\s*[:：]\s*(-?[\d,]+(?:\.\d+)?)\s*$/.exec(line.trim());
    if (!match) continue;
    const value = Number(match[2]!.replace(/,/g, ""));
    if (!Number.isFinite(value) || value <= 0) continue;
    stages.push({ label: nodeText(match[1]!.trim()), value });
  }
  return stages.length >= 2 ? stages.slice(0, 8) : null;
};

/**
 * 漏斗布局：中心对齐、宽度随数值递减的堆叠圆角条，自上而下读。复用 DiagramPlan，
 * 所以 pptx 与预览用同一套 boxes 绘制（无需新形状类型）。
 */
export const layoutFunnel = (stages: readonly FunnelStage[], palette: Palette): DiagramPlan | null => {
  if (stages.length < 2) return null;
  const max = Math.max(...stages.map((stage) => stage.value));
  if (!(max > 0)) return null;
  const gap = 82_296;
  const rows = stages.length;
  const rowH = Math.min(640_080, Math.floor((DIAGRAM_MAX_H - (rows - 1) * gap) / rows));
  if (rowH < 365_760) return null;
  const height = rows * rowH + (rows - 1) * gap;
  const usable = BODY_W;
  const minW = 1_371_600;
  const boxes = stages.map((stage, index) => {
    const ratio = stage.value / max;
    const w = Math.max(minW, Math.round(usable * ratio));
    const x = MARGIN + Math.round((usable - w) / 2);
    const y = index * (rowH + gap);
    return {
      x, y, w, h: rowH,
      text: `${stage.label}  ${stage.value.toLocaleString("en-US")}`,
      style: { shape: "roundRect", font_size: 14, fill: index % 2 === 0 ? palette.soft : palette.rowAlt, line: palette.accent, line_size: 1, align: "center", bodyProp: { anchor: "ctr", autoFit: false } },
    };
  });
  return { height, boxes, lines: [] };
};

/** Whether the segment passes through the interior of the box (Liang–Barsky clipping). */
export const segmentHitsBox = (x1: number, y1: number, x2: number, y2: number, box: { x: number; y: number; w: number; h: number }): boolean => {
  const [left, top, right, bottom] = [box.x + 1, box.y + 1, box.x + box.w - 1, box.y + box.h - 1];
  const dx = x2 - x1;
  const dy = y2 - y1;
  let low = 0;
  let high = 1;
  for (const [p, q] of [[-dx, x1 - left], [dx, right - x1], [-dy, y1 - top], [dy, bottom - y1]] as const) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) low = Math.max(low, t);
      else high = Math.min(high, t);
      if (low > high) return false;
    }
  }
  return true;
};

/**
 * Layered layout of a branching flowchart: LR puts layers in columns, TD in rows; boxes are centred in
 * their layer. Edges leave a box mid-side and end with an arrow on the next box; bends cross a skipped
 * layer in their own slot. Null when the boxes would be too narrow or the diagram taller than a slide.
 */
export const layoutFlowGraph = (graph: FlowGraph, palette: Palette): DiagramPlan | null => {
  const { layers, direction } = graph;
  const along = layers.length;
  const across = Math.max(...layers.map((layer) => layer.length));
  const fontSize = along > 4 || across > 3 ? 12 : 14;
  const lineH = Math.round(fontSize * PT * 1.35);
  const crossGap = 182_880;
  let boxW: number;
  let flowGap: number;
  if (direction === "LR") {
    boxW = Math.min(2_286_000, Math.floor((BODY_W - (along - 1) * 365_760) / along));
    flowGap = along > 1 ? Math.min(1_097_280, Math.floor((BODY_W - along * boxW) / (along - 1))) : 0;
  } else {
    boxW = Math.min(2_286_000, Math.floor((BODY_W - (across - 1) * crossGap) / across));
    flowGap = 320_040;
  }
  if (boxW < 731_520) return null;
  const perLine = Math.max(2, Math.floor((boxW - 182_880) / (fontSize * PT)));
  const boxH = Math.max(548_640, Math.max(...[...graph.labels.values()].map((label) => lineCount(label, perLine))) * lineH + 137_160);
  const height = direction === "LR" ? across * boxH + (across - 1) * crossGap : along * boxH + (along - 1) * flowGap;
  if (height > DIAGRAM_MAX_H) return null;
  const slots = new Map<string, { x: number; y: number; w: number; h: number }>();
  const lengthAlong = along * (direction === "LR" ? boxW : boxH) + (along - 1) * flowGap;
  const x0 = direction === "LR" ? MARGIN + Math.floor((BODY_W - lengthAlong) / 2) : 0;
  layers.forEach((layer, index) => {
    const span = layer.length * (direction === "LR" ? boxH : boxW) + (layer.length - 1) * crossGap;
    layer.forEach((id, at) => {
      slots.set(id, direction === "LR"
        ? { x: x0 + index * (boxW + flowGap), y: Math.floor((height - span) / 2) + at * (boxH + crossGap), w: boxW, h: boxH }
        : { x: MARGIN + Math.floor((BODY_W - span) / 2) + at * (boxW + crossGap), y: index * (boxH + flowGap), w: boxW, h: boxH });
    });
  });
  const boxes = [...graph.labels].map(([id, text]) => ({
    ...slots.get(id)!,
    text,
    style: { shape: "roundRect", font_size: fontSize, fill: palette.soft, line: palette.accent, line_size: 1, align: "center", bodyProp: { anchor: "ctr", autoFit: false } },
  }));
  const lines: DiagramPlan["lines"] = [];
  type Slot = { x: number; y: number; w: number; h: number };
  const exit = (slot: Slot): readonly [number, number] => (direction === "LR" ? [slot.x + slot.w, slot.y + slot.h / 2] : [slot.x + slot.w / 2, slot.y + slot.h]);
  const entry = (slot: Slot): readonly [number, number] => (direction === "LR" ? [slot.x, slot.y + slot.h / 2] : [slot.x + slot.w / 2, slot.y]);
  for (const path of graph.paths) {
    path.slice(1).forEach((to, at) => {
      const from = slots.get(path[at]!)!;
      const target = slots.get(to)!;
      const bend = to.startsWith(DUMMY);
      const [x1, y1] = exit(from);
      const [x2, y2] = entry(target);
      lines.push({ x1, y1, x2, y2, arrow: !bend, size: 1, color: palette.accent });
      if (bend) {
        const [x3, y3] = exit(target);
        lines.push({ x1: x2, y1: y2, x2: x3, y2: y3, size: 1, color: palette.accent });
      }
    });
  }
  return { height, boxes, lines };
};

/**
 * Sankey layout: one column per layer, node heights proportional to max(inflow, outflow) on one shared
 * scale (with a minimum that keeps name and value readable), links as lines from the source's band to the
 * target's band, thickness following the flow. Null when nodes would be too narrow, the diagram taller
 * than a slide, or a link would cross another node.
 */
export const layoutSankey = (flow: SankeyFlow, palette: Palette): DiagramPlan | null => {
  const { layers, weight, shown, links } = flow;
  const along = layers.length;
  const nodeW = Math.min(1_645_920, Math.floor((BODY_W - (along - 1) * 640_080) / along));
  if (nodeW < 822_960) return null;
  const gap = along > 1 ? Math.min(2_743_200, Math.floor((BODY_W - along * nodeW) / (along - 1))) : 0;
  const x0 = MARGIN + Math.floor((BODY_W - (along * nodeW + (along - 1) * gap)) / 2);
  const fontSize = 11;
  const lineH = Math.round(fontSize * PT * 1.3);
  const perLine = Math.max(2, Math.floor((nodeW - 91_440) / (fontSize * PT)));
  const label = (id: string) => [stringOf(id, 40), shown.get(id)].filter(Boolean).join("\n");
  const minH = new Map([...weight.keys()].map((id) => [id, lineCount(label(id), perLine) * lineH + 54_864]));
  const gapY = 137_160;
  const column = (layer: readonly string[], scale: number) => layer.reduce((sum, id) => sum + Math.max(minH.get(id)!, weight.get(id)! * scale), 0) + (layer.length - 1) * gapY;
  const height = Math.max(2_286_000, ...layers.map((layer) => column(layer, 0)));
  if (height > DIAGRAM_MAX_H) return null;
  let low = 0;
  let high = (height / Math.min(...weight.values())) * 2;
  for (let step = 0; step < 60; step += 1) {
    const mid = (low + high) / 2;
    if (layers.every((layer) => column(layer, mid) <= height)) low = mid;
    else high = mid;
  }
  const rect = new Map<string, { x: number; y: number; w: number; h: number }>();
  layers.forEach((layer, index) => {
    let y = Math.floor((height - column(layer, low)) / 2);
    for (const id of layer) {
      const h = Math.floor(Math.max(minH.get(id)!, weight.get(id)! * low));
      rect.set(id, { x: x0 + index * (nodeW + gap), y, w: nodeW, h });
      y += h + gapY;
    }
  });
  const centre = (id: string) => rect.get(id)!.y + rect.get(id)!.h / 2;
  const bands = new Map<(typeof links)[number], { y1: number; y2: number; thick: number }>();
  const spread = (id: string, list: typeof links, side: "y1" | "y2", other: (link: (typeof links)[number]) => string) => {
    const box = rect.get(id)!;
    const total = list.reduce((sum, link) => sum + link.value, 0);
    let top = box.y;
    for (const link of [...list].sort((a, b) => centre(other(a)) - centre(other(b)))) {
      const band = (box.h * link.value) / total;
      const entry = bands.get(link) ?? { y1: 0, y2: 0, thick: Infinity };
      bands.set(link, { ...entry, [side]: top + band / 2, thick: Math.min(entry.thick, band) });
      top += band;
    }
  };
  for (const id of rect.keys()) {
    spread(id, links.filter((link) => link.from === id), "y1", (link) => link.to);
    spread(id, links.filter((link) => link.to === id), "y2", (link) => link.from);
  }
  const lines = links.map((link) => {
    const band = bands.get(link)!;
    return { x1: rect.get(link.from)!.x + nodeW, y1: band.y1, x2: rect.get(link.to)!.x, y2: band.y2, size: Math.max(1, Math.min(36, Math.round((band.thick * 0.7) / PT))), color: palette.link };
  });
  for (const [index, line] of lines.entries()) {
    const ends = [links[index]!.from, links[index]!.to];
    for (const [id, box] of rect) if (!ends.includes(id) && segmentHitsBox(line.x1, line.y1, line.x2, line.y2, box)) return null;
  }
  const boxes = [...rect].map(([id, box]) => ({
    ...box,
    text: label(id),
    style: { shape: "rect", font_size: fontSize, color: COLOR.headerText, fill: palette.accent, align: "center", bodyProp: { anchor: "ctr", lIns: "45720emu", rIns: "45720emu", tIns: "18288emu", bIns: "18288emu", autoFit: false } },
  }));
  return { height, boxes, lines };
};

/** Room under a chain / timeline for its caption line. */
export const DIAGRAM_CAPTION_ROOM = 274_320;

export interface ChainPlan {
  /** Block height including the caption room. */
  readonly height: number;
  readonly boxes: readonly (Box & { readonly text: string })[];
  /** Right-arrow shapes between consecutive boxes. */
  readonly arrows: readonly Box[];
  /** Top of the caption line, relative to the block. */
  readonly captionY: number;
  /** Box label size; taller (stretched) boxes get larger type. */
  readonly fontPt: number;
}

/** Left-to-right chain (flowChain labels): rounded 14pt boxes joined by right arrows. */
/** `minBoxH` lets a sparse page grow the boxes (pages.ts Cursor.fill). */
export const chainLayout = (labels: readonly string[], minBoxH = 0): ChainPlan => {
  const arrowW = 320_040;
  const pad = 64_008;
  const boxW = Math.floor((BODY_W - (labels.length - 1) * (arrowW + pad * 2)) / labels.length);
  const perLine = Math.max(3, Math.floor((boxW - 182_880) / 177_800));
  const boxH = Math.max(731_520, minBoxH, Math.max(...labels.map((label) => lineCount(label, perLine))) * 256_032 + 182_880);
  const boxes = labels.map((text, index) => ({ x: MARGIN + index * (boxW + arrowW + pad * 2), y: 0, w: boxW, h: boxH, text }));
  const arrows = boxes.slice(0, -1).map((box) => ({ x: box.x + boxW + pad, y: boxH / 2 - 137_160, w: arrowW, h: 274_320 }));
  return { height: boxH + DIAGRAM_CAPTION_ROOM, boxes, arrows, captionY: boxH, fontPt: boxH >= 1_280_160 ? 18 : 14 };
};

export interface TimelinePlan {
  /** Block height including the caption room. */
  readonly height: number;
  readonly axis: { readonly x1: number; readonly x2: number; readonly y: number };
  readonly milestones: readonly {
    readonly time: string;
    readonly event: string;
    /** Date text above the marker (12pt bold, centred); skipped when time is empty. */
    readonly date: Box;
    /** Rounded accent marker on the axis. */
    readonly marker: Box;
    /** Event text below the marker (12pt, centred). */
    readonly label: Box;
  }[];
  readonly captionY: number;
  /** Rows past TIMELINE_MILESTONES; the exporter lists them in a table after the diagram. */
  readonly rest: readonly (readonly (string | number)[])[];
}

/** Horizontal timeline for mermaidTable rows (时间, 事件): one axis, a marker per milestone. */
export const timelineLayout = (rows: readonly (readonly (string | number)[])[]): TimelinePlan => {
  const shown = rows.slice(0, TIMELINE_MILESTONES).map(([time, event]) => [stringOf(String(time ?? ""), 20), stringOf(String(event ?? ""), 48) || "—"] as const);
  const slot = Math.floor(BODY_W / Math.max(1, shown.length));
  const dateH = 320_040;
  const markerH = 228_600;
  const perLine = Math.max(4, Math.floor((slot - 91_440 - 182_880) / 152_400));
  const eventH = Math.max(0, ...shown.map(([, event]) => lineCount(event, perLine))) * 228_600 + 91_440;
  const markerW = Math.min(Math.floor(slot * 0.6), 1_097_280);
  const labelY = dateH + markerH + 45_720;
  return {
    height: labelY + eventH + DIAGRAM_CAPTION_ROOM,
    axis: { x1: MARGIN, x2: MARGIN + BODY_W, y: dateH + markerH / 2 },
    milestones: shown.map(([time, event], index) => {
      const x = MARGIN + index * slot;
      return {
        time,
        event,
        date: { x, y: 0, w: slot, h: dateH },
        marker: { x: x + (slot - markerW) / 2, y: dateH, w: markerW, h: markerH },
        label: { x: x + 45_720, y: labelY, w: slot - 91_440, h: eventH },
      };
    }),
    captionY: labelY + eventH,
    rest: rows.slice(TIMELINE_MILESTONES),
  };
};
