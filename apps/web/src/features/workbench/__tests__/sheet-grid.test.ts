import { describe, expect, it } from "vitest";
import { colIndex, colLabel, parseCellInput, parseSheetGrid } from "../sheet-grid";

describe("colLabel / colIndex", () => {
  it("A1 记号的列号往返一致", () => {
    expect(colLabel(1)).toBe("A");
    expect(colLabel(26)).toBe("Z");
    expect(colLabel(27)).toBe("AA");
    expect(colLabel(52)).toBe("AZ");
    expect(colIndex("A")).toBe(1);
    expect(colIndex("Z")).toBe(26);
    expect(colIndex("AA")).toBe(27);
    for (let n = 1; n <= 100; n++) expect(colIndex(colLabel(n))).toBe(n);
  });
});

describe("parseSheetGrid", () => {
  const xml = `<worksheet><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>标题</t></is></c></row>
    <row r="2"><c r="A2"><v>42</v></c><c r="B2" t="b"><v>1</v></c><c r="C2"><f>A2*2</f><v>84</v></c><c r="D2"/></row>
  </sheetData></worksheet>`;

  it("按真实地址解析单元格、尺寸与显示值", () => {
    const grid = parseSheetGrid("Sheet", xml, ["开启"]);
    expect(grid.rowCount).toBe(2);
    expect(grid.colCount).toBe(4);
    expect(grid.cells.get("A1")?.display).toBe("开启");
    expect(grid.cells.get("C1")?.display).toBe("标题");
    expect(grid.cells.get("A2")?.display).toBe("42");
    expect(grid.cells.get("B2")?.display).toBe("TRUE");
    expect(grid.cells.get("C2")).toEqual({ display: "84", formula: true });
    expect(grid.cells.get("D2")?.display).toBe("");
  });

  it("自闭合单元格不会跨到下一个 </c>", () => {
    const grid = parseSheetGrid("S", `<worksheet><sheetData><row r="1"><c r="A1"/><c r="B1"><v>2</v></c></row></sheetData></worksheet>`);
    expect(grid.cells.get("A1")?.display).toBe("");
    expect(grid.cells.get("B1")?.display).toBe("2");
  });

  it("空表返回 0 维度", () => {
    const grid = parseSheetGrid("S", `<worksheet><sheetData/></worksheet>`);
    expect(grid).toMatchObject({ rowCount: 0, colCount: 0 });
    expect(grid.cells.size).toBe(0);
  });
});

describe("parseCellInput", () => {
  it("空 → null；布尔、数字与字符串按最自然的类型", () => {
    expect(parseCellInput("")).toBeNull();
    expect(parseCellInput("   ")).toBeNull();
    expect(parseCellInput("true")).toBe(true);
    expect(parseCellInput("FALSE")).toBe(false);
    expect(parseCellInput("42")).toBe(42);
    expect(parseCellInput("-3.5")).toBe(-3.5);
    expect(parseCellInput("1e3")).toBe(1000);
    expect(parseCellInput("hello")).toBe("hello");
    expect(parseCellInput("00123")).toBe(123);
    expect(parseCellInput("12abc")).toBe("12abc");
  });
});
