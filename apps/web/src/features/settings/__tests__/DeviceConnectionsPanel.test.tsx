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
const computerUseStatus = vi.fn();
const computerUseSetEnabled = vi.fn();
const computerUseSetGrant = vi.fn();
const computerUseListApps = vi.fn();
const computerUseRequestAccess = vi.fn();

const browserUseStatus = vi.fn();
const browserUseSetEnabled = vi.fn();
const browserUseInstallHost = vi.fn();
const browserUseStop = vi.fn();

vi.mock("@openbuddy/client/api/native", () => ({
  mobileDevicesList: (...args: unknown[]) => mobileDevicesList(...args),
  browserUseStatus: (...args: unknown[]) => browserUseStatus(...args),
  browserUseSetEnabled: (...args: unknown[]) => browserUseSetEnabled(...args),
  browserUseInstallHost: (...args: unknown[]) => browserUseInstallHost(...args),
  browserUseStop: (...args: unknown[]) => browserUseStop(...args),
  computerUseStatus: (...args: unknown[]) => computerUseStatus(...args),
  computerUseSetEnabled: (...args: unknown[]) => computerUseSetEnabled(...args),
  computerUseSetGrant: (...args: unknown[]) => computerUseSetGrant(...args),
  computerUseListApps: (...args: unknown[]) => computerUseListApps(...args),
  computerUseRequestAccess: (...args: unknown[]) => computerUseRequestAccess(...args),
  computerUseStop: vi.fn(),
}));
vi.mock("@openbuddy/client/api/mcp", () => ({
  mcpList: (...args: unknown[]) => mcpList(...args),
}));

import {
  activeDevices,
  browserConnector,
  browserUseBadge,
  browserUseReason,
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
    commands: ["host_stats", "mobile_pair_start", "mobile_devices_list", "computer_use_status", "computer_use_set_enabled", "computer_use_set_grant", "computer_use_list_apps", "computer_use_request_access", "computer_use_stop", "browser_use_status", "browser_use_set_enabled", "browser_use_install_host", "browser_use_stop"],
    events: [],
    features: [],
  } as never);
}

