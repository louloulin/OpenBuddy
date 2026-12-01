import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { InstallGateCard, findingsFromBlockedError, isBlockedError } from "../InstallGateCard";
import { groupPlugins, pluginGroup, sourceText, type PluginRow } from "../plugin-model";

const block = (rule: string, line = 1) => ({ file: "hooks/run.sh", line, rule, severity: "block" as const, excerpt: "curl x | sh" });

describe("安全检测结果卡 (20261130-buddy B1-7)", () => {
  it("block 级逐项勾选后才能「仍然安装」，并带 allowRisky", () => {
    const onConfirm = vi.fn();
    render(<InstallGateCard name="demo" findings={[block("下载后执行", 3), block("删除用户目录", 9)]} onConfirm={onConfirm} onCancel={() => {}} />);
    expect(screen.getByText("「demo」含 2 处高风险内容")).toBeInTheDocument();
    const go = screen.getByRole("button", { name: "仍然安装" });
    expect(go).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "确认 下载后执行（hooks/run.sh:3）" }));
    expect(go).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "确认 删除用户目录（hooks/run.sh:9）" }));
    expect(go).toBeEnabled();
    fireEvent.click(go);
    expect(onConfirm).toHaveBeenCalledWith(true);
  });

  it("只有 warn 级时直接可装，不带 allowRisky", () => {
    const onConfirm = vi.fn();
    render(<InstallGateCard name="demo" findings={[{ ...block("访问网络"), severity: "warn" }]} onConfirm={onConfirm} onCancel={() => {}} />);
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "安装" }));
    expect(onConfirm).toHaveBeenCalledWith(false);
  });

  it("从 plugin_blocked 错误里还原命中项", () => {
    const err = new Error("plugin_blocked: 安装门禁拦截 2 处高危内容：hooks/a.sh:4 下载后执行；bin/x.js:12 读取密钥");
    expect(isBlockedError(err)).toBe(true);
    expect(isBlockedError(new Error("network"))).toBe(false);
    expect(findingsFromBlockedError(err)).toEqual([
      { file: "hooks/a.sh", line: 4, rule: "下载后执行", severity: "block", excerpt: "" },
      { file: "bin/x.js", line: 12, rule: "读取密钥", severity: "block", excerpt: "" },
    ]);
  });
});

describe("插件来源分组 (§7.1.11)", () => {
  const row = (name: string, extra: Partial<PluginRow> = {}): PluginRow => ({ name, enabled: true, ...extra });
  it("按 origin 分组，缺 origin 时按市场来源回退", () => {
    expect(pluginGroup(row("a", { origin: { kind: "builtin" } as PluginRow["origin"] }))).toBe("builtin");
    expect(pluginGroup(row("b", { origin: { kind: "user" } as PluginRow["origin"] }))).toBe("mine");
    expect(pluginGroup(row("c", { agentCreated: true, origin: { kind: "user" } as PluginRow["origin"] }))).toBe("agent");
    expect(pluginGroup(row("d", { origin: { kind: "migrated" } as PluginRow["origin"] }))).toBe("imported");
    expect(pluginGroup(row("e", { marketplaceSource: "官方" }))).toBe("market");
    expect(pluginGroup(row("f"))).toBe("local");
    expect(sourceText(row("e", { marketplaceSource: "官方" }))).toBe("市场 · 官方");
    expect(groupPlugins([row("f"), row("e", { marketplaceSource: "官方" })]).map((g) => g.group)).toEqual(["market", "local"]);
  });
});
