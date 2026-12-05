/**
 * XLSX 单元格编辑（20261206 OF-1 / OF-2）。
 *
 * 只重写目标工作表的 XML，其余 OOXML 部件逐字节保留。首版支持字符串、数值、
 * 布尔与清空；公式单元格、合并区域非左上角单元格一律拒绝，避免静默破坏原件。
 * 写入时不使用共享字符串，改用 OOXML 合法的 inlineStr。
 */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

export type XlsxCellValue = string | number | boolean | null;

export interface XlsxCellEdit {
  sheet: string;
  /** A1 记号，如 `B2`。 */
  ref: string;
  value: XlsxCellValue;
}

export interface XlsxCellChange {
  sheet: string;
  ref: string;
  /** 写入前的值（空单元格为 null）。 */
  before: XlsxCellValue;
  after: XlsxCellValue;
}

export interface XlsxEditResult {
  bytes: Uint8Array;
  changedSheets: string[];
  /** 每个被修改单元格的前后值，供「修改提案 / 差异预览」使用。 */
  changes: XlsxCellChange[];
}

export type XlsxEditErrorCode =
  | "invalid_xlsx"
  | "invalid_ref"
  | "unknown_sheet"
  | "formula_cell"
  | "merged_cell"
  | "too_large";

export class XlsxEditError extends Error {
  constructor(readonly code: XlsxEditErrorCode, message: string) {
    super(message);
    this.name = "XlsxEditError";
  }
}

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_EDITS = 2000;
const REF = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/;

const colIndex = (letters: string) => [...letters].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0);
const unescapeXml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** OOXML 文本不允许的控制字符（保留 tab / LF / CR）。 */
const stripControl = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");

interface SheetPart {
  name: string;
  path: string;
}

function parseSheets(bookXml: string, relsXml: string): SheetPart[] {
  const rels = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = m[0];
    const id = /\bId="([^"]+)"/.exec(tag)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(tag)?.[1];
    if (id && target) rels.set(id, target);
  }
  const out: SheetPart[] = [];
  for (const m of bookXml.matchAll(/<sheet\b[^>]*>/g)) {
    const tag = m[0];
    const name = /\bname="([^"]*)"/.exec(tag)?.[1];
    const rid = /\br:id="([^"]+)"/.exec(tag)?.[1];
    if (!name || !rid) continue;
    const target = rels.get(rid);
    if (!target) continue;
    const path = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
    out.push({ name: unescapeXml(name), path });
  }
  return out;
}

/** 定位单元格：返回开标签、内部内容与整体区间。 */
function findCell(xml: string, ref: string): { start: number; end: number; open: string; inner: string } | null {
  const needle = `r="${ref}"`;
  let from = 0;
  while (true) {
    const start = xml.indexOf("<c ", from);
    if (start < 0) return null;
    const openEnd = xml.indexOf(">", start);
    if (openEnd < 0) return null;
    const open = xml.slice(start, openEnd + 1);
    if (open.includes(needle)) {
      if (open.endsWith("/>")) return { start, end: openEnd + 1, open, inner: "" };
      const close = xml.indexOf("</c>", openEnd + 1);
      if (close < 0) return null;
      return { start, end: close + 4, open, inner: xml.slice(openEnd + 1, close) };
    }
    from = openEnd + 1;
  }
}

