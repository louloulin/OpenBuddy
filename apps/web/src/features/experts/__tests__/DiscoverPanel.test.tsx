import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DiscoverFeed } from "@openbuddy/protocol/discover";

const discoverFeed = vi.fn();
const mcpExposeGet = vi.fn();
const mcpExposeSet = vi.fn();
vi.mock("@openbuddy/client/api/discover", () => ({
  discoverFeed: (...args: unknown[]) => discoverFeed(...args),
  mcpExposeGet: (...args: unknown[]) => mcpExposeGet(...args),
  mcpExposeSet: (...args: unknown[]) => mcpExposeSet(...args),
}));
vi.mock("@openbuddy/client/agent-client", () => ({
  agentsList: async () => [],
  mcpList: async () => [],
  skillsList: async () => [],
}));

const feed: DiscoverFeed = {
  weekly: {
    from: "2026-11-24",
    to: "2026-11-30",
    turns: 12,
    feedbackUp: 5,
    feedbackDown: 1,
    topSkills: [{ id: "weekly-report", count: 4 }],
    topPlugins: [{ id: "demo", count: 3 }],
    topExperts: [],
    implicit: { regenerate: 2 },
    highlights: [{ kind: "lesson", title: "先跑 typecheck" }],
  },
  featured: [{ id: "weekly-report", title: "周报生成", description: "汇总本周", prompt: "帮我写周报" }],
  frequent: [{ id: "weekly-report", kind: "skill", count: 4 }],
};

describe("发现页 (B4-4)", () => {
  beforeEach(() => {
    discoverFeed.mockReset().mockResolvedValue(feed);
    mcpExposeGet.mockReset().mockResolvedValue({ enabled: false, tools: [] });
    mcpExposeSet.mockReset().mockResolvedValue({ enabled: true, tools: [] });
  });

  it("有数据时首卡是进化周报，并展示精选与本机常用", async () => {
    const { DiscoverPanel } = await import("../DiscoverPanel");
    render(<DiscoverPanel onLaunch={vi.fn()} onToast={vi.fn()} />);
    const weekly = await screen.findByRole("article", { name: "进化周报" });
    expect(weekly.textContent).toContain("对话 12 次");
    expect(weekly.textContent).toContain("先跑 typecheck");
    const featured = screen.getByRole("region", { name: "精选工作流" });
    // 周报在精选之前。
    expect(weekly.compareDocumentPosition(featured) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("region", { name: "本机最常用的做法" }).textContent).toContain("weekly-report");
  });

  it("没有周报数据时不显示周报卡，精选仍可用", async () => {
    discoverFeed.mockResolvedValue({ featured: feed.featured, frequent: [] });
    const { DiscoverPanel } = await import("../DiscoverPanel");
    const onLaunch = vi.fn();
    render(<DiscoverPanel onLaunch={onLaunch} onToast={vi.fn()} />);
    expect(await screen.findByRole("region", { name: "精选工作流" })).toBeTruthy();
    expect(screen.queryByRole("article", { name: "进化周报" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /周报生成/ }));
    expect(onLaunch).toHaveBeenCalledWith("帮我写周报");
  });

  it("MCP 反向暴露默认关闭，开启后展示外部客户端的启动命令", async () => {
    mcpExposeSet.mockResolvedValue({ enabled: true, tools: ["openbuddy_demo__greet"], launch: { command: "node", args: ["/x/server.mjs"], env: { ELECTRON_RUN_AS_NODE: "1" } } });
    const { DiscoverPanel } = await import("../DiscoverPanel");
    render(<DiscoverPanel onLaunch={vi.fn()} onToast={vi.fn()} />);
    const section = await screen.findByRole("region", { name: "外部智能体接入" });
    expect(section.textContent).toContain("默认关闭");
    fireEvent.click(screen.getByRole("button", { name: "开启" }));
    await waitFor(() => expect(mcpExposeSet).toHaveBeenCalledWith(true));
    await waitFor(() => expect(screen.getByRole("region", { name: "外部智能体接入" }).textContent).toContain("/x/server.mjs"));
  });
});
