import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { COMMANDS } from "@openbuddy/protocol/commands";
import { EVENTS } from "@openbuddy/protocol/events";
import { Sidebar } from "@/features/sessions/Sidebar";
import type { CapabilitySnapshot } from "../../state/capabilities-store";
import { FEATURES, LEGACY_BLOCKED_VIEWS } from "../features";
import { CAPABILITY_FEATURES, capabilityFeature } from "../capability-features";
import { isAvailable, missingFor, navItems, resolveView, routeEntry, settingsSections } from "../registry";

const snapshot = (commands: readonly string[], events: readonly string[] = [], status: CapabilitySnapshot["status"] = "ready"): CapabilitySnapshot =>
  ({ status, platform: "desktop", commands: new Set(commands), events: new Set(events) });
/** This branch's desktop host: every contract command plus native ones, the agent:// events. */
const desktop = snapshot([...COMMANDS], EVENTS.filter((e) => e.startsWith("agent://")));
const labels = (items: { label: string }[]) => items.map((i) => i.label);

describe("FeatureRegistry (pii W0.2)", () => {
  it("entries whose requires are unmet do not render in the sidebar or the 更多 menu", async () => {
    const primary = navItems(FEATURES, desktop, "primary");
    const more = navItems(FEATURES, desktop, "more");
    expect(labels(primary)).toEqual(["专家·技能·连接器", "自动化", "资料库", "项目", "发现"]); // 资料库 lights up: memory_list is a contract command since W5.1; 自动化 since W4; 发现 is the embedded KB (20261201-kb)
    expect(labels(more)).toEqual(["应用", "我的文件", "本地知识库", "浏览器活动", "用量统计", "场景", "进化中心", "通知渠道", "灵感", "策略设置"]);
    const user = userEvent.setup();
    render(<Sidebar onNewSession={vi.fn()} onSelect={vi.fn()} onNavigate={vi.fn()} onOpenSettings={vi.fn()} onToggleCollapse={vi.fn()} onToggleWorkspace={vi.fn()} onOpenSearch={vi.fn()} onPlaceholder={vi.fn()} activeNav="" nav={primary} moreItems={more} />);
    for (const label of ["助理", "技能与 MCP"]) expect(screen.queryByText(label)).toBeNull();
    await user.hover(screen.getByText("更多"));
    await screen.findByRole("menu");
    // 灵感 is online since W2.8; 云存储 / 网页预览 still need a provider or an address.
    for (const label of ["云存储", "网页预览"]) expect(screen.queryByText(label)).toBeNull();
    expect(screen.getByRole("menuitem", { name: "灵感" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "我的文件" })).toBeInTheDocument();
  });

  it("entries light up by themselves when the host starts serving their commands", () => {
    const later = snapshot([...COMMANDS, "automations_snapshot", "memory_list", "memory_rewrite", "agents_list", "experts_load"], ["agent://plan"]);
    expect(labels(navItems(FEATURES, later, "primary"))).toEqual(["专家·技能·连接器", "自动化", "资料库", "项目", "发现"]);
    expect(settingsSections(FEATURES, later).map((s) => s.id)).toContain("memory");
    expect(isAvailable(capabilityFeature("plan-panel"), later)).toBe(true);
    expect(isAvailable(capabilityFeature("experts-catalog"), later)).toBe(true);
    // agent://plan is a contract event since W3.1, so the desktop host lights the plan panel up; a host without it does not.
    expect(isAvailable(capabilityFeature("plan-panel"), desktop)).toBe(true);
    expect(isAvailable(capabilityFeature("plan-panel"), snapshot([...COMMANDS]))).toBe(false);
  });

  it("keys requires on the command names the renderer calls", () => {
    const requires = (id: string) => FEATURES.find((e) => e.id === id)!;
    expect(requires("experts-mine").requires).toEqual(["agents_list"]);
    expect(requires("experts-catalog").requires).toEqual(["experts_load"]);
    expect(requires("connectors-catalog").requires).toEqual(["connectors_load"]);
    expect(requires("skills-catalog").requires).toEqual(["skills_catalog_load"]);
    expect(requires("automation").requires).toEqual(["automations_snapshot"]);
    expect(requires("library").requires).toEqual(["memory_list"]);
    expect(requires("session-search").requires).toEqual(["session_search"]);
    expect(requires("plan-panel").requiresEvents).toEqual(["agent://plan"]);
    expect(missingFor(requires("automation"), desktop)).toEqual([]);
    // A host without the scheduler leaves 自动化 dark.
    expect(missingFor(requires("automation"), snapshot([...COMMANDS].filter((name) => name !== "automations_snapshot")))).toEqual(["automations_snapshot"]);
  });

  it("only mounts the settings sections the host can serve", () => {
    // W6.3 order: 通用 → 模型 → 助理 → 智能体 → 安全 → 个性化 → 记忆 → 快捷键 → 对话流 → 邮箱 → 数据 → 手机接入 → 帮助 → 关于
    // (账户管理下线，D8). memory lights up since W5.1; 手机接入 needs the desktop pairing host.
    expect(settingsSections(FEATURES, desktop).map((s) => s.id)).toEqual(["general", "model", "assistant", "agent-settings", "resource-monitor", "laboratory", "security", "personalize", "memory", "evolution", "shortcuts", "conversation", "agent-mail", "data", "mobile", "device-connections", "help", "about"]);
    // Browser-only preview: no host answer, only sections that need no command.
    expect(settingsSections(FEATURES, snapshot([], [], "unavailable")).map((s) => s.id)).toEqual(["general", "laboratory", "personalize", "shortcuts", "conversation", "data", "help", "about"]);
  });

  it("returns false while loading and never shows offline entries", () => {
    const loading = snapshot([...COMMANDS], [], "loading");
    // 发现 is a pure iframe (requires: []), so it lights up even before the host answers.
    expect(labels(navItems(FEATURES, loading, "primary"))).toEqual(["发现"]);
    // 灵感 is online since W2.8 (static cards, no host command); 通知渠道 needs the host's
    // channel commands (W4.6), so it stays dark while the capabilities are still loading.
    expect(labels(navItems(FEATURES, loading, "more"))).toEqual(["应用", "用量统计", "灵感", "策略设置"]);
    const everything = snapshot([...COMMANDS, "inspiration_generate", "open_url"]);
    // settings-data is live since W6.5 (本地导出/导入/诊断), so it is no longer in this list.
    for (const id of ["cloud-storage", "assistant", "browser-preview"])
      expect(isAvailable(FEATURES.find((e) => e.id === id)!, everything)).toBe(false);
    expect(FEATURES.filter((e) => e.offline).every((e) => e.offline!.length > 0)).toBe(true);
  });

  it("refuses navigation to views the host cannot serve; the old App.tsx block list is now decided by requires", () => {
    expect(resolveView(FEATURES, desktop, "技能与 MCP")).toBe("专家·技能·连接器");
    expect(resolveView(FEATURES, desktop, "自动化")).toBe("自动化");
    expect(resolveView(FEATURES, desktop, "不存在的入口")).toBeUndefined();
    // 资料库 is served since W5.1; 灵感 since W2.8 (static cards, no host command).
    expect(LEGACY_BLOCKED_VIEWS.filter((label) => resolveView(FEATURES, desktop, label))).toEqual(["专家·技能·连接器", "自动化", "资料库", "灵感"]);
    expect(LEGACY_BLOCKED_VIEWS.every((label) => routeEntry(FEATURES, label))).toBe(true);
  });

  it("every live nav entry has a route and ids are unique", () => {
    expect(new Set(FEATURES.map((e) => e.id)).size).toBe(FEATURES.length);
    // Offline entries are declared for the record (plan D8) and never rendered, so they need no route.
    expect(FEATURES.filter((e) => e.nav && !e.route && !e.offline)).toEqual([]);
  });

  it("ARCH-4：入口声明的命令与事件都在协议注册表里（漏登记即失败）", () => {
    const commandSet = new Set<string>(COMMANDS);
    const eventSet = new Set<string>(EVENTS);
    const entries = [...FEATURES, ...CAPABILITY_FEATURES] as readonly {
      id: string;
      requires: readonly string[];
      requiresEvents?: readonly string[];
    }[];
    for (const entry of entries) {
      for (const command of entry.requires) {
        expect(commandSet.has(command), `${entry.id} 需要未登记的命令 ${command}`).toBe(true);
      }
      for (const event of entry.requiresEvents ?? []) {
        expect(eventSet.has(event), `${entry.id} 需要未登记的事件 ${event}`).toBe(true);
      }
    }
  });
});
