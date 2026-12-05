// @vitest-environment node
/**
 * 撤销授权 / 关闭电脑操控时释放原生会话（20261204-cu，需辅助功能授权）。
 *
 *   OPENBUDDY_VERIFY_NATIVE_UI=1 pnpm exec vitest run apps/desktop/test/computer-use.native-cleanup.integration.test.ts
 */
import { afterAll, describe, expect, it } from "vitest";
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
const root = mkdtempSync(join(tmpdir(), "openbuddy-cu-cleanup-"));
const stateRoot = join(root, "agent-desktop-state");
const state = { enabled: true, grants: [] as string[] };
const computerUse = createComputerUse({
  bridge: createAgentDesktopBridge({ stateRoot, resolveBinary: () => binary! }),
  store: { read: () => state, write: (next) => Object.assign(state, next) },
  confirm: async () => true,
  resolveBinary: () => binary!,
});
const sessions = () => {
  const out = execFileSync(binary!, ["session", "list"], { encoding: "utf8", env: { ...process.env, AGENT_DESKTOP_HOME: stateRoot } });
  return JSON.parse(out).data.sessions as Array<{ session_id: string; ended_at: number | null }>;
};
let call = 0;
const run = async (input: ComputerUseInput) => {
  const result: ComputerUseResult = await computerUse.execute(input, { sessionId: "session-cleanup", toolCallId: `call-${call++}` });
  return JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>;
};
afterAll(async () => {
  await computerUse.dispose();
  rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!enabled)("native session cleanup on revoke/disable", () => {
  it("ends the native session when the grant is revoked and when computer use is disabled", async () => {
    const apps = JSON.parse(execFileSync(binary!, ["list-apps"], { encoding: "utf8" })).data.apps as Array<{ name: string; bundle_id: string }>;
    const finder = apps.find((entry) => entry.bundle_id === "com.apple.finder");
    expect(finder, "Finder must be running").toBeDefined();
    const app = finder!.name;
    state.grants = [app.trim().toLowerCase()];

    expect((await run({ command: "list-windows", args: ["--app", app] })).ok).toBe(true);
    const activeAfterFirst = sessions().filter((session) => session.ended_at === null);
    expect(activeAfterFirst.length).toBe(1);
    const first = activeAfterFirst[0]!;

    await computerUse.setGrant(app, false);
    const ended = sessions().find((session) => session.session_id === first.session_id);
    expect(ended, "revoked session must still be listed").toBeDefined();
    expect(ended!.ended_at).not.toBeNull();

    await computerUse.setGrant(app, true);
    expect((await run({ command: "list-windows", args: ["--app", app] })).ok).toBe(true);
    const activeAfterSecond = sessions().filter((session) => session.ended_at === null);
    expect(activeAfterSecond.length).toBe(1);
    const second = activeAfterSecond[0]!;

    await computerUse.setEnabled(false);
    const afterDisable = sessions().find((session) => session.session_id === second.session_id);
    expect(afterDisable, "disabled session must still be listed").toBeDefined();
    expect(afterDisable!.ended_at).not.toBeNull();
  }, 120000);
});
