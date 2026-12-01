import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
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
          { id: "stock-deep-dive", name: "个股深研", group: "投研", prompt: "/invest 600519.SH" },
          { id: "morning-brief", name: "盘前早报", group: "投研", prompt: "生成今日 A 股盘前早报" },
        ],
      },
    ]);
  });

  it("装了 upup 后首页标题与场景行换成应用自己的，而不是日常办公", async () => {
    render(<HomePage {...base} />);
    expect(await screen.findByText("upup · 证券智能投研助手")).toBeInTheDocument();
    expect(await screen.findByRole("tab", { name: "投研" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "日常办公" })).toBeNull();
    // 启动建议来自应用场景，而不是内置模板。
    expect(screen.getByText("个股深研")).toBeInTheDocument();
    expect(screen.queryByText("财报分析全流程")).toBeNull();
  });

  it("自动把已安装的第三方应用设为当前应用", async () => {
    render(<HomePage {...base} />);
    expect(await screen.findByText("upup · 证券智能投研助手")).toBeInTheDocument();
    expect(useAppsStore.getState().currentAppId).toBe("upup");
  });
});
