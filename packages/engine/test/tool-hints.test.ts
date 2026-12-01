// @vitest-environment node
// 工具注解进权限 (20261130-buddy B1-9 §7.1.5): readOnlyHint 只读免询问（auto 模式，与内置只读工具同等），
// destructiveHint 必询问（允许规则 / 本会话允许 / 完全访问模式都不放行；拒绝规则与自动化完全访问照常）。
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSettings } from "@openbuddy/services/settings/settings";
import { Permissions } from "../src/permissions/permissions.js";
import { clearToolHints, recordToolHints, toolHint } from "../src/permissions/tool-hints.js";
import { toolHintsExtension } from "../src/plugins/runtime-extension.js";

const dirs: string[] = [];
afterEach(() => {
  clearToolHints();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const secure = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() };

function gate(permissionMode: "ask" | "auto" | "always-approve" = "ask") {
  const root = mkdtempSync(join(tmpdir(), "openbuddy-tool-hints-"));
  dirs.push(root);
  const settings = createSettings(root, secure);
  settings.config.write({ ...settings.config.read(), permissionMode });
  const emitted: Array<{ event: string; payload: unknown }> = [];
  const permissions = new Permissions(settings, (event: string, payload: unknown) => void emitted.push({ event, payload }));
  return { settings, permissions, emitted };
}

const tools = [
  { name: "github_search", annotations: { readOnlyHint: true } },
  { name: "github_delete_repo", annotations: { destructiveHint: true } },
  // MCP: destructiveHint only counts when the tool is not read-only.
  { name: "odd", annotations: { readOnlyHint: true, destructiveHint: true } },
  { name: "plain" },
];

describe("MCP 工具注解进权限 (B1-9)", () => {
  it("records only meaningful hints per session", () => {
    recordToolHints("s1", tools);
    expect(toolHint("s1", "github_search")).toEqual({ readOnly: true });
    expect(toolHint("s1", "github_delete_repo")).toEqual({ destructive: true });
    expect(toolHint("s1", "odd")).toEqual({ readOnly: true });
    expect(toolHint("s1", "plain")).toBeUndefined();
    expect(toolHint("s2", "github_search")).toBeUndefined();
    recordToolHints("s1", []);
    expect(toolHint("s1", "github_search")).toBeUndefined();
  });

  it("readOnlyHint is auto-allowed in auto mode, still asks in ask mode", () => {
    recordToolHints("s1", tools);
    expect(gate("auto").permissions.decide("s1", "github_search", {})).toBe(true);
    expect(gate("auto").permissions.decide("s1", "plain", {})).toBeUndefined();
    expect(gate("ask").permissions.decide("s1", "github_search", {})).toBeUndefined();
  });

  it("destructiveHint always asks: allow rules, session grants and always-approve do not skip it", async () => {
    recordToolHints("s1", tools);
    const { settings, permissions, emitted } = gate("always-approve");
    expect(permissions.decide("s1", "plain", {})).toBe(true);
    expect(permissions.decide("s1", "github_delete_repo", {})).toBeUndefined();
    settings.config.write({ ...settings.config.read(), rules: [{ action: "allow", tool: "github_delete_repo" }] });
    expect(permissions.decide("s1", "github_delete_repo", {})).toBeUndefined();
    // Deny rules still win; the unattended automation grant still runs.
    settings.config.write({ ...settings.config.read(), rules: [{ action: "deny", tool: "github_delete_repo" }] });
    expect(permissions.decide("s1", "github_delete_repo", {})).toBe(false);
    settings.config.write({ ...settings.config.read(), rules: [] });
    permissions.grantAll("s1");
    expect(permissions.decide("s1", "github_delete_repo", {})).toBe(true);
    permissions.revokeAll("s1");
    // The card is the destructive kind: no 始终允许.
    void permissions.request("s1", "call-1", "github_delete_repo", { repo: "x" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const card = emitted.find((e) => e.event === "agent://permission")?.payload as { options?: Array<{ optionId: string }>; destructive?: unknown };
    expect(card).toBeTruthy();
    expect(card.destructive).toBeDefined();
    expect(card.options?.some((o) => o.optionId === "allow_always")).toBe(false);
    permissions.forget?.("s1");
  });

  it("toolHintsExtension records hints from pi.getAllTools() on session/turn start", () => {
    const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
    toolHintsExtension()({ on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) => void handlers.set(name, fn), getAllTools: () => tools } as never);
    const ctx = { sessionManager: { getSessionId: () => "s9" } };
    handlers.get("turn_start")!({}, ctx);
    expect(toolHint("s9", "github_delete_repo")).toEqual({ destructive: true });
    // A broken tool list never breaks the session.
    const bad = new Map<string, (event: unknown, ctx: unknown) => unknown>();
    toolHintsExtension()({ on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) => void bad.set(name, fn), getAllTools: () => { throw new Error("x"); } } as never);
    expect(() => bad.get("session_start")!({}, ctx)).not.toThrow();
  });
});
