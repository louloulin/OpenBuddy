import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const state = vi.hoisted(() => ({
  migration: undefined as unknown,
  calls: [] as unknown[][],
  exportResult: { ok: true, pluginId: "gh", path: "/tmp/gh.zip", bytes: 10, findings: [] } as unknown,
  save: "/tmp/gh.zip" as string | null,
}));

vi.mock("@openbuddy/client/agent-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@openbuddy/client/agent-client")>();
  return {
    ...actual,
    pluginsRetireLegacy: vi.fn(async () => { state.calls.push(["retire_legacy"]); return { migration: { done: true, legacyActive: false } }; }),
    pluginsRetryMigration: vi.fn(async () => { state.calls.push(["retry_migration"]); return { migration: { done: true, legacyActive: true } }; }),
    pluginsExport: vi.fn(async (pluginId: string, dest?: string) => { state.calls.push(["export", pluginId, dest]); return state.exportResult; }),
  };
});
vi.mock("@openbuddy/client/api/native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@openbuddy/client/api/native")>()),
  saveFileDialog: vi.fn(async () => state.save),
}));
vi.mock("../../../../shared/ui/AppDialog", () => ({ appConfirm: vi.fn(async () => true) }));

import { migrationOf } from "@openbuddy/client/agent-client";
import { PluginMigrationBanner } from "../PluginMigrationBanner";
import { PluginShareButton, shareBlockedReason } from "../PluginShareButton";
import type { PluginRow } from "../plugin-model";

beforeEach(() => { state.calls.length = 0; state.save = "/tmp/gh.zip"; });

describe("迁移状态 (B1-12)", () => {
  it("reads the migration field plugins_list attaches", () => {
    expect(migrationOf({ plugins: [], migration: { done: true, legacyActive: true } })).toEqual({ done: true, legacyActive: true });
    expect(migrationOf({ plugins: [] })).toBeUndefined();
  });

  it("offers 改用新加载方式 while legacy loaders still serve, and calls retire_legacy", async () => {
    const changed = vi.fn();
    const toast = vi.fn();
    render(<PluginMigrationBanner migration={{ done: true, legacyActive: true }} onChanged={changed} onToast={toast} />);
    expect(screen.getByText("仍在用旧的加载方式")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "改用新加载方式" }));
    await waitFor(() => expect(state.calls).toEqual([["retire_legacy"]]));
    await waitFor(() => expect(changed).toHaveBeenCalled());
    expect(toast).toHaveBeenCalledWith("已改用新加载方式");
  });

  it("shows the failure reason with 重试迁移", async () => {
    render(<PluginMigrationBanner migration={{ done: false, legacyActive: true, failure: { at: 1, step: "mcp", error: "mcp.json 损坏", backup: "/b" } }} onChanged={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent("迁移未完成：mcp.json 损坏");
    fireEvent.click(screen.getByRole("button", { name: "重试迁移" }));
    await waitFor(() => expect(state.calls).toEqual([["retry_migration"]]));
  });

  it("hides once retired or never migrated", () => {
    const { container, rerender } = render(<PluginMigrationBanner migration={{ done: true, legacyActive: false }} onChanged={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<PluginMigrationBanner migration={undefined} onChanged={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("分享 (B4-2)", () => {
  const plugin = (findings?: PluginRow["findings"]) => ({ name: "gh", id: "gh", enabled: true, findings } as PluginRow);

  it("disables sharing and says why when the gate scan blocks or has not run", () => {
    expect(shareBlockedReason(plugin([]))).toBeUndefined();
    expect(shareBlockedReason(plugin(undefined))).toBe("还没完成安全扫描，暂不能分享");
    render(<PluginShareButton plugin={plugin([{ file: "a.sh", line: 1, rule: "curl-pipe-sh", severity: "block" } as never])} />);
    expect(screen.getByRole("button", { name: "分享" })).toBeDisabled();
    expect(screen.getByText("安全扫描未通过，不能分享：curl-pipe-sh")).toBeInTheDocument();
  });

  it("exports to the chosen zip when the scan passed", async () => {
    const toast = vi.fn();
    render(<PluginShareButton plugin={plugin([{ file: "a", line: 1, rule: "note", severity: "warn" } as never])} onToast={toast} />);
    fireEvent.click(screen.getByRole("button", { name: "分享" }));
    await waitFor(() => expect(state.calls).toEqual([["export", "gh", "/tmp/gh.zip"]]));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("已导出到 /tmp/gh.zip"));
  });

  it("does nothing when the save dialog is cancelled", async () => {
    state.save = null;
    render(<PluginShareButton plugin={plugin([])} />);
    fireEvent.click(screen.getByRole("button", { name: "分享" }));
    await new Promise((r) => setTimeout(r, 10));
    expect(state.calls).toEqual([]);
  });
});
