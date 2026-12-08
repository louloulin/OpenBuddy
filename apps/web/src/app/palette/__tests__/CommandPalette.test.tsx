import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { SessionSummary } from "@openbuddy/protocol/dto";
import { SearchPalette } from "../ShortcutsPanel";
import { buildCommands, type CommandContext } from "../../../features/commands/commands";

function ctx(): CommandContext {
  return {
    newTask: vi.fn(),
    openSettings: vi.fn(),
    showShortcuts: vi.fn(),
    toggleSidebar: vi.fn(),
    toggleTheme: vi.fn(),
    goHome: vi.fn(),
    scrollToTop: vi.fn(),
  };
}

const sessions = [
  { sessionId: "a", title: "季度销售报告", cwd: "/w", updatedAt: "2026-11-13T10:00:00Z" },
  { sessionId: "b", title: "修复登录 bug", cwd: "/w", updatedAt: "2026-11-14T10:00:00Z" },
] as unknown as SessionSummary[];

describe("Ctrl/Cmd+K 命令面板 §11", () => {
  it("空查询显示命令组与最近任务组", () => {
    render(<SearchPalette sessions={sessions} commands={buildCommands(ctx())} onOpen={vi.fn()} onNewTask={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "命令面板" })).toBeInTheDocument();
    expect(screen.getByPlaceholderText("搜索任务、产物、命令…")).toBeInTheDocument();
    expect(screen.getByText("命令")).toBeInTheDocument();
    expect(screen.getByText("最近")).toBeInTheDocument();
    expect(screen.getByText("新建任务")).toBeInTheDocument();
    expect(screen.getByText("季度销售报告")).toBeInTheDocument();
  });

  it("点击命令执行 handler 并关闭面板", () => {
    const c = ctx();
    const onClose = vi.fn();
    render(<SearchPalette sessions={sessions} commands={buildCommands(c)} onOpen={vi.fn()} onNewTask={vi.fn()} onClose={onClose} />);
    fireEvent.click(screen.getByText("切换主题（浅色 / 深色）"));
    expect(c.toggleTheme).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it("输入关键词过滤命令，Enter 执行当前项", () => {
    const c = ctx();
    render(<SearchPalette sessions={sessions} commands={buildCommands(c)} onOpen={vi.fn()} onNewTask={vi.fn()} onClose={vi.fn()} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "主题" } });
    // 只剩主题命令（任务标题不含「主题」）。
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("切换主题");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(c.toggleTheme).toHaveBeenCalledTimes(1);
  });

  it("命令面板仍可打开任务", () => {
    const onOpen = vi.fn();
    render(<SearchPalette sessions={sessions} commands={buildCommands(ctx())} onOpen={onOpen} onNewTask={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText("修复登录 bug"));
    expect(onOpen).toHaveBeenCalledWith(sessions[1]);
  });

  it("Cmd+K 全局检索跨任务产物并打开", () => {
    const onOpenArtifact = vi.fn();
    const artifacts = [
      { sessionId: "s9", sessionTitle: "季度复盘", path: "/w/季度报告.html", lastAt: 400, exists: true, size: 1024 },
      { sessionId: "s8", sessionTitle: "另一任务", path: "/w/notes.md", lastAt: 300, exists: true, size: 200 },
    ];
    render(
      <SearchPalette sessions={sessions} commands={buildCommands(ctx())} artifacts={artifacts} onOpenArtifact={onOpenArtifact} onOpen={vi.fn()} onNewTask={vi.fn()} onClose={vi.fn()} />,
    );
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "季度报告" } });
    expect(screen.getByText("产物")).toBeInTheDocument();
    fireEvent.click(screen.getByText("季度报告.html"));
    expect(onOpenArtifact).toHaveBeenCalledWith(artifacts[0]);
  });

  it("打开后焦点锁在面板内（§12）", () => {
    render(<SearchPalette sessions={sessions} commands={buildCommands(ctx())} onOpen={vi.fn()} onNewTask={vi.fn()} onClose={vi.fn()} />);
    const dialog = screen.getByRole("dialog", { name: "命令面板" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog.contains(document.activeElement)).toBe(true);
  });
});
