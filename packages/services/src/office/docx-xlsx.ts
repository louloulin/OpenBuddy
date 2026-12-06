/// <reference path="./officegen.d.ts" />
/**
 * Word / Excel builders and deck→document converters (20261206 ARCH-2 split).
 * Pure: they return bytes and never touch the disk.
 */
import officegen from "officegen";
import { mermaidTable, stringOf } from "@openbuddy/office-preview/diagram";
import { bad, collect, LIMITS, type DocxBlock, type DocxSpec, type PptxSpec, type XlsxSheetSpec, type XlsxSpec } from "./specs.js";

const columnName = (index: number): string => {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
};

/** Word: title, headings, paragraphs, bullets and simple tables. */
export async function buildDocx(spec: DocxSpec): Promise<Uint8Array> {
  const blocks = Array.isArray(spec.blocks) ? spec.blocks : bad("docx: blocks 必须是数组");
  if (blocks.length > LIMITS.docxBlocks) bad(`docx: 最多 ${LIMITS.docxBlocks} 个内容块`);
  if (!blocks.length) bad("docx: 至少需要一个内容块");
  const doc = officegen("docx", {});
  if (spec.title) {
    const heading = doc.createP({ align: "center" });
    heading.addText(stringOf(spec.title, 200), { bold: true, fontSize: 26 });
  }
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "heading") {
      const p = doc.createP();
      const level = block.level === 1 || block.level === 2 || block.level === 3 ? block.level : 2;
      p.addText(stringOf(block.text, 2000), { bold: true, fontSize: level === 1 ? 20 : level === 2 ? 16 : 14 });
      continue;
    }
    if (block.type === "paragraph") {
      const p = doc.createP();
      p.addText(stringOf(block.text, 20_000));
      continue;
    }
    if (block.type === "bullets") {
      const items = Array.isArray(block.items) ? block.items.slice(0, 200) : [];
      for (const item of items) {
        const p = doc.createP();
        p.addText(`• ${stringOf(item, 2000)}`);
      }
      continue;
    }
    if (block.type === "table") {
      const headers = Array.isArray(block.headers) ? block.headers.slice(0, LIMITS.tableCols) : [];
      const rows = Array.isArray(block.rows) ? block.rows.slice(0, LIMITS.tableRows) : [];
      if (!headers.length && !rows.length) continue;
      const cols = Math.max(headers.length, ...rows.map((row) => (Array.isArray(row) ? row.length : 0)));
      if (cols > LIMITS.tableCols) bad(`docx: 表格最多 ${LIMITS.tableCols} 列`);
      const data: Array<Array<string | number | { val: string; opts?: Record<string, unknown> }>> = [];
      if (headers.length) {
        data.push(headers.map((cell) => ({ val: stringOf(String(cell), 1000), opts: { b: true } })));
      }
      for (const row of rows) {
        const cells = Array.isArray(row) ? row : [];
        data.push(Array.from({ length: cols }, (_, index) => String(cells[index] ?? "").slice(0, 1000)));
      }
      doc.createTable(data, { borders: true, tableColWidth: 4800 });
    }
  }
  return collect(doc);
}

