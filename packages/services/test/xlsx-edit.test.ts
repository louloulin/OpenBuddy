import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { applyXlsxCellEdits, XlsxEditError } from "../src/office/xlsx-edit.js";

const fixture = () => new Uint8Array(readFileSync(join(__dirname, "fixtures/xlsx-sample.xlsx")));
const entries = (bytes: Uint8Array) => unzipSync(bytes);
const sheetXml = (bytes: Uint8Array, name: string) => strFromU8(entries(bytes)[name]);

describe("applyXlsxCellEdits", () => {
  it("writes string, number, boolean and clears a cell while keeping other parts byte-identical", () => {
    const before = fixture();
    const out = applyXlsxCellEdits(before, [
      { sheet: "Sales", ref: "B2", value: 99 },
      { sheet: "Sales", ref: "A3", value: "world" },
      { sheet: "Sales", ref: "A4", value: false },
      { sheet: "Notes", ref: "A1", value: null },
    ]);
    expect(out.changedSheets).toEqual(["Sales", "Notes"]);
    // 修改提案的 before/after：共享字符串、数值、布尔与清空都能给出原值。
    expect(out.changes).toEqual([
      { sheet: "Sales", ref: "B2", before: 20, after: 99 },
      { sheet: "Sales", ref: "A3", before: "hello", after: "world" },
      { sheet: "Sales", ref: "A4", before: true, after: false },
      { sheet: "Notes", ref: "A1", before: "note", after: null },
    ]);

    const a = entries(before);
    const b = entries(out.bytes);
    expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort());
    for (const name of Object.keys(a)) {
      if (name === "xl/worksheets/sheet1.xml" || name === "xl/worksheets/sheet2.xml") continue;
      expect(Buffer.from(b[name])).toEqual(Buffer.from(a[name]));
    }

    const sales = sheetXml(out.bytes, "xl/worksheets/sheet1.xml");
    expect(sales).toContain('<c r="B2" t="n"><v>99</v></c>');
    expect(sales).toContain('<c r="A3" t="inlineStr"><is><t>world</t></is></c>');
    expect(sales).toContain('<c r="A4" t="b"><v>0</v></c>');
    expect(sales).toContain("<f>A2+B2</f>"); // 公式未被触碰
    expect(sheetXml(out.bytes, "xl/worksheets/sheet2.xml")).not.toContain("note");
  });

  it("inserts a missing cell into an existing row in column order", () => {
    const out = applyXlsxCellEdits(fixture(), [{ sheet: "Sales", ref: "D2", value: 7 }]);
    const sales = sheetXml(out.bytes, "xl/worksheets/sheet1.xml");
    const row2 = sales.match(/<row[^>]*r="2"[^>]*>[\s\S]*?<\/row>/)![0];
    expect(row2.indexOf('r="C2"')).toBeLessThan(row2.indexOf('r="D2"'));
  });

  it("escapes XML metacharacters and keeps xml:space for padded text", () => {
    const out = applyXlsxCellEdits(fixture(), [{ sheet: "Sales", ref: "A3", value: ' a<b&c> ' }]);
    expect(sheetXml(out.bytes, "xl/worksheets/sheet1.xml")).toContain(
      '<c r="A3" t="inlineStr"><is><t xml:space="preserve"> a&lt;b&amp;c&gt; </t></is></c>',
    );
  });

  it("rejects formula cells, merged non-anchor cells, bad refs and unknown sheets", () => {
    const cases: Array<[Parameters<typeof applyXlsxCellEdits>[1], string]> = [
      [[{ sheet: "Sales", ref: "C2", value: 1 }], "formula_cell"],
      [[{ sheet: "Sales", ref: "B1", value: 1 }], "merged_cell"],
      [[{ sheet: "Sales", ref: "1A", value: 1 }], "invalid_ref"],
      [[{ sheet: "Missing", ref: "A1", value: 1 }], "unknown_sheet"],
    ];
    for (const [edits, code] of cases) {
      try {
        applyXlsxCellEdits(fixture(), edits);
        throw new Error(`expected ${code}`);
      } catch (error) {
        expect(error).toBeInstanceOf(XlsxEditError);
        expect((error as XlsxEditError).code).toBe(code);
      }
    }
  });
});
