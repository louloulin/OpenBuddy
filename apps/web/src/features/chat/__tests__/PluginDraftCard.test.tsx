import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ToolCallView } from "@/features/chat/state/session-store";
import {
  PluginDraftCard,
  pluginDraftOf,
  draftPartsText,
  draftPermissionText,
  PLUGIN_STUDIO_EVENT,
  type PluginDraft,
} from "../PluginDraftCard";

const pluginsAction = vi.fn();
const pluginsInspect = vi.fn();
vi.mock("@openbuddy/client/agent-client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  pluginsAction: (...args: unknown[]) => pluginsAction(...args),
  pluginsInspect: (...args: unknown[]) => pluginsInspect(...args),
}));
const appConfirm = vi.fn();
vi.mock("@/shared/ui/AppDialog", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  appConfirm: (...args: unknown[]) => appConfirm(...args),
}));

const draft = (over: Partial<PluginDraft> = {}): PluginDraft => ({
  path: "/data/plugins/drafts/weekly",
  name: "weekly",
  version: "0.1.0",
  description: "整理周报",
  parts: { skills: ["weekly-report"], agents: [], commands: ["weekly"], connectors: [], hookCount: 0, extensions: [] },
  needsTrust: false,
  validation: { ok: true, errors: [], warnings: [] },
  ...over,
});

const call = (id: string, kind: string, d: unknown, status = "completed"): ToolCallView =>
  ({ toolCallId: id, title: kind, kind, status, content: [], details: { draft: d } }) as unknown as ToolCallView;

describe("pluginDraftOf", () => {
  it("取本轮最后一张草稿卡，并带上最近一次试跑", () => {
    const trial = { status: "done" as const, summary: "生成了周报", ms: 1200 };
    const res = pluginDraftOf([
      call("1", "ob_plugin_try", draft({ trial })),
      call("2", "ob_plugin_validate", draft({ version: "0.2.0" })),
      call("3", "ob_plugin_validate", draft({ version: "0.3.0" }), "failed"),
      call("4", "read", draft()),
    ]);
    expect(res?.toolCallId).toBe("2");
    expect(res?.draft.version).toBe("0.2.0");
    expect(res?.draft.trial).toEqual(trial);
  });

  it("没有草稿数据时返回 null", () => {
    expect(pluginDraftOf([call("1", "ob_plugin_validate", { path: "" })])).toBeNull();
  });
});

describe("文案", () => {
  it("组成部分与权限", () => {
    expect(draftPartsText(draft().parts)).toEqual(["技能 weekly-report", "命令 /weekly"]);
    expect(draftPermissionText(draft())).toContain("不运行本机程序");
    const exec = draft({ needsTrust: true, parts: { ...draft().parts, connectors: ["gh"], hookCount: 2 } });
    expect(draftPermissionText(exec)).toBe("含可执行部分（连接器、钩子），安装后需在插件页点「信任」才会运行");
  });

  it("不出现内部名词", () => {
    const text = [...draftPartsText(draft().parts), draftPermissionText(draft({ needsTrust: true }))].join("");
    expect(text).not.toMatch(/ob_|SKILL\.md|agent/i);
  });
});

describe("PluginDraftCard", () => {
  beforeEach(() => {
    pluginsAction.mockReset().mockResolvedValue({});
    pluginsInspect.mockReset().mockResolvedValue({ findings: [] });
    appConfirm.mockReset();
  });

  it("显示名称、组成部分、权限、校验结果、试跑摘要", () => {
    render(<PluginDraftCard draft={draft({ trial: { status: "failed", summary: "", error: "超时", ms: 5 } })} />);
    expect(screen.getByRole("region", { name: "插件草稿 weekly" })).toBeInTheDocument();
    expect(screen.getByText("技能 weekly-report；命令 /weekly")).toBeInTheDocument();
    expect(screen.getByText("校验通过")).toBeInTheDocument();
    expect(screen.getByText("试跑失败：超时")).toBeInTheDocument();
  });

  it("安装需用户确认：取消则不安装", async () => {
    appConfirm.mockResolvedValue(false);
    render(<PluginDraftCard draft={draft()} />);
    fireEvent.click(screen.getByRole("button", { name: "安装" }));
    await waitFor(() => expect(appConfirm).toHaveBeenCalledTimes(1));
    expect(pluginsAction).not.toHaveBeenCalled();
  });

  it("确认后用草稿目录安装", async () => {
    appConfirm.mockResolvedValue(true);
    const onToast = vi.fn();
    render(<PluginDraftCard draft={draft()} onToast={onToast} />);
    fireEvent.click(screen.getByRole("button", { name: "安装" }));
    await waitFor(() => expect(pluginsAction).toHaveBeenCalledWith(undefined, { type: "install", path: "/data/plugins/drafts/weekly", allowRisky: false }));
    expect(await screen.findByRole("button", { name: "已安装" })).toBeDisabled();
    expect(onToast).toHaveBeenCalledWith("已安装「weekly」");
  });

  it("预检有风险命中时先出安装门禁，不弹确认框", async () => {
    pluginsInspect.mockResolvedValue({ findings: [{ rule: "net", severity: "high", file: "hooks.json", message: "访问外网" }] });
    render(<PluginDraftCard draft={draft()} />);
    fireEvent.click(screen.getByRole("button", { name: "安装" }));
    await waitFor(() => expect(pluginsInspect).toHaveBeenCalledWith("/data/plugins/drafts/weekly"));
    expect(appConfirm).not.toHaveBeenCalled();
    expect(pluginsAction).not.toHaveBeenCalled();
  });

  it("校验未通过时安装和打包不可用", () => {
    render(<PluginDraftCard draft={draft({ validation: { ok: false, errors: ["缺少名称"], warnings: [] } })} onSendPrompt={vi.fn()} />);
    expect(screen.getByRole("button", { name: "安装" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "打包" })).toBeDisabled();
    expect(screen.getByText("缺少名称")).toBeInTheDocument();
  });

  it("继续修改打开插件工作室；试跑/打包发消息", () => {
    const onSendPrompt = vi.fn();
    const seen: unknown[] = [];
    const listener = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener(PLUGIN_STUDIO_EVENT, listener);
    render(<PluginDraftCard draft={draft()} onSendPrompt={onSendPrompt} />);
    fireEvent.click(screen.getByRole("button", { name: "继续修改" }));
    window.removeEventListener(PLUGIN_STUDIO_EVENT, listener);
    expect(seen).toEqual([{ draft: "/data/plugins/drafts/weekly" }]);
    fireEvent.click(screen.getByRole("button", { name: "试跑" }));
    fireEvent.click(screen.getByRole("button", { name: "打包" }));
    expect(onSendPrompt.mock.calls.map((c) => c[0])).toEqual([
      "用一个典型请求试跑插件草稿「weekly」（/data/plugins/drafts/weekly），告诉我效果。",
      "把插件草稿「weekly」（/data/plugins/drafts/weekly）打包成 zip。",
    ]);
  });
});
