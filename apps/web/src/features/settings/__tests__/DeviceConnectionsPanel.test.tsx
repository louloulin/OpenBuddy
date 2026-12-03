import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const hostStats = vi.fn();
const mobileDevicesList = vi.fn();
const mcpList = vi.fn();

vi.mock("@openbuddy/client/api/host", async () => {
  const actual = await vi.importActual<typeof import("@openbuddy/client/api/host")>("@openbuddy/client/api/host");
  return { ...actual, hostStats: (...args: unknown[]) => hostStats(...args) };
});
vi.mock("@openbuddy/client/api/native", () => ({
  mobileDevicesList: (...args: unknown[]) => mobileDevicesList(...args),
}));
vi.mock("@openbuddy/client/api/mcp", () => ({
  mcpList: (...args: unknown[]) => mcpList(...args),
}));

import {
  activeDevices,
  browserConnector,
  connectorStatus,
  DeviceConnectionsPanel,
} from "../sections/DeviceConnectionsPanel";
import { useCapabilitiesStore } from "@/app/state/capabilities-store";
import type { HostStats } from "@openbuddy/client/api/host";
import type { McpServerEntry } from "@openbuddy/protocol/dto";

const stats: HostStats = {
  at: "2026-12-03T10:00:00.000Z",
  process: { rssMb: 256, heapUsedMb: 64, heapTotalMb: 128, externalMb: 8 },
  cpu: { count: 8, load1: 1, load5: 1, load15: 1 },
  system: { platform: "darwin", arch: "arm64", node: "24.0.0", electron: "39.0.0", uptimeSec: 7200 },
  disk: { path: "/data", freeMb: 1024, totalMb: 4096 },
};

const devices = {
  configured: true,
  gatewayUrl: "https://gw.test",
  devices: [
    { id: "d1", name: "手机", platform: "ios", lastSeenAt: new Date().toISOString(), revokedAt: null },
    { id: "d2", name: "平板", platform: "android", lastSeenAt: null, revokedAt: "2026-01-01T00:00:00.000Z" },
  ],
};

const playwright: McpServerEntry = { name: "playwright", target: "npx @playwright/mcp", enabled: true, source: "user" };

function grant() {
  useCapabilitiesStore.getState().apply({
    protocolVersion: 1,
    platform: "desktop",
    commands: ["host_stats", "mobile_pair_start", "mobile_devices_list"],
    events: [],
    features: [],
  } as never);
}

describe("设置 · 设备连接 (20261202-buddy C5-8)", () => {
  beforeEach(() => {
    hostStats.mockReset().mockResolvedValue(stats);
    mobileDevicesList.mockReset().mockResolvedValue(devices);
    mcpList.mockReset().mockResolvedValue([playwright]);
  });
  afterEach(() => {
    cleanup();
    useCapabilitiesStore.getState().apply(null);
  });

  it("classifies browser connectors and live phones", () => {
    expect(browserConnector([{ name: "github", enabled: true }, playwright])).toBe(playwright);
    expect(browserConnector([{ name: "github", enabled: true }])).toBeUndefined();
    expect(connectorStatus(undefined).label).toBe("未配置");
    expect(connectorStatus({ ...playwright, enabled: false }).label).toBe("已停用");
    expect(connectorStatus({ ...playwright, untrusted: true }).label).toBe("待信任");
    expect(connectorStatus(playwright)).toEqual({ label: "已启用", tone: "success" });
    expect(activeDevices(devices as never)).toBe(1);
  });

  it("summarises this computer, phones and browser control", async () => {
    grant();
    render(<DeviceConnectionsPanel />);

    await waitFor(() => expect(screen.getByText(/darwin\/arm64/)).toBeTruthy());
    expect(screen.getByText("1 台可用")).toBeTruthy();
    expect(screen.getByText("已启用")).toBeTruthy();
    expect(screen.getByText(/已运行 2 小时/)).toBeTruthy();
    expect(screen.getByText("暂未开放")).toBeTruthy();
  });

  it("jumps to 手机接入 without opening a second settings window", async () => {
    grant();
    const listener = vi.fn();
    window.addEventListener("openbuddy:settings-section", listener);
    const user = userEvent.setup();
    render(<DeviceConnectionsPanel />);
    await waitFor(() => expect(screen.getByText("管理手机接入")).toBeTruthy());

    await user.click(screen.getByRole("button", { name: "管理手机接入" }));
    const detail = (listener.mock.calls[0][0] as CustomEvent<{ section?: string }>).detail;
    expect(detail?.section).toBe("mobile");
    window.removeEventListener("openbuddy:settings-section", listener);
  });

  it("is honest when the host does not serve phones", async () => {
    useCapabilitiesStore.getState().apply({
      protocolVersion: 1,
      platform: "desktop",
      commands: ["host_stats"],
      events: [],
      features: [],
    } as never);
    render(<DeviceConnectionsPanel />);
    await waitFor(() => expect(screen.getByText("当前宿主不支持手机接入")).toBeTruthy());
    expect(mobileDevicesList).not.toHaveBeenCalled();
  });
});