/** Excel: one or more sheets, optional header row, column widths. */
export async function buildXlsx(spec: XlsxSpec): Promise<Uint8Array> {
  const sheets = Array.isArray(spec.sheets) ? spec.sheets : bad("xlsx: sheets 必须是数组");
  if (!sheets.length) bad("xlsx: 至少需要一个工作表");
  if (sheets.length > LIMITS.sheets) bad(`xlsx: 最多 ${LIMITS.sheets} 个工作表`);
  const doc = officegen("xlsx", {});
  const used = new Set<string>();
  for (const [index, sheet] of sheets.entries()) {
    if (!sheet || typeof sheet !== "object") continue;
    const rows = Array.isArray(sheet.rows) ? sheet.rows.slice(0, LIMITS.sheetRows) : [];
    const columns = Array.isArray(sheet.columns) ? sheet.columns.slice(0, LIMITS.sheetCols) : [];
    const width = Math.max(columns.length, ...rows.map((row) => (Array.isArray(row) ? row.length : 0)));
    if (width > LIMITS.sheetCols) bad(`xlsx: 每个工作表最多 ${LIMITS.sheetCols} 列`);
    let name = stringOf(sheet.name, 31).replace(/[\\/*?:[\]]/g, "-").trim() || `Sheet${index + 1}`;
    if (used.has(name)) {
      let n = 2;
      while (used.has(`${name}-${n}`)) n += 1;
      name = `${name}-${n}`;
    }
    used.add(name);
    const target = doc.makeNewSheet();
    target.name = name;
    for (let column = 0; column < width; column += 1) target.setColumnWidth(columnName(column), 18);
    const data: Array<Array<string | number | undefined>> = [];
    if (columns.length) data.push(columns.map((cell) => (typeof cell === "number" ? cell : stringOf(String(cell), 1000))));
    for (const row of rows) {
      const cells = Array.isArray(row) ? row : [];
      data.push(Array.from({ length: width }, (_, column) => {
        const value = cells[column];
        if (typeof value === "number" && Number.isFinite(value)) return value;
        if (value === null || value === undefined) return "";
        return String(value).slice(0, 4000);
      }));
    }
    target.data = data;
  }
  return collect(doc);
}

const CONTINUED = /（续 \d+\/\d+）$/;

/**
 * Same-source xlsx for a deck: every table becomes a sheet (continuation pages `（续 n/m）` are merged back),
 * every chart becomes a data sheet, and a 来源 sheet lists the sources. Only values already in the deck are
 * written; empty tables/charts are skipped.
 */
export function deckSpecToXlsx(spec: PptxSpec): XlsxSpec {
  const sheets: XlsxSheetSpec[] = [];
  const charts: XlsxSheetSpec[] = [];
  const byTitle = new Map<string, XlsxSheetSpec>();
  for (const slide of Array.isArray(spec.slides) ? spec.slides : []) {
    const base = stringOf(slide?.title, 200).replace(CONTINUED, "").trim() || "表";
    for (const block of Array.isArray(slide?.blocks) ? slide.blocks : []) {
      if (block?.kind === "table" && Array.isArray(block.rows) && block.rows.length) {
        const existing = byTitle.get(base);
        if (existing && JSON.stringify(existing.columns) === JSON.stringify(block.headers)) {
          existing.rows.push(...block.rows);
          continue;
        }
        const sheet: XlsxSheetSpec = { name: base, columns: [...(block.headers ?? [])], rows: [...block.rows] };
        byTitle.set(base, sheet);
        sheets.push(sheet);
      } else if (block?.kind === "mermaid") {
        const table = mermaidTable(block.source);
        if (table) charts.push({ name: `图-${stringOf(base, 28)}`, columns: table.headers, rows: table.rows });
      } else if (block?.kind === "chart" && Array.isArray(block.categories) && block.categories.length && Array.isArray(block.series) && block.series.length) {
        const unit = block.unit ? `（${block.unit}）` : "";
        charts.push({
          name: `图-${stringOf(block.title, 28)}`,
          columns: ["类别", ...block.series.map((series) => `${stringOf(series.name, 60)}${unit}`)],
          rows: block.categories.map((category, index) => [category, ...block.series.map((series) => series.values[index])]),
        });
      }
    }
  }
  if (spec.sources?.length) sheets.push({ name: "来源", columns: ["id", "来源", "取数日", "链接"], rows: spec.sources.map((source) => [source.id, source.name, source.asOf, source.url ?? ""]) });
  // 工作表上限内优先保留表格与来源，图表数据表排在最后。
  const all = [...sheets, ...charts];
  if (!all.length) bad("xlsx: 报告规格里没有可导出的表格或图表");
  if (all.length <= LIMITS.sheets) return { sheets: all };
  // 超出上限的部分合并到最后一页：每张表依次写「表名行 + 原表头 + 原数据」，不丢数据。
  const overflow = all.slice(LIMITS.sheets - 1);
  const width = Math.max(1, ...overflow.map((sheet) => Math.max(sheet.columns?.length ?? 0, ...sheet.rows.map((row) => row.length))));
  const pad = (cells: Array<string | number | null | undefined>) => ["", ...cells, ...Array<string>(Math.max(0, width - cells.length)).fill("")];
  const rows: XlsxSheetSpec["rows"] = [];
  for (const sheet of overflow) {
    rows.push([sheet.name ?? "", ...Array<string>(width).fill("")]);
    if (sheet.columns?.length) rows.push(pad(sheet.columns));
    for (const row of sheet.rows) rows.push(pad(row));
  }
  const merged: XlsxSheetSpec = { name: "其他表格与图表数据", columns: ["表名", ...Array.from({ length: width }, (_, index) => `列${index + 1}`)], rows };
  return { sheets: [...all.slice(0, LIMITS.sheets - 1), merged] };
}

const NOTE_PREFIX = { assumption: "【假设】", inference: "【推断】", disclaimer: "【声明】" } as const;

/**
 * Same-source Word report for a deck: section slides become level-1 headings, other slides level-2
 * headings; tables keep their rows (continuation pages merged), charts become data tables, notes keep
 * their 假设/推断/声明 label, and speaker notes follow as paragraphs. Nothing is added that the deck
 * does not already contain.
 */
export function deckSpecToDocx(spec: PptxSpec): DocxSpec {
  const blocks: DocxBlock[] = [];
  const sources = new Map((spec.sources ?? []).map((source) => [source.id, source]));
  const sourceLine = (id: string | undefined) => {
    const source = id ? sources.get(id) : undefined;
    return source ? `来源：${source.name}（${source.asOf}）` : "";
  };
  if (spec.subtitle) blocks.push({ type: "paragraph", text: stringOf(spec.subtitle, 400) });
  if (spec.asOf) blocks.push({ type: "paragraph", text: `数据截止：${stringOf(spec.asOf, 20)}` });
  let lastTable: { title: string; block: Extract<DocxBlock, { type: "table" }> } | null = null;
  for (const slide of Array.isArray(spec.slides) ? spec.slides : []) {
    if (slide?.layout === "cover") continue;
    const title = stringOf(slide?.title, 200);
    const base = title.replace(CONTINUED, "").trim();
    const continued = base !== title;
    if (!continued) {
      blocks.push({ type: "heading", text: base || "（无标题）", level: slide?.layout === "section" ? 1 : 2 });
      lastTable = null;
    }
    if (Array.isArray(slide?.bullets) && slide.bullets.length) blocks.push({ type: "bullets", items: slide.bullets.map((item) => stringOf(item, 600)) });
    for (const block of Array.isArray(slide?.blocks) ? slide.blocks : []) {
      switch (block?.kind) {
        case "bullets": if (block.items?.length) blocks.push({ type: "bullets", items: block.items.map((item) => stringOf(item, 600)) }); break;
        case "paragraph": if (block.text) blocks.push({ type: "paragraph", text: stringOf(block.text, 4000) }); break;
        case "note": if (block.text) blocks.push({ type: "paragraph", text: `${NOTE_PREFIX[block.tone] ?? NOTE_PREFIX.disclaimer}${stringOf(block.text, 4000)}` }); break;
        case "kpi": if (block.items?.length) blocks.push({ type: "bullets", items: block.items.map((item) => `${stringOf(item.label, 60)}：${stringOf(item.value, 40) || "—"}${item.delta ? `（${stringOf(item.delta, 80)}）` : ""}`) }); break;
        case "table": {
          if (!Array.isArray(block.rows) || !block.rows.length) break;
          if (continued && lastTable && lastTable.title === base && JSON.stringify(lastTable.block.headers) === JSON.stringify(block.headers)) {
            lastTable.block.rows.push(...block.rows);
            break;
          }
          const table: Extract<DocxBlock, { type: "table" }> = { type: "table", headers: [...(block.headers ?? [])], rows: [...block.rows] };
          blocks.push(table);
          lastTable = { title: base, block: table };
          const caption = [block.caption, sourceLine(block.sourceId)].filter(Boolean).join(" ｜ ");
          if (caption) blocks.push({ type: "paragraph", text: caption });
          break;
        }
        case "chart": {
          if (!Array.isArray(block.categories) || !block.categories.length || !Array.isArray(block.series) || !block.series.length) break;
          blocks.push({ type: "paragraph", text: `图：${stringOf(block.title, 120)}${block.unit ? `（${block.unit}）` : ""}` });
          blocks.push({ type: "table", headers: ["类别", ...block.series.map((series) => stringOf(series.name, 60))], rows: block.categories.map((category, index) => [category, ...block.series.map((series) => series.values[index] ?? "")]) });
          const source = sourceLine(block.sourceId);
          if (source) blocks.push({ type: "paragraph", text: source });
          break;
        }
        case "mermaid": {
          const table = mermaidTable(block.source);
          blocks.push({ type: "paragraph", text: `图示：${stringOf(block.caption, 200) || "流程图"}（${table ? "Word 中以数据表呈现" : "Word 中不渲染"}，图形见报告预览）` });
          if (table) blocks.push({ type: "table", headers: table.headers, rows: table.rows });
          break;
        }
        case "image": blocks.push({ type: "paragraph", text: `图片：${stringOf(block.alt ?? block.path, 200)}` }); break;
        default: break;
      }
    }
    if (slide?.speakerNotes) blocks.push({ type: "paragraph", text: stringOf(slide.speakerNotes, 8000) });
  }
  if (blocks.length > LIMITS.docxBlocks) bad(`docx: 报告规格展开后超过 ${LIMITS.docxBlocks} 个内容块`);
  return { ...(spec.title ? { title: stringOf(spec.title, 200) } : {}), blocks };
}
