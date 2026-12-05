import { describe, expect, it } from "vitest";
import { diffSheetGrids } from "../sheet-diff";
import type { SheetGrid } from "../sheet-grid";

const grid = (name: string, cells: Array<[string, string]>): SheetGrid => ({
  name,
  rowCount: 10,
  colCount: 10,
  cells: new Map(cells.map(([ref, display]) => [ref, { display, formula: false }])),
});

describe("diffSheetGrids (OF-5)", () => {
  it("按工作表和 A1 地址给出新增 / 修改 / 删除的单元格", () => {
    const before = [grid("Sales", [["A1", "名称"], ["B2", "5"]])];
    const after = [grid("Sales", [["A1", "名称"], ["B2", "99"], ["C2", "新增"]])];
    const result = diffSheetGrids(before, after);
    expect(result.total).toBe(2);
    expect(result.sheets).toEqual(["Sales"]);
    expect(result.changes).toEqual([
      { sheet: "Sales", ref: "B2", before: "5", after: "99", kind: "modified" },
      { sheet: "Sales", ref: "C2", before: "", after: "新增", kind: "added" },
    ]);
  });

  it("删除的工作表与截断标记", () => {
    const before = [grid("旧表", [["A1", "x"]]), grid("Sales", [["A1", "1"], ["A2", "2"], ["A3", "3"]])];
    const after = [grid("Sales", [["A1", "9"], ["A2", "8"], ["A3", "7"]])];
    const result = diffSheetGrids(before, after, 2);
    expect(result.sheets).toEqual(["Sales", "旧表"]);
    expect(result.total).toBe(4);
    expect(result.truncated).toBe(true);
    expect(result.changes).toHaveLength(2);
  });
});
