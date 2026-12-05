// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sdkFixture, until, type FixtureRequest } from "../../../packages/engine/test/helpers/sdk-fixture.js";
import { createAgentDesktopBridge } from "../src/native/agent-desktop/agentDesktopBridge.js";
import { resolveAgentDesktopBinary } from "../src/native/agent-desktop/agentDesktopBinary.js";
import { createComputerUse } from "../src/native/computer-use-service.js";
import { computerUseStatePath, createComputerUseStore } from "../src/native/computer-use.js";
import { agentDesktopToolResult } from "../src/native/agent-desktop/agentDesktopResult.js";
import type { ComputerUsePort } from "@openbuddy/protocol/computer-use";

/**
 * 电脑操控端到端 (20261204-cu)：真实 Pi 会话 + 真实 agent-desktop 进程 + 真实权限门。
 * 只用不需要系统授权的命令（list-apps）验证整条链路；需要辅助功能授权的 snapshot
 * 验证原生错误能原样回到模型。
 */
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const binary = resolveAgentDesktopBinary({ projectRoot: resolve(".") });
const context = { sessionId: "session-e2e", toolCallId: "call-e2e" };
const envelopeOf = (result: { content: Array<{ type: string; text?: string }> }) => JSON.parse(result.content[0]!.text!);
const describeNative = process.platform === "darwin" && binary ? describe : describe.skip;

function service(approve: () => Promise<boolean> = async () => true) {
  const stateRoot = mkdtempSync(join(tmpdir(), "openbuddy-cu-e2e-"));
  cleanups.push(async () => rmSync(stateRoot, { recursive: true, force: true }));
  const native = (args: string[]) => execFileSync(binary!, args, { env: { ...process.env, AGENT_DESKTOP_HOME: stateRoot }, encoding: "utf8" });
  const state = { enabled: true, grants: [] as string[] };
  const confirmations: string[] = [];
  const computerUse = createComputerUse({
    bridge: createAgentDesktopBridge({ stateRoot, resolveBinary: () => binary }),
    store: { read: () => state, write: (next) => Object.assign(state, next) },
    confirm: async (_title, detail) => { confirmations.push(detail); return approve(); },
    resolveBinary: () => binary,
  });
  cleanups.push(() => computerUse.dispose());
  return { computerUse, state, confirmations, stateRoot, native };
}

/** Text of the tool result the model received in this request (Pi stores it as a toolResult message). */
function toolResultText(request: FixtureRequest | undefined): string {
  const messages = (request?.messages ?? []) as Array<{ role?: string; content?: unknown }>;
  const tool = [...messages].reverse().find((message) => message.role === "toolResult" || message.role === "tool");
  return JSON.stringify(tool?.content ?? "");
}

