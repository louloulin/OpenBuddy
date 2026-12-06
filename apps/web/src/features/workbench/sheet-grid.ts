/**
 * 可编辑表格网格（20261206 OF-2）。
 *
 * `doc-preview.ts` 的 `extractSheets` 只用于展示，会把空单元格折叠、丢失真实
 * 地址；编辑需要按 A1 地址精确落位，所以这里单独解析 `<c r="B2">`：
 *  - 保留每个单元格的真实 ref（列/行）
 *  - 共享字符串、inline string、数值、布尔、公式（公式只读）
 *  - 返回网格尺寸，供 UI 渲染。
 */
import { readZipFromBase64 } from "@openbuddy/office-preview/zip-reader";
import { extractSharedStrings, extractWorkbookSheets } from "@openbuddy/office-preview/doc-preview";

export interface GridCell {
  /** 展示用文本（公式显示缓存结果，布尔显示 TRUE/FALSE）。 */
  display: string;
  /** 公式单元格只读，避免用静态值覆盖公式。 */
  formula: boolean;
}

export interface SheetGrid {
  name: string;
  rowCount: number;
  colCount: number;
  /** A1 地址 → 单元格。 */
  cells: Map<string, GridCell>;
}

const decodeXml = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** 1 → A, 27 → AA. */
export function colLabel(n: number): string {
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** A → 1, AA → 27. */
export function colIndex(letters: string): number {
  return [...letters].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0);
}

/** 单元格显示值（公式也取其缓存结果）。 */
function cellDisplay(attrs: string, inner: string, shared: string[]): { display: string; formula: boolean } {
  const formula = /<f[\s>]/.test(inner);
  const is = inner.match(/<is>([\s\S]*?)<\/is>/);
  if (is) {
    const parts = is[1].match(/<t[^>]*>([\s\S]*?)<\/t>/g) ?? [];
    return { display: decodeXml(parts.map((t) => t.replace(/<[^>]+>/g, "")).join("")), formula };
  }
  const v = inner.match(/<v>([\s\S]*?)<\/v>/);
  if (!v) return { display: "", formula };
  const raw = decodeXml(v[1]);
  if (/\bt="s"/.test(attrs)) {
    const idx = parseInt(raw, 10);
    return { display: Number.isFinite(idx) && idx < shared.length ? shared[idx] : raw, formula };
  }
  if (/\bt="b"/.test(attrs)) return { display: raw === "1" ? "TRUE" : "FALSE", formula };
  return { display: raw, formula };
}

/** 解析一张工作表为可编辑网格。 */
export function parseSheetGrid(name: string, xml: string, shared: string[] = []): SheetGrid {
  const cells = new Map<string, GridCell>();
  let rowCount = 0;
  let colCount = 0;
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(xml)) !== null) {
    // 自闭合标签必须放在前面匹配，否则 `<c r="A1"/>` 会跨到下一个 `</c>`。
    const cellRe = /<c\b([^>]*?)\/>|<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(rm[1])) !== null) {
      const open = cm[1] ?? cm[2] ?? "";
      const inner = cm[3] ?? "";
      const ref = /\br="([A-Z]{1,3})([1-9][0-9]{0,6})"/.exec(open);
      if (!ref) continue;
      const col = colIndex(ref[1]);
      const row = Number(ref[2]);
      cells.set(`${ref[1]}${row}`, cellDisplay(open, inner, shared));
      rowCount = Math.max(rowCount, row);
      colCount = Math.max(colCount, col);
    }
  }
  return { name, rowCount, colCount, cells };
}

/** 从 xlsx 的 base64 读取每张表的可编辑网格（按工作簿顺序）。 */
export function readWorkbookGrids(base64: string): SheetGrid[] {
  let files: Record<string, Uint8Array>;
  try {
    files = readZipFromBase64(base64);
  } catch {
    return [];
  }
  const text = (path: string) => (files[path] ? new TextDecoder("utf-8").decode(files[path]) : null);
  const sharedXml = text("xl/sharedStrings.xml");
  const shared = sharedXml ? extractSharedStrings(sharedXml) : [];
  const book = text("xl/workbook.xml");
  const rels = text("xl/_rels/workbook.xml.rels");
  const named = book && rels ? extractWorkbookSheets(book, rels) : [];
  return named
    .filter((s) => files[s.path])
    .map((s) => parseSheetGrid(s.name, text(s.path) ?? "", shared));
}

/** 把用户输入还原成单元格值：空 → null；true/false → 布尔；数字 → 数值；其余 → 字符串。 */
export function parseCellInput(input: string): string | number | boolean | null {
  const text = input;
  if (text.trim() === "") return null;
  const trimmed = text.trim();
  if (/^(true|false)$/i.test(trimmed)) return trimmed.toLowerCase() === "true";
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return Number(trimmed);
  return text;
}
