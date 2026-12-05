import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SheetEditor } from "../SheetEditor";
import type { SheetGrid } from "../sheet-grid";

const artifactEditCells = vi.fn();
vi.mock("@openbuddy/client/agent-client", () => ({
  artifactEditCells: (...args: unknown[]) => artifactEditCells(...args),
}));
vi.mock("../ArtifactPreview", () => ({ useFileContent: () => ({ base64: "AAAA" }) }));

const grid: SheetGrid = {
  name: "Sales",
  rowCount: 2,
  colCount: 2,
  cells: new Map([
    ["A1", { display: "名称", formula: false }],
    ["B1", { display: "金额", formula: false }],
    ["A2", { display: "苹果", formula: false }],
    ["B2", { display: "5", formula: false }],
  ]),
};
const grids = [grid];
vi.mock("../sheet-grid", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sheet-grid")>()),
  readWorkbookGrids: () => grids,
}));

describe("SheetEditor (OF-2)", () => {
  beforeEach(() => {
    artifactEditCells.mockReset().mockResolvedValue({ changedSheets: ["Sales"] });
  });

  it("点击单元格修改后只提交改动单元格，并带上路径与会话", async () => {
    const onSaved = vi.fn();
    render(<SheetEditor path="/w/book.xlsx" sessionId="s1" version={0} onClose={() => {}} onSaved={onSaved} onToast={() => {}} />);

    // 表格渲染出真实内容。
    expect(screen.getByRole("button", { name: "苹果" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "5" }));

    const input = screen.getByRole("textbox", { name: "编辑 B2" });
    fireEvent.change(input, { target: { value: "99" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(screen.getByText("未保存 1 处")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /保存/ }));

    await waitFor(() => expect(artifactEditCells).toHaveBeenCalledTimes(1));
    expect(artifactEditCells).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: "s1",
      path: "/w/book.xlsx",
      sheet: "Sales",
      edits: [{ ref: "B2", value: 99 }],
    }));
    const hash = (artifactEditCells.mock.calls[0][0] as { expectedHash?: string }).expectedHash;
    if (hash !== undefined) expect(hash).toMatch(/^[a-f0-9]{64}$/);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it("改回原值不会产生待保存改动", () => {
    render(<SheetEditor path="/w/book.xlsx" sessionId="s1" version={0} onClose={() => {}} onSaved={() => {}} onToast={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "5" }));
    const input = screen.getByRole("textbox", { name: "编辑 B2" });
    fireEvent.change(input, { target: { value: "5" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByText("已保存")).toBeTruthy();
  });
});

describe("SheetEditor 选区 → 让 AI 修改 (OF-5)", () => {
  beforeEach(() => {
    artifactEditCells.mockReset().mockResolvedValue({ changedSheets: ["Sales"] });
  });

  it("拖动/Shift 扩选后把区域、当前值与版本交给 onAskEdit", () => {
    const onAskEdit = vi.fn();
    render(<SheetEditor path="/w/book.xlsx" sessionId="s1" version={3} onClose={() => {}} onSaved={() => {}} onToast={() => {}} onAskEdit={onAskEdit} />);

    // 点 B2 打开编辑框后再按 Esc，选区停在 B2；Shift+点 A1 扩成 A1:B2。
    fireEvent.click(screen.getByRole("button", { name: "5" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "编辑 B2" }), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "名称" }), { shiftKey: true });
    expect(screen.getByText(/已选 Sales!A1:B2 · 4 格/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "让 AI 修改选区" }));
    const input = screen.getByRole("textbox", { name: "修改要求" });
    fireEvent.change(input, { target: { value: "把金额换成含税价" } });
    fireEvent.click(screen.getByRole("button", { name: "让 Buddy 修改" }));

    expect(onAskEdit).toHaveBeenCalledTimes(1);
    const [path, text, mode] = onAskEdit.mock.calls[0] as [string, string, string];
    expect(path).toBe("/w/book.xlsx");
    expect(mode).toBe("edit");
    expect(text).toContain("工作表：Sales");
    expect(text).toContain("区域：A1:B2");
    expect(text).toContain("文件版本：v3");
    expect(text).toContain("B2 = 5");
    expect(text).toContain("ob_xlsx_edit");
    expect(text).toContain("修改要求：把金额换成含税价");
  });
});