describeNative("电脑操控原生行为（真实 agent-desktop 进程）", () => {
  it("leaves no native session when stopped during local confirmation and allows a fresh call", async () => {
    let approve!: (approved: boolean) => void;
    const confirmation = new Promise<boolean>((resolve) => { approve = resolve; });
    const { computerUse, confirmations, native } = service(() => confirmation);
    const pending = computerUse.execute({ command: "list-apps" }, context);
    expect(confirmations).toHaveLength(1);
    computerUse.stop();
    approve(true);
    expect(envelopeOf(await pending).error).toMatchObject({ code: "POLICY_DENIED", disposition: { delivery: "not_delivered" } });
    expect(JSON.parse(native(["session", "list"])).data.sessions).toEqual([]);
    expect(envelopeOf(await computerUse.execute({ command: "list-apps" }, context)).ok).toBe(true);
    expect(JSON.parse(native(["session", "list"])).data.sessions).toHaveLength(1);
  }, 30000);

  it("runs a batch of permission-free commands and returns every result", async () => {
    const { computerUse } = service();
    const result = await computerUse.execute({ command: "batch", args: [JSON.stringify([{ command: "list-apps" }, { command: "list-displays" }])] }, context);
    const envelope = envelopeOf(result);
    expect(result.isError).toBeUndefined();
    expect(envelope.ok).toBe(true);
    expect(envelope.data.results.map((entry: { command: string; ok: boolean }) => [entry.command, entry.ok])).toEqual([["list-apps", true], ["list-displays", true]]);
  }, 30000);

  it("rejects a whole batch before anything runs when one entry needs a permission the machine lacks", async () => {
    const { computerUse, state, native } = service();
    state.grants = ["finder"];
    // The contract only exists while this machine is missing a permission. Accessibility
    // covers snapshot and Screen Recording covers screenshot; pick whichever is still denied.
    const permissions = JSON.parse(native(["status"])).data.permissions;
    const missing = permissions.accessibility?.state !== "granted" ? "snapshot" : permissions.screen_recording?.state !== "granted" ? "screenshot" : null;
    if (missing === null) return;
    const result = await computerUse.execute({ command: "batch", args: [JSON.stringify([{ command: "list-apps" }, { command: missing, args: { app: "Finder" } }])] }, context);
    const envelope = envelopeOf(result);
    expect(result.isError).toBe(true);
    expect(envelope.ok).toBe(false);
    expect(envelope.error.code).toBe("PERM_DENIED");
    expect(envelope.error.details).toMatchObject({ batch_command: missing, batch_index: 1 });
    expect(envelope.error.disposition).toEqual({ delivery: "not_delivered", retry: "safe" });
  }, 30000);

  it("stop() aborts a native command in flight and reports the outcome as uncertain", async () => {
    const { computerUse } = service();
    // A 64-entry batch of permission-free commands runs for about ten seconds, long enough to stop it mid-flight.
    const entries = Array.from({ length: 64 }, () => ({ command: "list-apps" }));
    const startedAt = Date.now();
    const pending = computerUse.execute({ command: "batch", args: [JSON.stringify(entries)] }, context);
    const running = () => {
      try { execFileSync("pgrep", ["-f", "agent-desktop .*batch"], { stdio: "ignore" }); return true; } catch { return false; }
    };
    await until(running, 8000);
    computerUse.stop();
    const result = await pending;
    expect(Date.now() - startedAt).toBeLessThan(8000);
    const envelope = envelopeOf(result);
    expect(result.isError).toBe(true);
    expect(envelope.error.disposition).toEqual({ delivery: "delivery_uncertain", retry: "unsafe" });
    expect(running()).toBe(false);
  }, 30000);

  it("keeps settings across a restart and seals the previous run's native sessions", async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), "openbuddy-cu-restart-"));
    cleanups.push(async () => rmSync(stateRoot, { recursive: true, force: true }));
    const stateFile = computerUseStatePath(stateRoot);
    const native = (args: string[]) => execFileSync(binary!, args, { env: { ...process.env, AGENT_DESKTOP_HOME: stateRoot }, encoding: "utf8" });
    const run = () => createComputerUse({
      bridge: createAgentDesktopBridge({ stateRoot, resolveBinary: () => binary }),
      store: createComputerUseStore(stateFile),
      confirm: async () => true,
      resolveBinary: () => binary,
    });

    const first = run();
    try {
      expect(await first.status()).toMatchObject({ enabled: false, grants: [] });
      await first.setEnabled(true);
      await first.setGrant("TextEdit", true);
      expect(envelopeOf(await first.execute({ command: "list-apps" }, context)).ok).toBe(true);
    } finally {
      await first.dispose();
    }
    const sealed = JSON.parse(native(["session", "list"])).data.sessions as Array<{ ended_at: number | null }>;
    expect(sealed.length).toBe(1);
    expect(sealed[0]!.ended_at).not.toBeNull();

    // A second launch on the same user data keeps the switch and grants, and starts a fresh native session.
    const second = run();
    cleanups.push(() => second.dispose());
    expect(await second.status()).toMatchObject({ enabled: true, grants: ["textedit"] });
    await second.execute({ command: "list-apps" }, context);
    const sessions = JSON.parse(native(["session", "list"])).data.sessions as Array<{ ended_at: number | null }>;
    expect(sessions.filter((session) => session.ended_at === null)).toHaveLength(1);
    expect(sessions).toHaveLength(2);
  }, 30000);

  it("seals every native session it started when the host shuts down", async () => {
    const { computerUse, stateRoot, native } = service();
    await computerUse.execute({ command: "list-apps" }, context);
    const open = JSON.parse(native(["session", "list"])).data.sessions as Array<{ ended_at: number | null }>;
    expect(open.length).toBeGreaterThan(0);
    expect(open.every((session) => session.ended_at === null)).toBe(true);
    await computerUse.dispose();
    const sealed = JSON.parse(native(["session", "list"])).data.sessions as Array<{ ended_at: number | null }>;
    expect(sealed.every((session) => session.ended_at !== null)).toBe(true);
    expect(existsSync(join(stateRoot, "artifacts"))).toBe(false);
  }, 30000);
});

