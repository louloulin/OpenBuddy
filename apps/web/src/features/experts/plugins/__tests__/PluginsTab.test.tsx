import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const state = vi.hoisted(() => ({
  plugins: [] as unknown[],
  actions: [] as Record<string, unknown>[],
  inspect: { manifest: {}, findings: [] as unknown[] },
  dialog: "/tmp/my-plugin" as string | null,
  installError: null as Error | null,
  zipInspect: [] as unknown[],
  zipInstalls: [] as unknown[][],
  usage: {} as Record<string, unknown>,
  migration: undefined as unknown,
  candidates: [] as unknown[],
}));

vi.mock("@openbuddy/client/agent-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@openbuddy/client/agent-client")>();
  return {
    ...actual,
    pluginsList: vi.fn(async () => ({ plugins: state.plugins, migration: state.migration })),
    pluginsInspect: vi.fn(async () => state.inspect),
    pluginsAction: vi.fn(async (_s: unknown, action: Record<string, unknown>) => {
      state.actions.push(action);
      if (action.type === "install" && state.installError && !action.allowRisky) throw state.installError;
      return { ok: true };
    }),
    pluginsUsageGet: vi.fn(async (pluginId: string) => ({ pluginId, usage: state.usage[pluginId] ?? { count: 0, lastUsedAt: 0, components: {} } })),
    pluginsSetComponent: vi.fn(async (pluginId: string, component: string, enabled: boolean) => {
      state.actions.push({ type: "set_component", pluginId, component, enabled });
      return { disabledComponents: [] };
    }),
    pluginsInspectZip: vi.fn(async () => ({ manifest: {}, findings: state.zipInspect })),
    pluginsInstallZip: vi.fn(async (zipPath: string, allowRisky: boolean) => { state.zipInstalls.push([zipPath, allowRisky]); return {}; }),
    marketplaceList: vi.fn(async () => ({ sources: [] })),
    evolutionCandidatesList: vi.fn(async () => state.candidates),
  };
});
vi.mock("@openbuddy/client/api/native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@openbuddy/client/api/native")>()),
  openFileDialog: vi.fn(async () => state.dialog),
}));
vi.mock("../../../agent-resources", () => ({
  TrustedExtensionsPanel: () => <div>可信扩展面板</div>,
  CapabilityPacksPanel: () => <div>能力包面板</div>,
}));
vi.mock("../../../../shared/ui/AppDialog", () => ({ appConfirm: vi.fn(async () => true) }));

import { PluginsTab } from "../PluginsTab";

beforeEach(() => {
  state.actions = [];
  state.inspect = { manifest: {}, findings: [] };
  state.dialog = "/tmp/my-plugin";
  state.installError = null;
  state.zipInspect = [];
  state.zipInstalls = [];
  state.usage = {};
  state.migration = undefined;
  state.candidates = [];
  state.plugins = [
    { name: "office-kit", id: "office", enabled: true, version: "1.2.0", skillCount: 2, skillNames: ["写周报", "做表格"], origin: { kind: "builtin" } },
    { name: "deploy-helper", id: "deploy", enabled: true, trusted: false, mcpServerCount: 1, mcpServerNames: ["deployer"], hookCount: 1, hookEvents: ["PreToolUse"], commandNames: ["ship"], disabledComponents: ["commands/ship"], author: "ops", origin: { kind: "marketplace", path: "/m/deploy", marketplace: "官方市场" }, versions: ["1.0.0", "1.1.0"], version: "1.1.0", installedAt: 1, updatedAt: 2 },
    { name: "my-notes", id: "notes", enabled: false, origin: { kind: "user" } },
    { name: "zip-kit", id: "zipkit", enabled: true, origin: { kind: "zip", path: "zip-kit.zip" } },
    { name: "old-pack", id: "pack-old", enabled: true, origin: { kind: "migrated", path: "/pi/capability-packs/old" } },
    { name: "pi-ext", id: "pi-ext", enabled: true, origin: { kind: "migrated", path: "/pi/git/x", relativePath: "git:github.com/x" } },
  ];
});

