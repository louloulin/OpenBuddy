import { describe, it, expect, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { PlaceholderPage } from "../PlaceholderPage";
import { useCapabilitiesStore } from "../../state/capabilities-store";

afterEach(() => useCapabilitiesStore.getState().apply(null));

describe("PlaceholderPage (FeatureRegistry routes, pii W0.2)", () => {
  it("an unknown view shows a plain notice, never 即将上线", () => {
    render(<PlaceholderPage label="某个未实现功能" />);
    expect(screen.getByText("某个未实现功能")).toBeInTheDocument();
    expect(screen.getByText("当前版本不提供这个功能")).toBeInTheDocument();
    expect(screen.queryByText(/即将上线/)).toBeNull();
  });

  it("renders a route only when the host serves its commands", async () => {
    useCapabilitiesStore.getState().apply(null);
    // 通知渠道 (W4.6) needs the host's channel commands: without them the entry stays dark.
    const { unmount } = render(<PlaceholderPage label="通知渠道" />);
    expect(screen.getByText("无法读取宿主能力")).toBeInTheDocument();
    unmount();
    useCapabilitiesStore.getState().apply({ protocolVersion: 1, platform: "desktop", commands: ["notify_channels_list"], events: [], features: [] });
    const { unmount: unmount2 } = render(<PlaceholderPage label="通知渠道" />);
    expect(await screen.findByRole("region", { name: "通知渠道" })).toBeInTheDocument();
    unmount2();
  });

  // ---- UI-4 诚实状态 ----
  it("缺宿主命令时列出缺的命令，而不是笼统提示", () => {
    useCapabilitiesStore.getState().apply({ protocolVersion: 1, platform: "desktop", commands: [], events: [], features: [] });
    render(<PlaceholderPage label="自动化" />);
    expect(screen.getByText("宿主未提供这个功能所需的命令")).toBeInTheDocument();
    expect(screen.getByText(/automations_snapshot/)).toBeInTheDocument();
  });

  it("离线入口给出登记的真实原因", () => {
    useCapabilitiesStore.getState().apply({ protocolVersion: 1, platform: "desktop", commands: [], events: [], features: [] });
    const { unmount } = render(<PlaceholderPage label="云存储" />);
    expect(screen.getByText(/云存储暂未开放/)).toBeInTheDocument();
    unmount();
    render(<PlaceholderPage label="助理" />);
    expect(screen.getByText(/常驻助理入口暂未开放/)).toBeInTheDocument();
    expect(screen.queryByText(/即将上线/)).toBeNull();
  });

  it("能力读取中与读取失败分开说明", () => {
    useCapabilitiesStore.setState({ status: "loading", commands: new Set(), events: new Set() });
    const { unmount } = render(<PlaceholderPage label="自动化" />);
    expect(screen.getByText("正在读取宿主能力…")).toBeInTheDocument();
    unmount();
    useCapabilitiesStore.getState().apply(null);
    render(<PlaceholderPage label="自动化" />);
    expect(screen.getByText("无法读取宿主能力")).toBeInTheDocument();
    expect(screen.getByText(/浏览器预览/)).toBeInTheDocument();
  });
});