async function screenshotModelRequest(computerUse: ComputerUsePort) {
  const f = await sdkFixture((_request, index) => index === 0
    ? { toolCalls: [{ id: "cu-image", name: "ob_computer_use", arguments: { command: "screenshot", args: ["--app", "Finder"] } }] }
    : { text: "已收到工具结果" }, cleanups, { computerUse, imageInput: true });
  const turn = f.call("agent_send", { sessionId: f.sid, text: "拍摄 Finder 窗口" });
  await until(() => f.events.some((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_computer_use"));
  const request = f.events.find((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_computer_use")!.payload;
  await f.call("agent_resolve_permission", { requestId: request.requestId, optionId: "allow" });
  await turn;
  return JSON.stringify(f.requests[1]?.messages);
}

it("delivers a host-owned PNG to the Pi model request and removes the artifact", async () => {
  const root = mkdtempSync(join(tmpdir(), "openbuddy-cu-image-"));
  cleanups.push(async () => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "fixture.png");
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ioAAAAASUVORK5CYII=";
  writeFileSync(path, Buffer.from(png, "base64"));
  const request = await screenshotModelRequest({
    isAvailable: () => true,
    execute: () => agentDesktopToolResult({
      stdout: JSON.stringify({ ok: true, command: "screenshot", data: { format: "png", path } }),
      stderr: "",
      exitCode: 0,
    }, root, false),
  });
  expect(request).toContain(`data:image/png;base64,${png}`);
  expect(request).toContain("image_delivered");
  expect(request).not.toContain(path);
  expect(existsSync(path)).toBe(false);
}, 30000);

describeNative("电脑操控端到端（真实 Pi + 真实原生进程）", () => {
  it.skipIf(process.env.OPENBUDDY_VERIFY_NATIVE_SCREENSHOT !== "1")("delivers a real Finder screenshot to the Pi model request", async () => {
    const { computerUse, state, native } = service();
    const permissions = JSON.parse(native(["status"])).data.permissions;
    expect(permissions.accessibility.state, "请给本测试启动宿主授予辅助功能权限并重启宿主").toBe("granted");
    expect(permissions.screen_recording.state, "请给本测试启动宿主授予屏幕录制权限并重启宿主").toBe("granted");
    state.grants = ["finder"];
    const request = await screenshotModelRequest(computerUse);
    const image = request.match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/)?.[1];
    expect(image).toBeDefined();
    expect(Buffer.from(image!, "base64").subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  }, 30000);

  it.skipIf(process.env.OPENBUDDY_VERIFY_NATIVE_SCREENSHOT_DENIED !== "1")("returns the real macOS screen recording denial to Pi without an image", async () => {
    const { computerUse, native, state } = service();
    const { permissions } = JSON.parse(native(["status"])).data;
    expect(permissions.screen_recording.state).toBe("denied");
    state.grants = ["finder"];
    const request = await screenshotModelRequest(computerUse);
    expect(request).toContain("PERM_DENIED");
    expect(request).toContain("not_delivered");
    expect(request).not.toContain("data:image/png");
  }, 30000);

  it("offers the tool, asks on this machine, runs a real native command and returns its result to the model", async () => {
    const { computerUse, confirmations } = service();
    const f = await sdkFixture((request, index) => {
      if (index === 0) return { toolCalls: [{ id: "cu-1", name: "ob_computer_use", arguments: { command: "list-apps" } }] };
      return { text: "已列出应用" };
    }, cleanups, { computerUse });

    // The tool is part of the session's tool set only because the host reports it available.
    const turn = f.call("agent_send", { sessionId: f.sid, text: "列出本机应用" });
    await until(() => f.events.some((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_computer_use"));
    const request = f.events.find((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_computer_use")!.payload;
    expect(request.rawInput).toEqual({ command: "list-apps" });
    expect(request.options.map((option: { optionId: string }) => option.optionId)).toEqual(["allow", "allow_session", "deny"]);
    expect(confirmations).toHaveLength(0); // nothing reaches the host before the user decides
    await f.call("agent_resolve_permission", { requestId: request.requestId, optionId: "allow" });
    await turn;

    expect(confirmations).toHaveLength(1);
    const result = toolResultText(f.requests[1]);
    expect(result).toContain('list-apps');
    expect(result).toContain('ok');
    expect(result).toMatch(/com\.apple\.[a-z.]+/);
    expect(f.events.some((event) => event.name === "agent://error")).toBe(false);
  }, 30000);

  it("delivers a native error to the model and stops offering the tool once disabled", async () => {
    const { computerUse, state } = service();
    // An app that cannot exist: the native lookup fails deterministically, with or without
    // Accessibility, and the model must see that native error rather than a crash.
    state.grants = ["openbuddyNonexistentApp9f3".toLowerCase()];
    const f = await sdkFixture((request, index) => {
      if (index === 0) return { toolCalls: [{ id: "cu-1", name: "ob_computer_use", arguments: { command: "snapshot", args: ["--app", "OpenBuddyNonexistentApp9f3", "-i"] } }] };
      return { text: "无法读取界面" };
    }, cleanups, { computerUse });
    const turn = f.call("agent_send", { sessionId: f.sid, text: "读一下这个不存在的应用的界面" });
    await until(() => f.events.some((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_computer_use"));
    const request = f.events.find((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_computer_use")!.payload;
    await f.call("agent_resolve_permission", { requestId: request.requestId, optionId: "allow" });
    await turn;
    const result = toolResultText(f.requests[1]);
    expect(result).toContain("snapshot");
    expect(result).toMatch(/APP_NOT_FOUND|PERM_DENIED|ACTION_FAILED|TIMEOUT/);

    await computerUse.setEnabled(false);
    expect(computerUse.isAvailable()).toBe(false);
    const sid = (await f.call("agent_new_session", { cwd: f.root, modelId: "fixture" })) as string;
    await f.call("agent_send", { sessionId: sid, text: "再列一次应用" });
    const offered = JSON.stringify(f.requests.at(-1));
    expect(offered).not.toContain("ob_computer_use");
  }, 30000);
});
