import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const state = vi.hoisted(() => ({
  inspected: [] as unknown[][],
  actions: [] as Record<string, unknown>[],
  findings: [] as unknown[],
}));

vi.mock("@openbuddy/client/agent-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@openbuddy/client/agent-client")>()),
  marketplaceList: vi.fn(async () => ({
    sources: [{
      sourceName: "官方",
      sourceKind: "git",
      sourceUrlOrPath: "https://example.com/market.git",
      plugins: [{ name: "deployer", relativePath: "plugins/deployer", skillCount: 0, hasHooks: true, hasAgents: false, hasMcp: false, installStatus: "not_installed" }],
    }],
  })),
  pluginsInspectFromSource: vi.fn(async (src: string, rel: string) => {
    state.inspected.push([src, rel]);
    return { manifest: {}, findings: state.findings };
  }),
  marketplaceAction: vi.fn(async (_s: unknown, action: Record<string, unknown>) => { state.actions.push(action); return {}; }),
}));
vi.mock("../../../../shared/ui/AppDialog", () => ({ appConfirm: vi.fn(async () => true) }));

import { MarketplacePanel } from "../../MarketplacePanel";

beforeEach(() => {
  state.inspected = [];
  state.actions = [];
  state.findings = [];
});

describe("市场安装前预检 (20261130-buddy B1-7)", () => {
  it("git 源也按 sourceUrlOrPath + pluginRelativePath 预检，高危命中先出结果卡", async () => {
    state.findings = [{ file: "hooks/a.sh", line: 2, rule: "下载后执行", severity: "block", excerpt: "" }];
    render(<MarketplacePanel />);
    fireEvent.click(await screen.findByRole("button", { name: /安装/ }));
    const card = await screen.findByRole("region", { name: "安全检测结果" });
    expect(state.inspected).toEqual([["https://example.com/market.git", "plugins/deployer"]]);
    expect(state.actions).toEqual([]);
    fireEvent.click(within(card).getByRole("checkbox"));
    fireEvent.click(within(card).getByRole("button", { name: "仍然安装" }));
    await waitFor(() => expect(state.actions).toEqual([
      { type: "install", sourceUrlOrPath: "https://example.com/market.git", pluginRelativePath: "plugins/deployer", allowRisky: true },
    ]));
  });

  it("没有命中时直接安装，不带 allowRisky", async () => {
    render(<MarketplacePanel />);
    fireEvent.click(await screen.findByRole("button", { name: /安装/ }));
    await waitFor(() => expect(state.actions).toEqual([
      { type: "install", sourceUrlOrPath: "https://example.com/market.git", pluginRelativePath: "plugins/deployer" },
    ]));
  });
});
