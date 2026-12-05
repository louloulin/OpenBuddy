// @vitest-environment node
/**
 * 电脑操控真实界面（20261204-cu，需辅助功能授权）。
 *
 *   OPENBUDDY_VERIFY_NATIVE_UI=1 pnpm exec vitest run apps/desktop/test/computer-use.native-ui.integration.test.ts
 *
 * 走 OpenBuddy 的完整宿主链路（授权目标 → 本机确认 → 原生会话 → 真实 Finder 窗口），
 * 验证 `list-windows` 学到的窗口 id 能限定 `snapshot` / `find`，并读回真实可访问性节点。
 * 只做只读观察；没有 Finder 窗口时临时打开一个，结束时只关自己打开的那个。
 */
import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ComputerUseInput, ComputerUseResult } from "@openbuddy/protocol/computer-use";
import { createAgentDesktopBridge } from "../src/native/agent-desktop/agentDesktopBridge.js";
import { resolveAgentDesktopBinary } from "../src/native/agent-desktop/agentDesktopBinary.js";
import { createComputerUse } from "../src/native/computer-use-service.js";

const binary = resolveAgentDesktopBinary({ projectRoot: resolve(".") });
const enabled = process.env.OPENBUDDY_VERIFY_NATIVE_UI === "1" && process.platform === "darwin" && binary !== null;
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const envelopeOf = (result: ComputerUseResult) => JSON.parse((result.content[0] as { text: string }).text);
const statusOf = () => JSON.parse(execFileSync(binary!, ["status"], { encoding: "utf8" })).data;

describe.skipIf(!enabled)("电脑操控真实界面（宿主链路 + Finder）", () => {
  it("用 list-windows 学到的窗口 id 限定观察与查找", async () => {
    const permissions = statusOf().permissions;
    if (permissions.accessibility?.state !== "granted") return;

    const root = mkdtempSync(join(tmpdir(), "openbuddy-cu-native-ui-"));
    cleanups.push(async () => rmSync(root, { recursive: true, force: true }));
    const stateRoot = join(root, "agent-desktop-state");
    const state = { enabled: true, grants: [] as string[] };
    const confirmations: string[] = [];
    const calls: ComputerUseResult[] = [];
    const computerUse = createComputerUse({
      bridge: createAgentDesktopBridge({ stateRoot, resolveBinary: () => binary }),
      store: { read: () => state, write: (next) => Object.assign(state, next) },
      confirm: async (_title, detail) => { confirmations.push(detail); return true; },
      resolveBinary: () => binary,
    });
    cleanups.push(() => computerUse.dispose());

    const apps = JSON.parse(execFileSync(binary!, ["list-apps"], { encoding: "utf8" })).data.apps as Array<{ name: string; bundle_id: string }>;
    const finder = apps.find((entry) => entry.bundle_id === "com.apple.finder");
    expect(finder, "Finder must be running").toBeDefined();
    const app = finder!.bundle_id;
    state.grants = [app];

    const run = async (input: ComputerUseInput) => {
      const result = await computerUse.execute(input, { sessionId: "session-ui", toolCallId: `call-${calls.length}` });
      calls.push(result);
      return envelopeOf(result);
    };

    let windows = (await run({ command: "list-windows", args: ["--app", app] })).data as Array<{ id: string; visible?: boolean; is_focused?: boolean }>;
    let opened = false;
    if (windows.length === 0) {
      execFileSync("osascript", ["-e", 'tell application "Finder" to open home']);
      opened = true;
      cleanups.push(async () => { execFileSync("osascript", ["-e", 'tell application "Finder" to close front window'], { stdio: "ignore" }); });
      windows = (await run({ command: "list-windows", args: ["--app", app] })).data as typeof windows;
    }
    const target = windows.find((window) => window.is_focused === true) ?? windows.find((window) => window.visible !== false) ?? windows[0];
    expect(target, "a Finder window must be observable").toBeDefined();

    const snapshot = await run({ command: "snapshot", args: ["--window-id", target!.id, "-i"] });
    expect(snapshot.ok, JSON.stringify(snapshot.error)).toBe(true);
    expect(snapshot.data.window.id).toBe(target!.id);
    expect(typeof snapshot.data.snapshot_id).toBe("string");
    expect(snapshot.data.ref_count).toBeGreaterThan(0);
    const snapshotRef = JSON.stringify(snapshot.data.tree).match(/@[A-Za-z0-9_-]+:e\d+/)?.[0];
    expect(snapshotRef).toBeDefined();
    const snapshotRole = await run({ command: "get", args: [snapshotRef!, "--property", "role"] });
    expect(snapshotRole.ok, JSON.stringify(snapshotRole.error)).toBe(true);

    const found = await run({ command: "find", args: ["--window-id", target!.id, "--role", "textfield", "--first"] });
    expect(found.ok, JSON.stringify(found.error)).toBe(true);
    const ref = found.data.match.ref_id as string;
    expect(ref).toMatch(/^@[A-Za-z0-9_-]+:e\d+$/);

    const got = await run({ command: "get", args: [ref, "--property", "role"] });
    expect(got.ok, JSON.stringify(got.error)).toBe(true);
    expect(got.data.value).toBe("textfield");

    expect(confirmations.length).toBeGreaterThanOrEqual(4);
    expect(calls.every((result) => result.isError !== true)).toBe(true);
    expect(opened).toBeTypeOf("boolean");
  }, 90000);
});
