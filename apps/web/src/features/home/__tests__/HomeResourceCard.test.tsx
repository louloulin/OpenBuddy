import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const hostStats = vi.fn();
vi.mock("@openbuddy/client/api/host", async () => {
  const actual = await vi.importActual<typeof import("@openbuddy/client/api/host")>("@openbuddy/client/api/host");
  return { ...actual, hostStats: (...args: unknown[]) => hostStats(...args) };
});

import { HomeResourceCard } from "../HomeResourceCard";
import { useCapabilitiesStore } from "@/app/state/capabilities-store";
import type { HostStats } from "@openbuddy/client/api/host";

const sample: HostStats = {
  at: "2026-12-03T09:00:00.000Z",
  process: { rssMb: 320, heapUsedMb: 64, heapTotalMb: 128, externalMb: 8 },
  cpu: { count: 8, load1: 2.5, load5: 2, load15: 1.5 },
  system: { platform: "darwin", arch: "arm64", node: "24.0.0", uptimeSec: 7200 },
  disk: { path: "/data", freeMb: 20480, totalMb: 102400 },
};

function grant() {
  useCapabilitiesStore.getState().apply({
    protocolVersion: 1,
    platform: "desktop",
    commands: ["host_stats"],
    events: [],
    features: [],
  } as never);
}

describe("首页资源快照卡 (实验室, C5-11)", () => {
  beforeEach(() => {
    hostStats.mockReset();
    hostStats.mockResolvedValue(sample);
  });
  afterEach(() => {
    cleanup();
    useCapabilitiesStore.getState().apply(null);
  });

  it("stays hidden when the host cannot provide host_stats", () => {
    useCapabilitiesStore.getState().apply(null);
    const { container } = render(<HomeResourceCard />);
    expect(container.firstChild).toBeNull();
    expect(hostStats).not.toHaveBeenCalled();
  });

  it("shows memory, load and disk with a refresh action", async () => {
    grant();
    const user = userEvent.setup();
    render(<HomeResourceCard />);

    await waitFor(() => expect(screen.getByText("320 MB")).toBeTruthy());
    expect(screen.getByText("2.5")).toBeTruthy();
    expect(screen.getByText("20.0 GB")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "刷新资源快照" }));
    await waitFor(() => expect(hostStats).toHaveBeenCalledTimes(2));
  });

  it("opens the full resource monitor from 详情", async () => {
    grant();
    const listener = vi.fn();
    window.addEventListener("openbuddy:open-settings", listener);
    const user = userEvent.setup();
    render(<HomeResourceCard />);
    await waitFor(() => expect(screen.getByText("320 MB")).toBeTruthy());

    await user.click(screen.getByRole("button", { name: "打开资源监控设置" }));
    expect(listener).toHaveBeenCalled();
    const detail = (listener.mock.calls[0][0] as CustomEvent<{ section?: string }>).detail;
    expect(detail?.section).toBe("resource-monitor");
    window.removeEventListener("openbuddy:open-settings", listener);
  });
});
