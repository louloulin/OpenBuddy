import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { HomePage } from "../HomePage";
import { useAppsStore } from "@/features/apps";
import { useSessionsStore } from "@/features/sessions/state/sessions-store";

const appsList = vi.fn();
const appsSetCurrent = vi.fn();
vi.mock("@openbuddy/client/api/files", () => ({
  appsList: (...args: unknown[]) => appsList(...args),
  appsSetCurrent: (...args: unknown[]) => appsSetCurrent(...args),
}));

const base = {
  onSend: vi.fn(),
  streaming: false,
  apiReady: true,
  onOpenSettings: vi.fn(),
  onPlaceholder: vi.fn(),
};

describe("HomePage 跟随当前应用（UP-4）", () => {
  beforeEach(() => {
    useSessionsStore.setState({ independent: [], workspaceSessions: {} });
    // 没显式选过应用时，首页应默认落到已安装的第三方应用。
    useAppsStore.setState({ currentAppId: null, recentAppIds: [], recentAppAt: {} });
    appsSetCurrent.mockReset().mockResolvedValue({ appId: "upup", prompt: "" });
    appsList.mockReset().mockResolvedValue([
      { id: "openbuddy", name: "OpenBuddy", kind: "app", source: "builtin", tagline: "通用智能助手" },
      {
        id: "upup",
        name: "upup",
        kind: "app",
        source: "pi",
        packageSource: "/repo/upup",
        tagline: "证券智能投研助手",
        category: "finance",
        sceneList: [
          { id: "stock-deep-dive", name: "个股深研", group: "个股研究", prompt: "/invest 600519.SH" },
          { id: "company-analysis", name: "企业分析", group: "个股研究", prompt: "分析 <公司>" },
          { id: "multi-factor-screen", name: "多因子选股", group: "选股早报", prompt: "/screen" },
          { id: "morning-brief", name: "盘前早报", group: "选股早报", prompt: "生成今日 A 股盘前早报" },
          { id: "industry-analysis", name: "产业分析", group: "产业研究", prompt: "分析 <行业>" },
        ],
      },
    ]);
  });

  it("装了 upup 后首页标题与场景行换成应用自己的，而不是日常办公", async () => {
    render(<HomePage {...base} />);
    expect(await screen.findByText("upup · 证券智能投研助手")).toBeInTheDocument();
    expect(await screen.findByRole("tab", { name: "个股研究" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "选股早报" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "产业研究" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "日常办公" })).toBeNull();
    // 启动建议来自当前分组，而不是内置模板。
    expect(screen.getByText("个股深研")).toBeInTheDocument();
    expect(screen.getByText("企业分析")).toBeInTheDocument();
    expect(screen.queryByText("多因子选股")).toBeNull();
    expect(screen.queryByText("财报分析全流程")).toBeNull();
  });

  it("切换应用场景分组时，tab 选中态与启动建议一起切换", async () => {
    render(<HomePage {...base} />);
    await screen.findByRole("tab", { name: "个股研究" });

    fireEvent.click(screen.getByRole("tab", { name: "选股早报" }));
    expect(screen.getByRole("tab", { name: "选股早报" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "个股研究" })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByText("多因子选股")).toBeInTheDocument();
    expect(screen.getByText("盘前早报")).toBeInTheDocument();
    expect(screen.queryByText("个股深研")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "产业研究" }));
    expect(screen.getByText("产业分析")).toBeInTheDocument();
    expect(screen.queryByText("多因子选股")).toBeNull();
  });

  it("自动把已安装的第三方应用设为当前应用", async () => {
    render(<HomePage {...base} />);
    expect(await screen.findByText("upup · 证券智能投研助手")).toBeInTheDocument();
    expect(useAppsStore.getState().currentAppId).toBe("upup");
  });
});
