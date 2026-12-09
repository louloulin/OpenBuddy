/**
 * 右侧电脑舱（20261208 BD-3）。
 *
 * 覆盖：就绪态显示最近一次截图与只读标注、停用态直接启用、忙态停止、
 * 未授权应用的引导、普通读取失败不误报桌面端、超过 40 步的截断文案。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const status = vi.fn();
const history = vi.fn();
const stop = vi.fn();
const setEnabled = vi.fn();

vi.mock("@openbuddy/client/agent-client", () => ({
  computerUseStatus: (...args: unknown[]) => status(...args),
  computerUseHistory: (...args: unknown[]) => history(...args),
  computerUseStop: (...args: unknown[]) => stop(...args),
  computerUseSetEnabled: (...args: unknown[]) => setEnabled(...args),
}));

import { ComputerDockPanel } from "../ComputerDockPanel";

const ready = {
  enabled: true,
  available: true,
  reason: null,
  platform: "darwin",
  grants: ["Safari"],
  busy: false,
};

const step = (over: Record<string, unknown> = {}) => ({
  at: Date.UTC(2026, 11, 8, 9, 30, 0),
  sessionId: "s1",
  command: "click",
  app: "Safari",
  ok: true,
  ...over,
});

const shot = "data:image/png;base64,aGVsbG8=";

describe("ComputerDockPanel（右侧电脑舱）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    status.mockResolvedValue(ready);
    history.mockResolvedValue([]);
    stop.mockResolvedValue({ stopped: true });
    setEnabled.mockResolvedValue(ready);
  });

  it("就绪时显示最近一次截图与只读标注", async () => {
    history.mockResolvedValue([
      step({ at: Date.UTC(2026, 11, 8, 9, 33, 0), command: "type", textLength: 12 }),
      step({ at: Date.UTC(2026, 11, 8, 9, 32, 0), command: "screenshot", app: "Safari", image: shot }),
      step({ at: Date.UTC(2026, 11, 8, 9, 31, 0), command: "screenshot", app: "Notes", image: shot }),
    ]);
    render(<ComputerDockPanel sessionId="s1" />);

    expect(await screen.findByText("就绪")).toBeInTheDocument();
    expect(await screen.findByRole("img", { name: "最近一次截图：Safari" })).toBeInTheDocument();
    expect(screen.getByText(/最近一次截图 · Safari/)).toBeInTheDocument();
    expect(screen.getByText("只读")).toBeInTheDocument();
    expect(screen.getByText("不做实时截图，避免每次轮询触发原生确认。")).toBeInTheDocument();
    expect(screen.getByText("每次操作需本机确认")).toBeInTheDocument();
    expect(status).toHaveBeenCalled();
    expect(history).toHaveBeenCalledWith("s1");
  });

  it("停用态给出直接启用入口", async () => {
    status.mockResolvedValue({ ...ready, enabled: false, available: false, grants: [] });
    render(<ComputerDockPanel sessionId="s1" />);

    expect(await screen.findByText("电脑操控已停用")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "启用电脑操控" }));
    await waitFor(() => expect(setEnabled).toHaveBeenCalledWith(true));
  });

  it("忙态停止按钮可用并调用停止命令", async () => {
    status.mockResolvedValue({ ...ready, busy: true });
    history.mockResolvedValue([step()]);
    render(<ComputerDockPanel sessionId="s1" />);

    const button = await screen.findByRole("button", { name: "停止当前电脑操作" });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => expect(stop).toHaveBeenCalled());
  });

  it("就绪时说明每次操作需本机确认（不再要求逐应用授权）", async () => {
    status.mockResolvedValue({ ...ready, grants: [] });
    render(<ComputerDockPanel sessionId="s1" />);

    expect(await screen.findByText("就绪")).toBeInTheDocument();
    expect(screen.getByText("每次操作需本机确认")).toBeInTheDocument();
    expect(screen.queryByText("待授权应用")).toBeNull();
    expect(screen.queryByText("还没有授权的应用")).toBeNull();
  });

  it("有历史但没有截图时，舞台说明最近一次操作而不是「等待模型」", async () => {
    history.mockResolvedValue([
      step({ command: "snapshot", app: "计算器", ok: false, error: "Screen Recording permission not granted" }),
    ]);
    render(<ComputerDockPanel sessionId="s1" />);

    expect(await screen.findByText("最近一次操作没有截图")).toBeInTheDocument();
    expect(screen.getByText(/Screen Recording permission not granted/)).toBeInTheDocument();
    expect(screen.queryByText("等待模型操作应用")).toBeNull();
  });

  it("截图成功但图像被省略时说明原因，而不是说没有截图", async () => {
    history.mockResolvedValue([step({ command: "screenshot", app: "Safari", ok: true, imageOmitted: true })]);
    render(<ComputerDockPanel sessionId="s1" />);

    expect(await screen.findByText("最近一次截图未附带图像")).toBeInTheDocument();
    expect(screen.getByText(/图像过大/)).toBeInTheDocument();
    expect(screen.getByText("截图已省略")).toBeInTheDocument();
    expect(screen.queryByText("最近一次操作没有截图")).toBeNull();
  });

  it("普通读取失败提示重试，不误报需要桌面端", async () => {
    status.mockRejectedValue(new Error("ipc timeout"));
    render(<ComputerDockPanel sessionId="s1" />);

    expect(await screen.findByText("读取失败，正在自动重试")).toBeInTheDocument();
    expect(screen.queryByText("电脑操控需要桌面端")).toBeNull();
  });

  it("已启用但后端不可用时如实给出原因，不冒充等待模型", async () => {
    status.mockResolvedValue({ ...ready, enabled: true, available: false, grants: [], reason: "binary_missing" });
    render(<ComputerDockPanel sessionId="s1" />);

    expect(await screen.findByText("不可用")).toBeInTheDocument();
    expect(screen.getByText("电脑操控不可用")).toBeInTheDocument();
    expect(screen.getByText(/没有找到随包的电脑操控组件/)).toBeInTheDocument();
    expect(screen.queryByText("等待模型操作应用")).toBeNull();
  });

  it("超过 40 步时显示「显示数 / 总数」", async () => {
    history.mockResolvedValue(Array.from({ length: 50 }, (_, i) => step({ at: Date.UTC(2026, 11, 8, 9, 0, i), command: `cmd-${i}` })));
    render(<ComputerDockPanel sessionId="s1" />);

    expect(await screen.findByText("40 / 50 步")).toBeInTheDocument();
  });
});
