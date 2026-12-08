import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const PROFILE_ID = "12345678-1234-1234-1234-123456789012";

let backendState: never;

const browserUseBackends = vi.fn();
const browserUseSetPolicy = vi.fn();
const browserUseProfilesCreate = vi.fn();
const browserUseProfilesRename = vi.fn();
const browserUseProfilesDelete = vi.fn();
const browserUseManagedLaunch = vi.fn();
const browserUseManagedStop = vi.fn();

vi.mock("@openbuddy/client/api/native", () => ({
  browserUseBackends: (...args: unknown[]) => browserUseBackends(...args),
  browserUseSetPolicy: (...args: unknown[]) => browserUseSetPolicy(...args),
  browserUseProfilesCreate: (...args: unknown[]) => browserUseProfilesCreate(...args),
  browserUseProfilesRename: (...args: unknown[]) => browserUseProfilesRename(...args),
  browserUseProfilesDelete: (...args: unknown[]) => browserUseProfilesDelete(...args),
  browserUseManagedLaunch: (...args: unknown[]) => browserUseManagedLaunch(...args),
  browserUseManagedStop: (...args: unknown[]) => browserUseManagedStop(...args),
}));

import {
  BrowserBackendSection,
  managedChromeBadge,
  managedChromeReason,
  policyLabel,
} from "../sections/BrowserBackendSection";
import { useCapabilitiesStore } from "@/app/state/capabilities-store";

function grant() {
  useCapabilitiesStore.getState().apply({
    protocolVersion: 1,
    platform: "desktop",
    commands: [
      "browser_use_backends",
      "browser_use_set_policy",
      "browser_use_profiles_list",
      "browser_use_profiles_create",
      "browser_use_profiles_rename",
      "browser_use_profiles_delete",
      "browser_use_managed_launch",
      "browser_use_managed_stop",
    ],
    events: [],
    features: [],
  } as never);
}

const installedState = () => ({
  policy: "required" as const,
  status: {
    extension: { available: false, reason: "extension_not_connected" },
    managed: { available: true, installed: true, running: false, profileId: PROFILE_ID },
  },
  profiles: [{ id: PROFILE_ID, label: "工作", running: false }],
});

describe("设置 · 执行后端 (20261207 BR-3 / BR-5)", () => {
  beforeEach(() => {
    backendState = installedState() as never;
    browserUseBackends.mockReset().mockImplementation(async () => backendState);
    browserUseSetPolicy.mockReset().mockImplementation(async (policy: string) => {
      backendState = { ...(backendState as object), policy } as never;
      return backendState;
    });
    browserUseProfilesCreate.mockReset().mockImplementation(async (name: string) => {
      const created = { id: "p-new", label: name, running: false };
      backendState = { ...(backendState as object), profiles: [created] } as never;
      return created;
    });
    browserUseProfilesRename.mockReset().mockResolvedValue({ id: PROFILE_ID, label: "改名", running: false });
    browserUseProfilesDelete.mockReset().mockResolvedValue({ removed: true });
    browserUseManagedLaunch.mockReset().mockImplementation(async () => {
      const state = backendState as unknown as ReturnType<typeof installedState>;
      backendState = {
        ...state,
        status: { ...state.status, managed: { ...state.status.managed, running: true } },
      } as never;
      return backendState;
    });
    browserUseManagedStop.mockReset().mockImplementation(async () => {
      const state = backendState as unknown as ReturnType<typeof installedState>;
      backendState = {
        ...state,
        status: { ...state.status, managed: { ...state.status.managed, running: false } },
      } as never;
      return backendState;
    });
  });

  afterEach(() => {
    cleanup();
    useCapabilitiesStore.getState().apply(null);
  });

  it("is honest when the host has no managed backend", async () => {
    render(<BrowserBackendSection />);
    expect(await screen.findByText(/当前宿主不提供受管浏览器后端/)).toBeTruthy();
    expect(browserUseBackends).not.toHaveBeenCalled();
  });

  it("defaults to the required policy and switches to a chosen one", async () => {
    grant();
    const user = userEvent.setup();
    render(<BrowserBackendSection />);

    const required = await screen.findByRole("radio", { name: /必需/ });
    expect(required).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: /允许 CDP/ })).toHaveAttribute("aria-checked", "false");

    await user.click(screen.getByRole("radio", { name: /优先/ }));
    expect(browserUseSetPolicy).toHaveBeenCalledWith("preferred");
    await waitFor(() => expect(screen.getByRole("radio", { name: /优先/ })).toHaveAttribute("aria-checked", "true"));
  });

  it("reports a real reason when Chrome is not installed", async () => {
    backendState = {
      policy: "required",
      status: {
        extension: { available: false },
        managed: { available: false, installed: false, running: false, reason: "chrome_not_found" },
      },
      profiles: [],
    } as never;
    grant();
    render(<BrowserBackendSection />);
    expect(await screen.findByText("未安装 Chrome")).toBeTruthy();
    expect(screen.getByText(/没有在本机找到 Chrome/)).toBeTruthy();
    expect(screen.getByText(/chrome_not_found/)).toBeTruthy();
  });

  it("creates a managed profile and launches then stops it", async () => {
    backendState = {
      policy: "required",
      status: {
        extension: { available: false },
        managed: { available: true, installed: true, running: false, profileId: PROFILE_ID },
      },
      profiles: [],
    } as never;
    grant();
    const user = userEvent.setup();
    render(<BrowserBackendSection />);

    const nameInput = await screen.findByLabelText("档案名称");
    await user.type(nameInput, "工作");
    await user.click(screen.getByRole("button", { name: "新建" }));
    expect(browserUseProfilesCreate).toHaveBeenCalledWith("工作");
    await waitFor(() => expect(screen.getByRole("option", { name: /工作/ })).toBeTruthy());

    await user.click(screen.getByRole("button", { name: "启动" }));
    expect(browserUseManagedLaunch).toHaveBeenCalledWith({ profileId: "p-new", headless: false });
    await waitFor(() => expect(screen.getByRole("button", { name: "停止" })).not.toBeDisabled());

    await user.click(screen.getByRole("button", { name: "停止" }));
    expect(browserUseManagedStop).toHaveBeenCalledWith("p-new");
  });

  it("requires confirmation before deleting a profile", async () => {
    grant();
    const user = userEvent.setup();
    render(<BrowserBackendSection />);

    await user.click(await screen.findByRole("button", { name: "删除" }));
    expect(browserUseProfilesDelete).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    expect(browserUseProfilesDelete).toHaveBeenCalledWith(PROFILE_ID);
  });

  it("describes policy and managed state without guessing", () => {
    expect(policyLabel("required")).toContain("必需");
    expect(policyLabel("preferred")).toContain("优先");
    expect(policyLabel("allow-cdp")).toContain("CDP");
    expect(policyLabel(undefined)).toContain("必需");
    expect(managedChromeBadge(null)).toEqual({ label: "不可用", tone: "default" });
    expect(managedChromeBadge({ available: false, installed: false, running: false })).toEqual({ label: "未安装 Chrome", tone: "warning" });
    expect(managedChromeBadge({ available: true, installed: true, running: false })).toEqual({ label: "未启动", tone: "default" });
    expect(managedChromeBadge({ available: true, installed: true, running: true })).toEqual({ label: "运行中", tone: "success" });
    expect(managedChromeReason(null)).toContain("不提供");
    expect(managedChromeReason({ available: false, installed: false, running: false, reason: "x" })).toContain("(x)");
  });
});
