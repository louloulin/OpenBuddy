/**
 * 右侧浏览器舱（20261208 BD-1）。
 *
 * 覆盖：连接态的实时镜像与只读地址、按会话过滤的时间线、未连接时的真实引导、
 * 按会话停止、停用态入口、读取失败不误报桌面端、非桌面宿主的诚实空态。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const status = vi.fn();
const history = vi.fn();
const mirror = vi.fn();
const stop = vi.fn();
const setEnabled = vi.fn();

vi.mock("@openbuddy/client/agent-client", () => ({
  browserUseStatus: (...args: unknown[]) => status(...args),
  browserUseHistory: (...args: unknown[]) => history(...args),
  browserUseMirror: (...args: unknown[]) => mirror(...args),
  browserUseStop: (...args: unknown[]) => stop(...args),
  browserUseSetEnabled: (...args: unknown[]) => setEnabled(...args),
}));
vi.mock("@openbuddy/client", () => ({ invoke: vi.fn(async () => undefined) }));

import { BrowserDockPanel } from "../BrowserDockPanel";

const connected = {
  enabled: true,
  connected: true,
  extensionVersion: "1.4.0",
  nativeHostInstalled: true,
  nativeHostCurrent: true,
  nativeHostManifest: "/tmp/manifest.json",
  extensionDirectory: "/tmp/ext",
  shimPath: "/tmp/shim.cjs",
  leasedTabs: 1,
};

const step = (over: Record<string, unknown> = {}) => ({
  at: Date.UTC(2026, 11, 8, 9, 30, 0),
  sessionId: "s1",
  command: "act",
  action: "click",
  tabId: 42,
  url: "https://example.com/report",
  title: "券商研报",
  ok: true,
  ...over,
});

describe("BrowserDockPanel（右侧浏览器舱）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    status.mockResolvedValue(connected);
    history.mockResolvedValue([]);
    mirror.mockResolvedValue({ available: false, reason: "没有受控标签页。" });
    stop.mockResolvedValue({ stopped: true });
    setEnabled.mockResolvedValue(connected);
  });

  it("连接时显示实时镜像、只读地址与当前会话时间线", async () => {
    mirror.mockResolvedValue({
      available: true,
      tabId: 42,
      url: "https://example.com/report",
      title: "券商研报",
      image: "data:image/png;base64,aGVsbG8=",
    });
    history.mockResolvedValue([
      step({ sessionId: "s1", title: "券商研报" }),
      step({ sessionId: "s2", title: "别的任务", command: "navigate" }),
    ]);
    render(<BrowserDockPanel sessionId="s1" />);

    expect(await screen.findByText("扩展已连接")).toBeInTheDocument();
    expect(await screen.findByRole("img", { name: "券商研报" })).toBeInTheDocument();
    const address = screen.getByRole("textbox", { name: "当前受控标签页地址" }) as HTMLInputElement;
    expect(address.value).toBe("https://example.com/report");
    expect(address.readOnly).toBe(true);
    // 时间线只含本会话，另一个任务的记录不串台。
    expect(screen.getByText("券商研报")).toBeInTheDocument();
    expect(screen.queryByText("别的任务")).toBeNull();
    expect(screen.getByText("1 步")).toBeInTheDocument();
    // 状态与计数按会话读取。
    expect(status).toHaveBeenCalledWith("s1");
    expect(mirror).toHaveBeenCalledWith("s1");
  });

  it("未连接时如实给出下一步，不显示镜像或假步骤", async () => {
    status.mockResolvedValue({ ...connected, connected: false, leasedTabs: 0, extensionVersion: undefined });
    mirror.mockResolvedValue({ available: false, reason: "浏览器扩展未连接。" });
    render(<BrowserDockPanel sessionId="s1" />);

    expect(await screen.findByText("浏览器扩展未连接")).toBeInTheDocument();
    expect(screen.getByText(/设置 → 设备连接/)).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("暂无")).toBeInTheDocument();
  });

  it("本会话没有租约时不回退显示别的会话画面", async () => {
    status.mockResolvedValue({ ...connected, leasedTabs: 0 });
    mirror.mockResolvedValue({ available: false, reason: "本会话还没有受控标签页。" });
    render(<BrowserDockPanel sessionId="s1" />);

    expect(await screen.findByText("本会话还没有受控标签页。")).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByRole("button", { name: "停止本会话的浏览器操作" })).toBeDisabled();
  });

  it("有本会话标签页时调用按会话停止", async () => {
    render(<BrowserDockPanel sessionId="s1" />);
    const button = await screen.findByRole("button", { name: "停止本会话的浏览器操作" });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => expect(stop).toHaveBeenCalledWith("s1"));
  });

  it("停用态给出直接启用入口", async () => {
    status.mockResolvedValue({ ...connected, enabled: false, connected: false, leasedTabs: 0 });
    mirror.mockResolvedValue({ available: false });
    render(<BrowserDockPanel sessionId="s1" />);

    expect(await screen.findByText("浏览器操控已停用")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "启用浏览器操控" }));
    await waitFor(() => expect(setEnabled).toHaveBeenCalledWith(true));
  });

  it("普通读取失败提示重试，不误报需要桌面端", async () => {
    status.mockRejectedValue(new Error("ipc timeout"));
    render(<BrowserDockPanel sessionId="s1" />);

    expect(await screen.findByText("读取失败，正在自动重试")).toBeInTheDocument();
    expect(screen.queryByText("浏览器需要桌面端")).toBeNull();
  });

  it("超过 40 步时显示「显示数 / 总数」", async () => {
    history.mockResolvedValue(Array.from({ length: 50 }, (_, i) => step({ sessionId: "s1", title: `步骤 ${i}` })));
    render(<BrowserDockPanel sessionId="s1" />);

    expect(await screen.findByText("40 / 50 步")).toBeInTheDocument();
  });

  it("非桌面宿主（命令失败）显示真实原因", async () => {
    status.mockRejectedValue(new Error("not_implemented"));
    history.mockRejectedValue(new Error("not_implemented"));
    mirror.mockRejectedValue(new Error("not_implemented"));
    render(<BrowserDockPanel sessionId="s1" />);
    expect(await screen.findByText("浏览器需要桌面端")).toBeInTheDocument();
  });

  it("多个受控标签页时提供切换条并按选中标签取图", async () => {
    mirror.mockImplementation(async (_sessionId?: string, tabId?: number) => ({
      available: true,
      tabId: tabId ?? 42,
      url: tabId === 77 ? "https://example.com/side" : "https://example.com/report",
      title: tabId === 77 ? "参考资料" : "券商研报",
      image: "data:image/png;base64,aGVsbG8=",
      tabs: [
        { tabId: 42, title: "券商研报", url: "https://example.com/report" },
        { tabId: 77, title: "参考资料", url: "https://example.com/side" },
      ],
    }));
    render(<BrowserDockPanel sessionId="s1" />);

    const first = await screen.findByRole("button", { name: "券商研报" });
    const second = await screen.findByRole("button", { name: "参考资料" });
    // 未显式选择时，镜像当前标签（最近租约）即选中项。
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(second).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(second);
    // 点击后立即以第二个 tabId 重新取图。
    await waitFor(() => expect(mirror).toHaveBeenLastCalledWith("s1", 77));
    await waitFor(() => expect(screen.getByRole("button", { name: "参考资料" })).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByRole("button", { name: "券商研报" })).toHaveAttribute("aria-pressed", "false");
  });
});