function attrsWithout(open: string, drop: RegExp): string {
  return open
    .replace(/^<c\b/, "")
    .replace(/\/?>$/, "")
    .replace(drop, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 共享字符串表：`<si><t>文本</t></si>`（富文本取各段文本拼接）。 */
function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  for (const item of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    const parts = item[1].match(/<t[^>]*>([\s\S]*?)<\/t>/g) ?? [];
    out.push(unescapeXml(parts.map((text) => text.replace(/<[^>]+>/g, "")).join("")));
  }
  return out;
}

/** 单元格当前值（用于修改提案的 before）：公式取其缓存结果。 */
function cellValue(open: string, inner: string, shared: string[]): XlsxCellValue {
  const inline = /<is>([\s\S]*?)<\/is>/.exec(inner);
  if (inline) {
    const parts = inline[1].match(/<t[^>]*>([\s\S]*?)<\/t>/g) ?? [];
    return unescapeXml(parts.map((text) => text.replace(/<[^>]+>/g, "")).join(""));
  }
  const cached = /<v>([\s\S]*?)<\/v>/.exec(inner);
  if (!cached) return null;
  const raw = unescapeXml(cached[1]);
  if (/\bt="s"/.test(open)) {
    const index = Number(raw);
    return Number.isInteger(index) && index >= 0 && index < shared.length ? shared[index] : raw;
  }
  if (/\bt="b"/.test(open)) return raw === "1";
  const number = Number(raw);
  return raw !== "" && Number.isFinite(number) ? number : raw;
}

function buildCell(ref: string, baseAttrs: string, value: XlsxCellValue): string {
  const attrs = baseAttrs ? ` ${baseAttrs}` : "";
  if (value === null) return `<c r="${ref}"${attrs}/>`;
  if (typeof value === "boolean") return `<c r="${ref}"${attrs} t="b"><v>${value ? 1 : 0}</v></c>`;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new XlsxEditError("invalid_ref", `数值不合法：${ref}`);
    return `<c r="${ref}"${attrs} t="n"><v>${value}</v></c>`;
  }
  const text = stripControl(value);
  const space = /^\s|\s$/.test(text) ? ' xml:space="preserve"' : "";
  return `<c r="${ref}"${attrs} t="inlineStr"><is><t${space}>${escapeXml(text)}</t></is></c>`;
}

function insertCellIntoRow(xml: string, ref: string, cellXml: string): string {
  const row = REF.exec(ref)![2];
  const rowRe = new RegExp(`<row\\b[^>]*\\br="${row}"[^>]*>`);
  const rowMatch = rowRe.exec(xml);
  if (!rowMatch) {
    // 新建行：按行号顺序插入到 <sheetData> 内。
    const newRow = `<row r="${row}">${cellXml}</row>`;
    const sheetData = /<sheetData\s*\/>|<sheetData>([\s\S]*?)<\/sheetData>/.exec(xml);
    if (!sheetData) throw new XlsxEditError("invalid_xlsx", "工作表缺少 sheetData");
    if (sheetData[0].startsWith("<sheetData/>") || sheetData[0].startsWith("<sheetData />")) {
      return xml.replace(sheetData[0], `<sheetData>${newRow}</sheetData>`);
    }
    const body = sheetData[1] ?? "";
    const want = Number(row);
    let insertAt = body.length;
    for (const m of body.matchAll(/<row\b[^>]*\br="(\d+)"[^>]*>/g)) {
      if (Number(m[1]) > want) { insertAt = m.index!; break; }
    }
    return xml.replace(sheetData[0], `<sheetData>${body.slice(0, insertAt)}${newRow}${body.slice(insertAt)}</sheetData>`);
  }
  const rowStart = rowMatch.index + rowMatch[0].length;
  const rowEnd = xml.indexOf("</row>", rowStart);
  if (rowEnd < 0) throw new XlsxEditError("invalid_xlsx", "行结构不完整");
  const body = xml.slice(rowStart, rowEnd);
  const want = colIndex(REF.exec(ref)![1]);
  let insertAt = body.length;
  for (const m of body.matchAll(/<c\b[^>]*\br="([A-Z]{1,3})\d+"[^>]*>/g)) {
    if (colIndex(m[1]) > want) { insertAt = m.index!; break; }
  }
  return xml.slice(0, rowStart) + body.slice(0, insertAt) + cellXml + body.slice(insertAt) + xml.slice(rowEnd);
}

function mergedRanges(xml: string): Array<{ c1: number; r1: number; c2: number; r2: number }> {
  const out: Array<{ c1: number; r1: number; c2: number; r2: number }> = [];
  for (const m of xml.matchAll(/<mergeCell\b[^>]*\bref="([A-Z]{1,3}[1-9][0-9]{0,6}):([A-Z]{1,3}[1-9][0-9]{0,6})"/g)) {
    const a = REF.exec(m[1])!;
    const b = REF.exec(m[2])!;
    out.push({ c1: colIndex(a[1]), r1: Number(a[2]), c2: colIndex(b[1]), r2: Number(b[2]) });
  }
  return out;
}

