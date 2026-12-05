/**
 * 表格版本差异（20261206 OF-5）。
 *
 * 检查点只保存整包字节，文本 diff 对 xlsx 没有意义；这里把两版工作簿解析成
 * 可编辑网格，按「工作表 + A1 地址」给出单元格级前后值，供变更视图和版本历史
 * 展示「差异预览」，再由既有检查点还原。
 */
import { readWorkbookGrids, type SheetGrid } from "./sheet-grid";

export interface SheetCellChange {
  sheet: string;
  /** A1 地址。 */
  ref: string;
  before: string;
  after: string;
  kind: "added" | "removed" | "modified";
}

export interface SheetDiffResult {
  changes: SheetCellChange[];
  /** 截断前的总改动数。 */
  total: number;
  truncated: boolean;
  /** 有改动的工作表，按出现顺序。 */
  sheets: string[];
}

/** 比较两版网格；`limit` 只限制返回条数，`total` 仍是完整计数。 */
export function diffSheetGrids(before: SheetGrid[], after: SheetGrid[], limit = 200): SheetDiffResult {
  const beforeByName = new Map(before.map((grid) => [grid.name, grid]));
  const afterByName = new Map(after.map((grid) => [grid.name, grid]));
  const names = [...after.map((grid) => grid.name), ...before.map((grid) => grid.name).filter((name) => !afterByName.has(name))];
  const changes: SheetCellChange[] = [];
  const sheets: string[] = [];
  let total = 0;
  for (const name of names) {
    const left = beforeByName.get(name);
    const right = afterByName.get(name);
    const refs = new Set([...(left?.cells.keys() ?? []), ...(right?.cells.keys() ?? [])]);
    let touched = false;
    for (const ref of refs) {
      const beforeCell = left?.cells.get(ref);
      const afterCell = right?.cells.get(ref);
      const beforeText = beforeCell?.display ?? "";
      const afterText = afterCell?.display ?? "";
      if (beforeText === afterText) continue;
      touched = true;
      total += 1;
      const kind: SheetCellChange["kind"] = !beforeCell ? "added" : !afterCell ? "removed" : "modified";
      if (changes.length < limit) changes.push({ sheet: name, ref, before: beforeText, after: afterText, kind });
    }
    if (touched) sheets.push(name);
  }
  return { changes, total, truncated: total > changes.length, sheets };
}

/** 两版 xlsx（base64；null = 文件不存在）的单元格差异。解析失败按空工作簿处理。 */
export function diffWorkbookBase64(before: string | null, after: string | null, limit = 200): SheetDiffResult {
  const parse = (value: string | null): SheetGrid[] => {
    if (!value) return [];
    try {
      return readWorkbookGrids(value);
    } catch {
      return [];
    }
  };
  return diffSheetGrids(parse(before), parse(after), limit);
}
