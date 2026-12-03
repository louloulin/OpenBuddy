import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const invoke = vi.fn();
const openDialog = vi.fn();
const agentInit = vi.fn();

vi.mock("@openbuddy/client/ipc", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  open: (...args: unknown[]) => openDialog(...args),
}));
vi.mock("@openbuddy/client/agent-client", () => ({
  agentInit: (...args: unknown[]) => agentInit(...args),
}));

import { ImportConversationsCard } from "../sections/ImportConversationsCard";
import { IMPORT_HISTORY_KEY } from "../sections/import-wizard";
import { useExperiments } from "@/app/state/experiments-store";

const scan = {
  format: "chatgpt" as const,
  conversations: [
    { id: "a", title: "周报", messageCount: 260 },
    { id: "b", title: "周报", messageCount: 8 },
    { id: "c", title: "复盘", messageCount: 5 },
  ],
};

describe("导入外部会话向导 (20261202-buddy C5-10)", () => {
  beforeEach(() => {
    invoke.mockReset();
    openDialog.mockReset();
    agentInit.mockReset();
    agentInit.mockResolvedValue({ cwd: "/work" });
    localStorage.clear();
    useExperiments.setState({ strictImport: false });
  });

  it("walks source → review → done and records history", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "data_import_scan") return scan;
      if (command === "data_import_apply") return { written: ["周报", "复盘"], skipped: [] };
      throw new Error(`unexpected ${command}`);
    });
    const user = userEvent.setup();
    render(<ImportConversationsCard onToast={() => {}} />);

    // Step 1: paste a path and read it.
    await user.type(screen.getByRole("textbox", { name: "会话导出文件路径" }), "/tmp/export.json");
    await user.click(screen.getByRole("button", { name: "读取" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("data_import_scan", { path: "/tmp/export.json" }));

    // Step 2: review shows risks, all conversations selected.
    const current = screen.getByRole("list", { name: "待导入会话" });
    expect(within(current).getAllByText("周报")).toHaveLength(2);
    expect(screen.getByText("1 个超大会话")).toBeTruthy();
    expect(screen.getByText("2 个同名冲突")).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: /全选（已选 3 \/ 3）/ }) as HTMLInputElement).checked).toBe(true);

    // Unselect one, then import the remaining two.
    const [firstRow] = within(current).getAllByRole("listitem");
    await user.click(within(firstRow).getByRole("checkbox"));
    await waitFor(() => expect(screen.getByText(/已选 2 \/ 3/)).toBeTruthy());
    await user.click(screen.getByRole("button", { name: "导入 2 个会话" }));

    await waitFor(() => expect(invoke).toHaveBeenCalledWith("data_import_apply", {
      path: "/tmp/export.json",
      ids: ["b", "c"],
      outputDir: "/work",
    }));
    await waitFor(() => expect(screen.getByText("导入完成")).toBeTruthy());
    expect(screen.getByText(/已导入 2 个会话到工作区/)).toBeTruthy();

    const history = JSON.parse(localStorage.getItem(IMPORT_HISTORY_KEY) ?? "[]");
    expect(history[0]).toMatchObject({ format: "chatgpt", total: 3, written: 2, skipped: 0, sourceName: "export.json" });
  });

  it("keeps the user on review with an alert when applying fails", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "data_import_scan") return { format: "claude", conversations: [{ id: "x", title: "笔记", messageCount: 3 }] };
      if (command === "data_import_apply") throw new Error("disk full");
      throw new Error(`unexpected ${command}`);
    });
    const user = userEvent.setup();
    render(<ImportConversationsCard />);

    await user.type(screen.getByRole("textbox", { name: "会话导出文件路径" }), "/tmp/claude.json");
    await user.click(screen.getByRole("button", { name: "读取" }));
    await user.click(await screen.findByRole("button", { name: "导入 1 个会话" }));

    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("disk full"));
    // Still on the review step with the retry action available.
    expect(screen.getByRole("button", { name: "导入 1 个会话" })).toBeTruthy();
  });

  it("uses the native picker when available", async () => {
    openDialog.mockResolvedValue("/tmp/picked.json");
    invoke.mockResolvedValue({ format: "workbuddy", conversations: [] });
    const user = userEvent.setup();
    render(<ImportConversationsCard />);

    await user.click(screen.getByRole("button", { name: /选择导出文件/ }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("data_import_scan", { path: "/tmp/picked.json" }));
  });

  it("strict mode leaves risky conversations unselected", async () => {
    useExperiments.setState({ strictImport: true });
    invoke.mockResolvedValue(scan);
    const user = userEvent.setup();
    render(<ImportConversationsCard />);

    await user.type(screen.getByRole("textbox", { name: "会话导出文件路径" }), "/tmp/export.json");
    await user.click(screen.getByRole("button", { name: "读取" }));

    // 'a' is large + duplicate, 'b' duplicate, 'c' clean → only 1 selected.
    await waitFor(() => expect(screen.getByText(/已选 1 \/ 3/)).toBeTruthy());
    const rows = within(screen.getByRole("list", { name: "待导入会话" })).getAllByRole("listitem");
    expect((within(rows[0]).getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    expect((within(rows[2]).getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    useExperiments.setState({ strictImport: false });
  });

  afterEach(() => cleanup());
});
