import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ToolCallCard, ToolCallDetailBody } from "../ToolCallCard";
import { appConfirm } from "../../ui/AppDialog";
import { openLightbox } from "@openbuddy/ui/ImageLightbox";
import { FoldableDiff } from "../tool-detail-extras";
import type { ToolCallView } from "@/features/chat/state/session-store";

vi.mock("../../ui/AppDialog", () => ({ appConfirm: vi.fn(async () => true) }));
vi.mock("@openbuddy/ui/ImageLightbox", () => ({ openLightbox: vi.fn() }));

const base: ToolCallView = {
  toolCallId: "tc1",
  title: "edit",
  kind: "edit",
  status: "completed",
  content: [],
  rawInput: { path: "/work/proj/src/hello.txt" },
  details: { patch: "@@ -1,2 +1,2 @@\n-old line\n+new line\n context" },
  durationMs: 1500,
};

describe("ToolCallCard", () => {
  it("renders one row: plain label, workspace-relative path, diff stats and time", () => {
    render(<ToolCallCard tc={base} cwd="/work/proj" />);
    expect(screen.getByText("编辑文件")).toBeInTheDocument();
    expect(screen.getByText("src/hello.txt")).toBeInTheDocument();
    expect(screen.getByText("+1")).toBeInTheDocument();
    expect(screen.getByText("−1")).toBeInTheDocument();
    expect(screen.getByText("2s")).toBeInTheDocument();
  });

  it("expands the detail in place on click and collapses on a second click (§7.6)", () => {
    const onOpenPath = vi.fn();
    const { container } = render(<ToolCallCard tc={{ ...base, toolCallId: "tc-expand" }} cwd="/work/proj" onOpenPath={onOpenPath} />);
    const row = screen.getByRole("button", { name: /编辑文件/ });
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector("[data-tool-detail]")).toBeNull();
    fireEvent.click(row);
    expect(row).toHaveAttribute("aria-expanded", "true");
    const detail = container.querySelector('[data-tool-detail="tc-expand"]');
    expect(detail).not.toBeNull();
    expect(row.getAttribute("aria-controls")).toBe(detail!.id);
    fireEvent.click(screen.getByRole("button", { name: "/work/proj/src/hello.txt" }));
    expect(onOpenPath).toHaveBeenCalledWith("/work/proj/src/hello.txt");
    fireEvent.click(row);
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector("[data-tool-detail]")).toBeNull();
  });

  it("keeps the expanded state when the row re-mounts, and ⌥-click expands the whole group", () => {
    const tc2 = { ...base, toolCallId: "g2", rawInput: { path: "/work/proj/b.txt" } };
    const tc1 = { ...base, toolCallId: "g1" };
    const { container, unmount } = render(<div><ToolCallCard tc={tc1} /><ToolCallCard tc={tc2} /></div>);
    fireEvent.click(screen.getAllByRole("button", { name: /编辑文件/ })[0], { altKey: true });
    expect(container.querySelectorAll("[data-tool-detail]")).toHaveLength(2);
    unmount();
    const again = render(<ToolCallCard tc={tc1} />);
    expect(again.container.querySelector('[data-tool-detail="g1"]')).not.toBeNull();
  });

  it("summarises a command by its first line", () => {
    render(<ToolCallCard tc={{ ...base, kind: "bash", title: "bash", details: undefined, rawInput: { command: "npm test\necho done" } }} />);
    expect(screen.getByText("执行命令")).toBeInTheDocument();
    expect(screen.getByText("npm test")).toBeInTheDocument();
  });

  it("names MCP tools by server and tool, and falls back to the first string argument", () => {
    render(<ToolCallCard tc={{ ...base, kind: "mcp__github__create_issue", title: "mcp__github__create_issue", details: undefined, rawInput: { title: "Bug: crash" } }} />);
    expect(screen.getByText("github · create_issue")).toBeInTheDocument();
    expect(screen.getByText("Bug: crash")).toBeInTheDocument();
  });

  it("truncates very long output at 2000 lines (U3.3) and can show all", () => {
    const output = Array.from({ length: 2500 }, (_, i) => `line ${i + 1}`).join("\n");
    const tc: ToolCallView = {
      ...base,
      kind: "bash",
      title: "bash",
      details: undefined,
      rawInput: { command: "cat big.log" },
      content: [{ type: "command_output", command: "cat big.log", output } as never],
    };
    render(<ToolCallDetailBody tc={tc} />);
    expect(screen.getByText(/已显示前 2000 行（共 2500 行）/)).toBeInTheDocument();
    expect(screen.getByText(/line 2000/)).toBeInTheDocument();
    expect(screen.queryByText(/line 2001$/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "显示全部" }));
    expect(screen.queryByText(/已显示前 2000 行/)).toBeNull();
    expect(screen.getByText(/line 2500$/)).toBeInTheDocument();
  });

  it("shows a spinner and the last output line while running, and a failure mark when failed", () => {
    const { rerender, container } = render(
      <ToolCallCard tc={{ ...base, kind: "bash", status: "in_progress", details: undefined, rawInput: { command: "make" }, content: [{ type: "text", text: "step 1\nstep 2" }] }} />,
    );
    expect(container.querySelector(".toolrow__spinner")).not.toBeNull();
    expect(screen.getByText("step 2")).toBeInTheDocument();
    rerender(<ToolCallCard tc={{ ...base, kind: "bash", status: "failed", details: undefined, rawInput: { command: "make" } }} />);
    expect(screen.getByRole("button")).toHaveAccessibleName(/失败/);
  });
});

