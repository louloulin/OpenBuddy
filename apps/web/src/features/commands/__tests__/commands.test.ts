import { describe, expect, it, vi } from "vitest";
import { buildCommands, filterCommands, type CommandContext } from "../commands";
import { SHORTCUTS } from "@/shared/lib/shortcuts";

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

describe("命令面板命令表 §11", () => {
  it("包含新建任务 / 设置 / 快捷键 / 侧栏 / 主题 / 首页 / 回到顶部", () => {
    const ids = buildCommands(ctx()).map((c) => c.id);
    expect(ids).toEqual([
      "new-task",
      "open-settings",
      "show-shortcuts",
      "toggle-sidebar",
      "toggle-theme",
      "go-home",
      "scroll-top",
    ]);
  });

  it("执行命令会调用对应 handler", () => {
    const c = ctx();
    const byId = new Map(buildCommands(c).map((cmd) => [cmd.id, cmd]));
    byId.get("new-task")!.run();
    byId.get("toggle-theme")!.run();
    byId.get("scroll-top")!.run();
    expect(c.newTask).toHaveBeenCalledTimes(1);
    expect(c.toggleTheme).toHaveBeenCalledTimes(1);
    expect(c.scrollToTop).toHaveBeenCalledTimes(1);
  });

  it("空查询返回全部，关键词/英文别名可命中", () => {
    const commands = buildCommands(ctx());
    expect(filterCommands(commands, "")).toHaveLength(commands.length);
    expect(filterCommands(commands, "   ")).toHaveLength(commands.length);
    expect(filterCommands(commands, "主题").map((c) => c.id)).toContain("toggle-theme");
    expect(filterCommands(commands, "theme").map((c) => c.id)).toContain("toggle-theme");
    expect(filterCommands(commands, "sidebar").map((c) => c.id)).toEqual(["toggle-sidebar"]);
    expect(filterCommands(commands, "不存在的命令")).toHaveLength(0);
  });

  it("快捷键注册表键位互不冲突（停止/新建/搜索/切换面板/发送等集中定义）", () => {
    const combos = SHORTCUTS.map((s) => s.keys.join("+"));
    expect(new Set(combos).size).toBe(combos.length);
    // 关键动作都在注册表里（设置·快捷键 / Ctrl+/ 面板据此展示）。
    const ids = SHORTCUTS.map((s) => s.id);
    for (const id of ["newTask", "search", "togglePanel", "send", "stop"]) expect(ids).toContain(id);
  });
});
