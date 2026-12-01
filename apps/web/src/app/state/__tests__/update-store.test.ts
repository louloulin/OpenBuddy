import { beforeEach, describe, expect, it, vi } from "vitest";
import { isUpdateNoticeVisible, useUpdateStore, AUTO_CHECK_INTERVAL_MS } from "../update-store";

const { updateCheck } = vi.hoisted(() => ({ updateCheck: vi.fn() }));
vi.mock("@openbuddy/client/api/update", () => ({ updateCheck }));

const available = {
  status: "available" as const,
  currentVersion: "1.0.0",
  version: "1.2.0",
  channel: "stable" as const,
  download: { url: "https://example.com/OpenBuddy-1.2.0.dmg", sha256: "a".repeat(64), size: 123 },
};

const reset = () =>
  useUpdateStore.setState({
    status: "idle",
    result: undefined,
    error: undefined,
    channel: "stable",
    autoCheck: true,
    dismissedVersion: undefined,
    lastCheckedAt: undefined,
  });

beforeEach(() => {
  localStorage.clear();
  updateCheck.mockReset();
  reset();
});

describe("更新 store (A3)", () => {
  it("records an available result and exposes the notice", async () => {
    updateCheck.mockResolvedValue(available);
    const result = await useUpdateStore.getState().check();
    expect(result).toEqual(available);
    expect(useUpdateStore.getState().status).toBe("available");
    expect(useUpdateStore.getState().lastCheckedAt).toBeTypeOf("number");
    expect(isUpdateNoticeVisible(useUpdateStore.getState())).toBe(true);
  });

  it("deduplicates concurrent checks", async () => {
    let resolveCheck: (value: unknown) => void = () => {};
    updateCheck.mockImplementation(() => new Promise((resolve) => (resolveCheck = resolve)));
    const first = useUpdateStore.getState().check({ force: true });
    const second = useUpdateStore.getState().check({ force: true });
    expect(updateCheck).toHaveBeenCalledTimes(1);
    resolveCheck(available);
    await Promise.all([first, second]);
    expect(useUpdateStore.getState().status).toBe("available");
  });

  it("keeps errors inside the store instead of throwing", async () => {
    updateCheck.mockRejectedValue(new Error("update_feed_http_404"));
    await expect(useUpdateStore.getState().check()).resolves.toBeNull();
    expect(useUpdateStore.getState().status).toBe("error");
    expect(useUpdateStore.getState().error).toContain("update_feed_http_404");
  });

  it("throttles automatic checks but lets a forced check through", async () => {
    updateCheck.mockResolvedValue(available);
    await useUpdateStore.getState().check({ force: true });
    useUpdateStore.setState({ lastCheckedAt: Date.now() - 1000 });
    await useUpdateStore.getState().check();
    expect(updateCheck).toHaveBeenCalledTimes(1);

    useUpdateStore.setState({ lastCheckedAt: Date.now() - AUTO_CHECK_INTERVAL_MS - 1 });
    await useUpdateStore.getState().check();
    expect(updateCheck).toHaveBeenCalledTimes(2);
  });

  it("persists channel, auto-check and the dismissed version", () => {
    useUpdateStore.getState().setChannel("beta");
    useUpdateStore.getState().setAutoCheck(false);
    useUpdateStore.getState().dismiss("1.2.0");
    const saved = JSON.parse(localStorage.getItem("openbuddy.update")!);
    expect(saved).toMatchObject({ channel: "beta", autoCheck: false, dismissedVersion: "1.2.0" });
    expect(isUpdateNoticeVisible(useUpdateStore.getState())).toBe(false);
  });
});
