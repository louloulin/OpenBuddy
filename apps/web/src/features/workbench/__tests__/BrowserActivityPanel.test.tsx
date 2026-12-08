/**
 * 浏览器活动时间线（20261206 UI-2）。
 *
 * 覆盖：状态胶囊、统计条、时间线（填写只显示长度）、截图缩略图、失败原因、
 * 扩展未连接 / 非桌面宿主的诚实空态、停止全部。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const STEP = (over: Record<string, unknown> = {}) => ({
  at: Date.UTC(2026, 11, 7, 10, 0, 0),
  sessionId: "s1",
  command: "act",
  action: "click",
  tabId: 42,
  url: "https://example.com/p",
  title: "示例页",
  ok: true,
  ...over,
});

const status = vi.fn(async (): Promise<{ enabled: boolean; connected: boolean; extensionVersion?: string; leasedTabs: number }> => ({
  enabled: true,
  connected: true,
  extensionVersion: "1.4.0",
  leasedTabs: 1,
}));
const history = vi.fn(async () => [] as unknown[]);
const stop = vi.fn(async () => ({ stopped: true }));
const mirror = vi.fn(async (): Promise<Record<string, unknown>> => ({ available: false, reason: "没有受控标签页。" }));

vi.mock("@openbuddy/client/agent-client", () => ({
  browserUseStatus: () => status(),
  browserUseHistory: () => history(),
  browserUseStop: () => stop(),
  browserUseMirror: () => mirror(),
}));

import { BrowserActivityPanel } from "../BrowserActivityPanel";

describe("BrowserActivityPanel（浏览器执行历史）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    status.mockResolvedValue({ enabled: true, connected: true, extensionVersion: "1.4.0", leasedTabs: 1 });
    history.mockResolvedValue([]);
    stop.mockResolvedValue({ stopped: true });
    mirror.mockResolvedValue({ available: false, reason: "没有受控标签页。" });
  });

  it("已连接但没有记录时如实说明", async () => {
    render(<BrowserActivityPanel />);
    expect(await screen.findByText("还没有浏览器操作记录")).toBeInTheDocument();
    expect(screen.getByText("扩展已连接")).toBeInTheDocument();
    expect(screen.getByText("扩展 1.4.0")).toBeInTheDocument();
  });

  it("扩展未连接时说清楚原因与下一步", async () => {
    status.mockResolvedValue({ enabled: true, connected: false, extensionVersion: undefined, leasedTabs: 0 });
    render(<BrowserActivityPanel />);
    expect(await screen.findByText("浏览器扩展未连接")).toBeInTheDocument();
    expect(screen.getByText(/设置 → 设备连接/)).toBeInTheDocument();
  });

  it("时间线展示动作、仅记填写长度、截图缩略图与失败原因", async () => {
    history.mockResolvedValue([
      STEP({
        command: "act",
        action: "fill",
        textLength: 12,
        at: Date.UTC(2026, 11, 7, 10, 0, 3),
      }),
      STEP({
        command: "screenshot",
        action: undefined,
        image: "data:image/png;base64,aGVsbG8=",
        at: Date.UTC(2026, 11, 7, 10, 0, 2),
      }),
      STEP({
        command: "act",
        action: "click",
        ok: false,
        error: "引用已失效（页面可能已变化）",
        at: Date.UTC(2026, 11, 7, 10, 0, 1),
      }),
      STEP({ command: "navigate", action: undefined }),
    ]);
    const { container } = render(<BrowserActivityPanel />);
    expect(await screen.findByText("填写内容 12 字（不保留原文）")).toBeInTheDocument();
    expect(screen.getByText("fill")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "截图缩略图" })).toBeInTheDocument();
    expect(screen.getByText("引用已失效（页面可能已变化）")).toBeInTheDocument();
    expect(screen.getAllByText("失败").length).toBeGreaterThan(0);
    expect(screen.getByText("navigate")).toBeInTheDocument();
    // 统计条：4 步 / 1 失败 / 1 截图。
    expect(
      Array.from(container.querySelectorAll(".browser-activity__stat-value")).map((el) => el.textContent),
    ).toEqual(["4", "1", "1"]);
  });

  it("有受控标签页时显示实时镜像与只读地址", async () => {
    status.mockResolvedValue({ enabled: true, connected: true, extensionVersion: "1.4.0", leasedTabs: 1 });
    mirror.mockResolvedValue({
      available: true,
      tabId: 42,
      url: "https://example.com/p",
      title: "示例页",
      image: "data:image/png;base64,aGVsbG8=",
      at: Date.now(),
    });
    render(<BrowserActivityPanel />);
    expect(await screen.findByRole("img", { name: "实时镜像" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "当前受控标签页地址" })).toHaveValue("https://example.com/p");
    expect(screen.getByText(/地址只读/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "复制" })).toBeInTheDocument();
  });

  it("非桌面宿主显示不可用，而不是空时间线", async () => {
    status.mockRejectedValue(new Error("not_implemented"));
    render(<BrowserActivityPanel />);
    expect(await screen.findByText("浏览器活动需要桌面端")).toBeInTheDocument();
    expect(screen.queryByText("还没有浏览器操作记录")).toBeNull();
  });

  it("停止全部调用宿主；没有受控标签页时禁用", async () => {
    status.mockResolvedValue({ enabled: true, connected: true, extensionVersion: undefined, leasedTabs: 0 });
    const { unmount } = render(<BrowserActivityPanel />);
    const disabled = await screen.findByRole("button", { name: "停止全部" });
    expect(disabled).toBeDisabled();
    unmount();

    status.mockResolvedValue({ enabled: true, connected: true, extensionVersion: undefined, leasedTabs: 2 });
    render(<BrowserActivityPanel />);
    const button = await screen.findByRole("button", { name: "停止全部" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(stop).toHaveBeenCalled());
  });
});