function patchSheetXml(xml: string, ref: string, value: XlsxCellValue): string {
  const cell = findCell(xml, ref);
  if (cell) {
    if (/<f[\s>]/.test(cell.inner)) throw new XlsxEditError("formula_cell", `公式单元格只读：${ref}`);
    const base = attrsWithout(cell.open, /\s+(?:r|t)="[^"]*"/g);
    return xml.slice(0, cell.start) + buildCell(ref, base, value) + xml.slice(cell.end);
  }
  if (value === null) return xml; // 清空空单元格：无需改动
  return insertCellIntoRow(xml, ref, buildCell(ref, "", value));
}

export function applyXlsxCellEdits(bytes: Uint8Array, edits: XlsxCellEdit[]): XlsxEditResult {
  if (bytes.length > MAX_BYTES) throw new XlsxEditError("too_large", "文件超过 64 MB，暂不支持编辑");
  if (!edits.length) throw new XlsxEditError("invalid_ref", "没有要写入的单元格");
  if (edits.length > MAX_EDITS) throw new XlsxEditError("invalid_ref", `一次最多修改 ${MAX_EDITS} 个单元格`);

  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new XlsxEditError("invalid_xlsx", "不是有效的 XLSX 文件");
  }
  const book = files["xl/workbook.xml"];
  const rels = files["xl/_rels/workbook.xml.rels"];
  if (!book || !rels) throw new XlsxEditError("invalid_xlsx", "缺少工作簿结构");
  const sheets = parseSheets(strFromU8(book), strFromU8(rels));
  const byName = new Map(sheets.map((s) => [s.name, s]));
  const shared = files["xl/sharedStrings.xml"] ? parseSharedStrings(strFromU8(files["xl/sharedStrings.xml"])) : [];

  const changed = new Map<string, string>();
  const changedSheets: string[] = [];
  const changes: XlsxCellChange[] = [];
  for (const edit of edits) {
    if (!REF.test(edit.ref)) throw new XlsxEditError("invalid_ref", `单元格地址不合法：${edit.ref}`);
    const sheet = byName.get(edit.sheet);
    if (!sheet) throw new XlsxEditError("unknown_sheet", `找不到工作表：${edit.sheet}`);
    const part = files[sheet.path];
    if (!part) throw new XlsxEditError("unknown_sheet", `工作表文件缺失：${edit.sheet}`);

    const current = changed.get(sheet.path) ?? strFromU8(part);
    const a = REF.exec(edit.ref)!;
    const col = colIndex(a[1]);
    const row = Number(a[2]);
    if (mergedRanges(current).some((m) => col >= m.c1 && col <= m.c2 && row >= m.r1 && row <= m.r2 && !(col === m.c1 && row === m.r1))) {
      throw new XlsxEditError("merged_cell", `合并区域只能写入左上角单元格：${edit.ref}`);
    }
    const existing = findCell(current, edit.ref);
    const before = existing ? cellValue(existing.open, existing.inner, shared) : null;
    changed.set(sheet.path, patchSheetXml(current, edit.ref, edit.value));
    changes.push({ sheet: edit.sheet, ref: edit.ref, before, after: edit.value });
    if (!changedSheets.includes(edit.sheet)) changedSheets.push(edit.sheet);
  }

  for (const [path, xml] of changed) files[path] = strToU8(xml);

  // 公式结果依赖缓存值；确保打开时重算。
  let bookXml = strFromU8(book);
  if (!/fullCalcOnLoad="1"/.test(bookXml)) {
    bookXml = /<calcPr\b/.test(bookXml)
      ? bookXml.replace(/<calcPr\b([^>]*?)\/>/, '<calcPr$1 fullCalcOnLoad="1"/>')
      : bookXml.replace("</workbook>", '<calcPr fullCalcOnLoad="1"/></workbook>');
    files["xl/workbook.xml"] = strToU8(bookXml);
  }

  return { bytes: zipSync(files, { level: 6 }), changedSheets, changes };
}
