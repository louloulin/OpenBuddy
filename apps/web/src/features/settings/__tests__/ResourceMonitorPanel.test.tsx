import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const hostStats = vi.fn();
const clipboardWriteText = vi.fn();

vi.mock("@openbuddy/client/api/host", async () => {
  const actual = await vi.importActual<typeof import("@openbuddy/client/api/host")>("@openbuddy/client/api/host");
  return { ...actual, hostStats: (...args: unknown[]) => hostStats(...args) };
});
vi.mock("@openbuddy/client/api/native", () => ({
  clipboardWriteText: (...args: unknown[]) => clipboardWriteText(...args),
}));

import { useCapabilitiesStore } from "@/app/state/capabilities-store";
import {
  clampPercent,
  diagnosticsText,
  formatMb,
  formatUptime,
  ResourceMonitorPanel,
} from "../sections/ResourceMonitorPanel";
import type { HostStats } from "@openbuddy/client/api/host";

const sample: HostStats = {
  at: "2026-12-03T08:00:00.000Z",
  process: { rssMb: 512.4, heapUsedMb: 128, heapTotalMb: 256, externalMb: 32 },
  cpu: { count: 8, load1: 1.5, load5: 1.2, load15: 1, model: "Test CPU" },
  system: { platform: "darwin", arch: "arm64", node: "24.0.0", electron: "38.0.0", uptimeSec: 180000 },
  disk: { path: "/data", freeMb: 51200, totalMb: 102400 },
};

function grantCapability() {
  useCapabilitiesStore.getState().apply({
    protocolVersion: 1,
    platform: "desktop",
    commands: ["host_stats"],
    events: [],
    features: [],
  } as never);
}

describe("资源监控 (20261202-buddy C5-11)", () => {
  beforeEach(() => {
    hostStats.mockReset();
    clipboardWriteText.mockReset();
  });
  afterEach(() => {
    cleanup();
    useCapabilitiesStore.getState().apply(null);
  });

  it("formats sizes, durations and percentages", () => {
    expect(formatMb(512.4)).toBe("512 MB");
    expect(formatMb(2048)).toBe("2.0 GB");
    expect(formatMb(Number.NaN)).toBe("—");
    expect(formatUptime(90)).toBe("1 分钟");
    expect(formatUptime(3 * 3600 + 5 * 60)).toBe("3 小时 5 分");
    expect(formatUptime(2 * 86400 + 3600)).toBe("2 天 1 小时");
    expect(clampPercent(-4)).toBe(0);
    expect(clampPercent(140)).toBe(100);
    expect(clampPercent(Number.NaN)).toBe(0);
  });

  it("explains that a browser preview has no host metrics", () => {
    useCapabilitiesStore.getState().apply(null);
    render(<ResourceMonitorPanel />);
    expect(screen.getByText("此环境不支持资源监控")).toBeTruthy();
    expect(hostStats).not.toHaveBeenCalled();
  });

  it("renders live memory, CPU, disk and uptime cards", async () => {
    grantCapability();
    hostStats.mockResolvedValue(sample);
    render(<ResourceMonitorPanel />);

    await waitFor(() => expect(screen.getByText("512 MB")).toBeTruthy());
    expect(screen.getByText("1.5")).toBeTruthy();
    expect(screen.getByText("50.0 GB")).toBeTruthy();
    expect(screen.getByText("2 天 2 小时")).toBeTruthy();
    expect(screen.getByText(/堆 128 MB \/ 256 MB/)).toBeTruthy();
    expect(screen.getAllByRole("progressbar")).toHaveLength(3);
    // Memory gauge = 128 / 256 = 50%.
    expect(screen.getByRole("progressbar", { name: "进程内存 使用率" }).getAttribute("aria-valuenow")).toBe("50");
  });

  it("refreshes on demand and copies a plain-text snapshot", async () => {
    grantCapability();
    hostStats.mockResolvedValue(sample);
    const user = userEvent.setup();
    render(<ResourceMonitorPanel />);
    await waitFor(() => expect(hostStats).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("button", { name: /刷新/ }));
    await waitFor(() => expect(hostStats).toHaveBeenCalledTimes(2));

    await user.click(screen.getByRole("button", { name: /复制诊断/ }));
    await waitFor(() => expect(clipboardWriteText).toHaveBeenCalledWith(diagnosticsText(sample)));
    expect(await screen.findByRole("button", { name: /已复制/ })).toBeTruthy();
  });

  it("shows an error with retry when the host sample fails", async () => {
    grantCapability();
    hostStats.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce(sample);
    const user = userEvent.setup();
    render(<ResourceMonitorPanel />);

    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("boom"));
    await user.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.getByText("512 MB")).toBeTruthy());
  });

  it("hides the disk card when the volume cannot be read", async () => {
    grantCapability();
    hostStats.mockResolvedValue({ ...sample, disk: null });
    render(<ResourceMonitorPanel />);
    await waitFor(() => expect(screen.getByText("512 MB")).toBeTruthy());
    expect(screen.queryByText("磁盘可用")).toBeNull();
  });
});