describe("设置 · 设备连接 (20261202-buddy C5-8)", () => {
  beforeEach(() => {
    hostStats.mockReset().mockResolvedValue(stats);
    mobileDevicesList.mockReset().mockResolvedValue(devices);
    mcpList.mockReset().mockResolvedValue([playwright]);
    computerUseStatus.mockReset().mockResolvedValue({ enabled: false, available: false, reason: "binary_missing", platform: "darwin", grants: [], busy: false });
    computerUseSetEnabled.mockReset().mockResolvedValue({ enabled: true, available: false, reason: "accessibility_denied", platform: "darwin", grants: [], busy: false });
    computerUseSetGrant.mockReset().mockResolvedValue({ enabled: true, available: true, reason: null, platform: "darwin", grants: ["textedit"], busy: false });
    computerUseListApps.mockReset().mockResolvedValue([{ name: "TextEdit", bundleId: "com.apple.TextEdit", pid: 42, running: true }]);
    computerUseRequestAccess.mockReset().mockResolvedValue({ launched: true });
    browserUseStatus.mockReset().mockResolvedValue({
      enabled: true,
      connected: false,
      nativeHostInstalled: false,
      nativeHostCurrent: false,
      nativeHostManifest: "/tmp/com.openbuddy.chrome.json",
      extensionDirectory: "/tmp/browser-extension",
      shimPath: "/tmp/openbuddy-native-host.cjs",
      leasedTabs: 0,
    });
    browserUseSetEnabled.mockReset().mockResolvedValue({
      enabled: false,
      connected: false,
      nativeHostInstalled: false,
      nativeHostCurrent: false,
      nativeHostManifest: "/tmp/com.openbuddy.chrome.json",
      extensionDirectory: "/tmp/browser-extension",
      shimPath: "/tmp/openbuddy-native-host.cjs",
      leasedTabs: 0,
    });
    browserUseInstallHost.mockReset().mockResolvedValue({ manifestFile: "/tmp/com.openbuddy.chrome.json", launcherFile: "/tmp/host.sh" });
    browserUseStop.mockReset().mockResolvedValue({ stopped: true });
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
    expect(screen.getByText("未启用")).toBeTruthy();
    expect(screen.queryByText("暂未开放")).toBeNull();
  });

  it("enables computer use, then authorizes and revokes an application", async () => {
    grant();
    const user = userEvent.setup();
    render(<DeviceConnectionsPanel />);
    await waitFor(() => expect(screen.getByText("未启用")).toBeTruthy());

    await user.click(screen.getByRole("button", { name: "开启" }));
    expect(computerUseSetEnabled).toHaveBeenCalledWith(true);
    await waitFor(() => expect(screen.getByText("需要系统权限")).toBeTruthy());
    expect(screen.getByText("需要在「系统设置 › 隐私与安全性 › 辅助功能」中允许 OpenBuddy。")).toBeTruthy();

    // 授权向导返回后重新读一次状态；此时系统权限已授予。
    computerUseStatus.mockResolvedValue({ enabled: true, available: true, reason: null, platform: "darwin", grants: [], busy: false });
    await user.click(screen.getByRole("button", { name: "打开授权向导" }));
    expect(computerUseRequestAccess).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText("已启用 · 未授权应用")).toBeTruthy());

    await user.click(screen.getByRole("button", { name: "授权 TextEdit" }));
    expect(computerUseSetGrant).toHaveBeenCalledWith("TextEdit", true);
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销 TextEdit" })).toBeTruthy());
    await user.click(screen.getByRole("button", { name: "撤销 TextEdit" }));
    expect(computerUseSetGrant).toHaveBeenLastCalledWith("TextEdit", false);
  });

  it("shows the macOS screen recording restriction when desktop control is available", async () => {
    computerUseStatus.mockResolvedValue({ enabled: true, available: true, reason: null, platform: "darwin", grants: ["textedit"], busy: false, screenRecordingDenied: true });
    grant();
    render(<DeviceConnectionsPanel />);
    expect(await screen.findByText(/截图需要在.*屏幕录制/)).toBeTruthy();
    expect(screen.getByText("已启用 · 1 个应用")).toBeTruthy();
  });

  it("reports a permission guide launch failure", async () => {
    computerUseStatus.mockResolvedValue({ enabled: true, available: false, reason: "accessibility_denied", platform: "darwin", grants: [], busy: false });
    computerUseRequestAccess.mockResolvedValue({ launched: false, message: "无法启动原生权限向导" });
    grant();
    const user = userEvent.setup();
    render(<DeviceConnectionsPanel />);
    await user.click(await screen.findByRole("button", { name: "打开授权向导" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("无法启动原生权限向导");
  });

  it("reports the browser extension state honestly and can register the native host", async () => {
    grant();
    const user = userEvent.setup();
    render(<DeviceConnectionsPanel />);
    expect(await screen.findByText("扩展未连接")).toBeTruthy();
    expect(screen.getByText(/还没有在本机登记扩展宿主/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "登记本机宿主" }));
    expect(browserUseInstallHost).toHaveBeenCalled();
  });

  it("describes why the browser extension cannot be used", () => {
    expect(browserUseBadge(null)).toEqual({ label: "不可用", tone: "default" });
    expect(browserUseBadge({
      enabled: false, connected: false, nativeHostInstalled: true, nativeHostCurrent: true,
      nativeHostManifest: "/m", extensionDirectory: "/e", shimPath: "/s", leasedTabs: 0,
    })).toEqual({ label: "未启用", tone: "default" });
    expect(browserUseBadge({
      enabled: true, connected: true, nativeHostInstalled: true, nativeHostCurrent: true,
      nativeHostManifest: "/m", extensionDirectory: "/e", shimPath: "/s", leasedTabs: 2,
    })).toEqual({ label: "已连接 · 2 个标签页", tone: "success" });
    expect(browserUseReason(null)).toContain("不提供浏览器操控");
    expect(browserUseReason({
      enabled: true, connected: true, nativeHostInstalled: true, nativeHostCurrent: true,
      nativeHostManifest: "/m", extensionDirectory: "/e", shimPath: "/s", leasedTabs: 0,
    })).toContain("叠加层");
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