describe("§7.6 工具详情剩余能力", () => {
  const bashWithOutput = (): ToolCallView => ({
    ...base,
    toolCallId: "tc-bash",
    kind: "bash",
    title: "bash",
    details: undefined,
    rawInput: { command: "pnpm test" },
    content: [{ type: "command_output", command: "pnpm test", output: "passed\n" } as never],
  });

  it("folds diffs longer than 60 lines to 20 head + 20 tail", () => {
    const lines = Array.from({ length: 100 }, (_, index) => ({
      kind: "context" as const,
      text: index === 50 ? "changed 51" : `line ${index + 1}`,
    }));
    render(<FoldableDiff path="/w/a.ts" lines={lines} />);
    expect(screen.queryByText("changed 51")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /展开 \d+ 行/ }));
    expect(screen.getByText("changed 51")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "收起中间行" }));
    expect(screen.queryByText("changed 51")).toBeNull();
  });

  it("copies command/output and opens the terminal without re-running", () => {
    const onOpenTerminal = vi.fn();
    render(<ToolCallDetailBody tc={bashWithOutput()} cwd="/w" onOpenTerminal={onOpenTerminal} />);
    expect(screen.getByRole("button", { name: "复制命令" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "复制输出" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "在终端打开" }));
    expect(onOpenTerminal).toHaveBeenCalledWith("pnpm test", "/w");
  });

  it("opens the output fullscreen and Esc returns focus to the trigger", async () => {
    render(<ToolCallDetailBody tc={bashWithOutput()} />);
    const trigger = screen.getByRole("button", { name: "全屏查看" });
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "命令输出" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "命令输出" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("asks for confirmation before reverting a change", async () => {
    const onRevertChange = vi.fn();
    vi.mocked(appConfirm).mockResolvedValueOnce(true);
    render(<ToolCallDetailBody tc={{ ...base }} onRevertChange={onRevertChange} />);
    fireEvent.click(screen.getByRole("button", { name: "撤销此改动" }));
    await waitFor(() => expect(onRevertChange).toHaveBeenCalledWith({ path: "/work/proj/src/hello.txt", toolCallId: "tc1", toolName: "edit" }));
    expect(appConfirm).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: "撤销改动" }));
  });

  it("does not revert when the confirmation is cancelled", async () => {
    const onRevertChange = vi.fn();
    vi.mocked(appConfirm).mockResolvedValueOnce(false);
    render(<ToolCallDetailBody tc={{ ...base }} onRevertChange={onRevertChange} />);
    fireEvent.click(screen.getByRole("button", { name: "撤销此改动" }));
    await waitFor(() => expect(appConfirm).toHaveBeenCalled());
    expect(onRevertChange).not.toHaveBeenCalled();
  });

  it("opens the changes view only when a handler is given", () => {
    const onShowChanges = vi.fn();
    const { rerender } = render(<ToolCallDetailBody tc={{ ...base }} />);
    expect(screen.queryByRole("button", { name: "查看完整变更" })).toBeNull();
    rerender(<ToolCallDetailBody tc={{ ...base }} onShowChanges={onShowChanges} />);
    fireEvent.click(screen.getByRole("button", { name: "查看完整变更" }));
    expect(onShowChanges).toHaveBeenCalledWith("/work/proj/src/hello.txt");
  });

  it("turns search results into clickable file:line rows", () => {
    const onOpenPath = vi.fn();
    const tc: ToolCallView = {
      ...base,
      toolCallId: "tc-grep",
      kind: "grep",
      details: undefined,
      rawInput: { pattern: "foo" },
      content: [{ type: "text", text: "src/a.ts:12:foo bar\nsrc/b.ts:3:baz" } as never],
    };
    render(<ToolCallDetailBody tc={tc} onOpenPath={onOpenPath} />);
    fireEvent.click(screen.getByRole("button", { name: /src\/a\.ts:12/ }));
    expect(onOpenPath).toHaveBeenCalledWith("src/a.ts", 12);
  });

  it("shows image thumbnails and opens the lightbox", () => {
    const tc: ToolCallView = {
      ...base,
      toolCallId: "tc-image",
      details: undefined,
      rawInput: undefined,
      content: [{ type: "image", mimeType: "image/png", data: "AA", uri: "https://example.com/a.png" } as never],
    };
    render(<ToolCallDetailBody tc={tc} />);
    fireEvent.click(screen.getByRole("button", { name: "查看图片 1" }));
    expect(openLightbox).toHaveBeenCalledOnce();
  });

  it("highlights JSON keys and folds long strings", () => {
    const tc: ToolCallView = {
      ...base,
      toolCallId: "tc-json",
      kind: "mcp__github__get_issue",
      details: undefined,
      rawInput: { title: "Bug: crash", note: "x".repeat(300) },
    };
    const { container } = render(<ToolCallDetailBody tc={tc} />);
    expect(container.querySelector(".tool-json__key")?.textContent).toBe('"title"');
    expect(screen.getByRole("button", { name: /…展开 \d+ 字/ })).toBeInTheDocument();
  });
});