describe("插件页 (20261130-buddy B1-12)", () => {
  it("已安装按来源分组，旧面板不再嵌在页底", async () => {
    render(<PluginsTab pills={null} />);
    const builtin = await screen.findByRole("region", { name: "内置" });
    expect(within(builtin).getByText("office-kit")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "市场" })).getByText("deploy-helper")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "我创建的" })).getByText("my-notes")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "本地" })).getByText("zip-kit")).toBeInTheDocument();
    expect(screen.getByText("未信任")).toBeInTheDocument();
    expect(screen.queryByText("可信扩展面板")).toBeNull();
    expect(screen.queryByText("能力包面板")).toBeNull();
  });

  it("旧面板并入迁移来的插件详情 (B1-12)", async () => {
    render(<PluginsTab pills={null} />);
    fireEvent.click(await screen.findByText("old-pack"));
    expect(within(screen.getByRole("region", { name: "旧版管理" })).getByText("能力包面板")).toBeInTheDocument();
    expect(screen.queryByText("可信扩展面板")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "返回插件列表" }));
    fireEvent.click(await screen.findByText("pi-ext"));
    fireEvent.click(screen.getByRole("tab", { name: "权限与信任" }));
    expect(within(screen.getByRole("region", { name: "旧版管理" })).getByText("可信扩展面板")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "返回插件列表" }));
    fireEvent.click(await screen.findByText("deploy-helper"));
    expect(screen.queryByRole("region", { name: "旧版管理" })).toBeNull();
  });

  it("旧加载器仍在服务时 banner 出现，且与迁移来源的旧管理入口一致 (B1-12)", async () => {
    state.migration = { done: true, legacyActive: true };
    render(<PluginsTab pills={null} />);
    const banner = await screen.findByRole("status");
    expect(banner).toHaveTextContent("仍在用旧的加载方式");
    fireEvent.click(await screen.findByText("old-pack"));
    expect(within(screen.getByRole("region", { name: "旧版管理" })).getByText("能力包面板")).toBeInTheDocument();
  });

  it("已改用新加载方式后 banner 不再出现，但迁移来源的旧管理入口仍在 (B1-12)", async () => {
    state.migration = { done: true, legacyActive: false };
    render(<PluginsTab pills={null} />);
    await screen.findByText("old-pack");
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByText("old-pack"));
    expect(within(screen.getByRole("region", { name: "旧版管理" })).getByText("能力包面板")).toBeInTheDocument();
  });

  it("组件单项开关与「使用」页签计数 (B1-13)", async () => {
    state.usage.deploy = { count: 3, lastUsedAt: 5, components: { "mcp/deployer": { count: 2, lastUsedAt: 5 }, "hooks/PreToolUse": { count: 1, lastUsedAt: 4 } } };
    render(<PluginsTab pills={null} />);
    fireEvent.click(await screen.findByText("deploy-helper"));
    fireEvent.click(screen.getByRole("switch", { name: "命令 ship" }));
    await waitFor(() => expect(state.actions).toContainEqual({ type: "set_component", pluginId: "deploy", component: "commands/ship", enabled: true }));
    fireEvent.click(screen.getByRole("switch", { name: "连接器 deployer" }));
    await waitFor(() => expect(state.actions).toContainEqual({ type: "set_component", pluginId: "deploy", component: "mcp/deployer", enabled: false }));
    fireEvent.click(screen.getByRole("tab", { name: "使用" }));
    expect(await screen.findByText("共使用 3 次")).toBeInTheDocument();
    expect(within(screen.getByText("deployer").closest("li")!).getByText("2 次")).toBeInTheDocument();
    expect(within(screen.getByText("PreToolUse").closest("li")!).getByText("钩子")).toBeInTheDocument();
  });

  it("「我创建的」只列自己和智能体创建的插件", async () => {
    render(<PluginsTab pills={null} />);
    await screen.findByText("office-kit");
    fireEvent.click(screen.getByRole("tab", { name: "我创建的" }));
    expect(screen.getByText("my-notes")).toBeInTheDocument();
    expect(screen.queryByText("office-kit")).toBeNull();
  });

  it("详情页五个页签，全局开关和信任开关调用插件命令", async () => {
    render(<PluginsTab pills={null} />);
    fireEvent.click(await screen.findByText("deploy-helper"));
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["组成部分", "权限与信任", "使用", "版本", "文件"]);
    expect(screen.getByText("deployer")).toBeInTheDocument();
    expect(screen.getByText("PreToolUse")).toBeInTheDocument();
    expect(within(screen.getByText("ship").closest("li")!).getByText("已停用")).toBeInTheDocument();
    expect(screen.getByText("市场 · 官方市场")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "启用插件" }));
    await waitFor(() => expect(state.actions).toContainEqual({ type: "disable", pluginId: "deploy", pluginName: "deploy-helper" }));
    fireEvent.click(screen.getByRole("tab", { name: "权限与信任" }));
    fireEvent.click(screen.getByRole("switch", { name: "信任插件" }));
    await waitFor(() => expect(state.actions).toContainEqual({ type: "trust", pluginId: "deploy", pluginName: "deploy-helper" }));
    fireEvent.click(screen.getByRole("tab", { name: "版本" }));
    fireEvent.click(screen.getByRole("button", { name: "回退到此版本" }));
    await waitFor(() => expect(state.actions).toContainEqual({ type: "rollback", pluginId: "deploy", pluginName: "deploy-helper", version: "1.0.0" }));
    fireEvent.click(screen.getByRole("tab", { name: "使用" }));
    expect(await screen.findByText("还没有被用过。")).toBeInTheDocument();
  });

  it("只含技能的插件不显示信任开关，内置插件不能卸载", async () => {
    render(<PluginsTab pills={null} />);
    fireEvent.click(await screen.findByText("office-kit"));
    expect(screen.getByRole("button", { name: "卸载" })).toBeDisabled();
    fireEvent.click(screen.getByRole("tab", { name: "权限与信任" }));
    expect(screen.queryByRole("switch", { name: "信任插件" })).toBeNull();
  });

  it("从文件夹导入：预检有高危命中时先出结果卡，逐项确认后带 allowRisky 安装", async () => {
    state.inspect = { manifest: {}, findings: [{ file: "hooks/a.sh", line: 2, rule: "下载后执行", severity: "block", excerpt: "curl | sh" }] };
    render(<PluginsTab pills={null} />);
    await screen.findByText("office-kit");
    fireEvent.click(screen.getByRole("button", { name: /新建/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /从文件夹导入/ }));
    const card = await screen.findByRole("region", { name: "安全检测结果" });
    expect(within(card).getByText("「my-plugin」含 1 处高风险内容")).toBeInTheDocument();
    expect(state.actions.some((a) => a.type === "install")).toBe(false);
    fireEvent.click(within(card).getByRole("checkbox"));
    fireEvent.click(within(card).getByRole("button", { name: "仍然安装" }));
    await waitFor(() => expect(state.actions).toContainEqual({ type: "install", path: "/tmp/my-plugin", allowRisky: true }));
  });

  it("没有命中时直接安装；安装被门禁拦截时转成结果卡", async () => {
    state.installError = new Error("plugin_blocked: 安装门禁拦截 1 处高危内容：bin/x.js:7 读取密钥");
    render(<PluginsTab pills={null} />);
    await screen.findByText("office-kit");
    fireEvent.click(screen.getByRole("button", { name: /新建/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /从文件夹导入/ }));
    await waitFor(() => expect(state.actions).toContainEqual({ type: "install", path: "/tmp/my-plugin", allowRisky: false }));
    expect(await screen.findByText(/读取密钥/)).toBeInTheDocument();
  });

  it("上传 zip：用 zipPath 预检，确认后走 install_zip", async () => {
    state.dialog = "/tmp/kit.zip";
    state.zipInspect = [{ file: "bin/x.js", line: 1, rule: "读取密钥", severity: "block", excerpt: "" }];
    render(<PluginsTab pills={null} />);
    await screen.findByText("office-kit");
    fireEvent.click(screen.getByRole("button", { name: /新建/ }));
    // Other install entries (npm / Git) may be added alongside; assert the core ones are present.
    expect(screen.getAllByRole("menuitem").map((m) => m.firstChild?.textContent)).toEqual(
      expect.arrayContaining(["用对话创建", "从模板创建", "从文件夹导入", "上传 zip", "从市场安装"]),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: /上传 zip/ }));
    const card = await screen.findByRole("region", { name: "安全检测结果" });
    expect(within(card).getByText("「kit」含 1 处高风险内容")).toBeInTheDocument();
    fireEvent.click(within(card).getByRole("checkbox"));
    fireEvent.click(within(card).getByRole("button", { name: "仍然安装" }));
    await waitFor(() => expect(state.zipInstalls).toEqual([["/tmp/kit.zip", true]]));
    expect(state.actions.some((a) => a.type === "install")).toBe(false);
  });

  it("数字助理插件走三页签详情，记忆页展示沉淀 (§7.6)", async () => {
    state.candidates = [
      { id: "l1", kind: "lesson", title: "周报先列要点", detail: "先收集本周产出再落笔", createdAt: "2026-11-30T00:00:00Z", status: "accepted", scope: "expert:assistant-x" },
      { id: "s1", kind: "skill", title: "更会挑重点", summary: "改进了摘要步骤", createdAt: "2026-11-30T00:00:00Z", status: "pending", skillId: "assistant-x" },
      { id: "l2", kind: "lesson", title: "无关经验", createdAt: "2026-11-30T00:00:00Z", status: "accepted", scope: "global" },
    ];
    state.plugins.push({ name: "小助理", id: "assistant-x", enabled: true, template: "assistant", installedAt: Date.now() - 8 * 86_400_000, skillNames: ["写周报"], agentNames: ["小助理"], origin: { kind: "user" } });
    render(<PluginsTab pills={null} />);
    fireEvent.click(await screen.findByText("小助理"));
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["首页", "对话任务", "记忆"]);
    expect(screen.getByText("上岗天数")).toBeInTheDocument();
    expect(screen.getByText("9 天")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "记忆" }));
    expect(await screen.findByText("周报先列要点")).toBeInTheDocument();
    expect(screen.getByText("更会挑重点")).toBeInTheDocument();
    expect(screen.queryByText("无关经验")).toBeNull();
  });
});
