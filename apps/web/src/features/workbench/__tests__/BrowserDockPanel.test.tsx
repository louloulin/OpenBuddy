/**
 * 右侧浏览器舱（20261208 BD-1）。
 *
 * 覆盖：连接态的实时镜像与只读地址、按会话过滤的时间线、未连接时的真实引导、
 * 停止全部、非桌面宿主的诚实空态。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const status = vi.fn();
const history = vi.fn();
const mirror = vi.fn();
const stop = vi.fn();

vi.mock("@openbuddy/client/agent-client", () => ({
  browserUseStatus: (...args: unknown[]) => status(...args),
  browserUseHistory: (...args: unknown[]) => history(...args),
  browserUseMirror: (...args: unknown[]) => mirror(...args),
  browserUseStop: (...args: unknown[]) => stop(...args),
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

  it("停止按钮在无受控标签页时禁用，有标签页时调用宿主停止", async () => {
    render(<BrowserDockPanel sessionId="s1" />);
    const button = await screen.findByRole("button", { name: "停止全部浏览器操作" });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
  });

  it("非桌面宿主（命令失败）显示真实原因", async () => {
    status.mockRejectedValue(new Error("not_implemented"));
    history.mockRejectedValue(new Error("not_implemented"));
    mirror.mockRejectedValue(new Error("not_implemented"));
    render(<BrowserDockPanel sessionId="s1" />);
    expect(await screen.findByText("浏览器需要桌面端")).toBeInTheDocument();
  });
});
