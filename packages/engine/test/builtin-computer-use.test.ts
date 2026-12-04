// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSettings } from "@openbuddy/services/settings/settings";
import type { ComputerUsePort } from "@openbuddy/protocol/computer-use";
import { Permissions } from "../src/permissions/permissions.js";
import { clearToolHints, recordToolHints } from "../src/permissions/tool-hints.js";
import { COMPUTER_USE_TOOL, createComputerUseExtension } from "../src/builtin/computer-use.js";
import { BUILTIN_EXTENSIONS, builtinToolNames } from "../src/builtin/index.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  clearToolHints();
});
const secure = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(s),
  decryptString: (b: Buffer) => b.toString(),
};

/** Collect what an extension factory registers without needing a real Pi session. */
function register(factory: ReturnType<typeof createComputerUseExtension>) {
  const tools: Array<{ name: string; annotations?: Record<string, unknown>; execute: (...args: never[]) => Promise<{ content: Array<{ type: string; text?: string }>; isError?: boolean }> }> = [];
  const pi = { registerTool: (tool: never) => tools.push(tool) };
  (factory as unknown as (api: unknown) => void)(pi);
  return tools;
}

describe("电脑操控内置工具 (20261204-cu)", () => {
  it("registers one reserved tool that forwards validated input to the host port", async () => {
    const execute = vi.fn(async () => ({ content: [{ type: "text" as const, text: '{"ok":true}' }] }));
    const port: ComputerUsePort = { isAvailable: () => true, execute };
    const tools = register(createComputerUseExtension(port));
    expect(tools.map((tool) => tool.name)).toEqual([COMPUTER_USE_TOOL]);
    expect(tools[0]!.annotations).toMatchObject({ destructiveHint: true, alwaysConfirm: true });

    const result = await tools[0]!.execute("call-1", { command: "snapshot", args: ["--app", "TextEdit"] } as never, undefined as never, undefined as never, { sessionManager: { getSessionId: () => "session-a" } } as never);
    expect(result.isError).toBeUndefined();
    expect(execute).toHaveBeenCalledWith({ command: "snapshot", args: ["--app", "TextEdit"] }, { sessionId: "session-a", toolCallId: "call-1", signal: undefined });
  });

  it("rejects host-owned commands and malformed input before the port sees them", async () => {
    const execute = vi.fn(async () => ({ content: [] }));
    const tools = register(createComputerUseExtension({ isAvailable: () => true, execute }));
    for (const input of [{ command: "session" }, { command: "click", args: ["--session", "x"] }, { command: "nope" }]) {
      const result = await tools[0]!.execute("call-1", input as never, undefined as never, undefined as never, { sessionManager: { getSessionId: () => "session-a" } } as never);
      expect(result.isError).toBe(true);
    }
    expect(execute).not.toHaveBeenCalled();
    // A bare ref is well-formed input; whether it names anything is the host's call, and its refusal reaches the model.
    execute.mockResolvedValueOnce({ content: [{ type: "text" as const, text: "not a qualified ref" }], isError: true });
    const bare = await tools[0]!.execute("call-1", { command: "click", args: ["e8"] } as never, undefined as never, undefined as never, { sessionManager: { getSessionId: () => "session-a" } } as never);
    expect(bare.isError).toBe(true);
    expect(execute).toHaveBeenCalledWith({ command: "click", args: ["e8"] }, { sessionId: "session-a", toolCallId: "call-1", signal: undefined });
  });

  it("is only offered to a session when the host reports it available", () => {
    const entry = BUILTIN_EXTENSIONS.find((builtin) => builtin.id === "computer-use")!;
    expect(entry.tools).toEqual([COMPUTER_USE_TOOL]);
    const withoutPort = register(entry.create({ engine: {} as never, sessionId: "s", cwd: "/tmp" }));
    expect(withoutPort).toEqual([]);
    const available = { isAvailable: () => true, execute: async () => ({ content: [] }) };
    const withPort = register(entry.create({ engine: { computerUse: available } as never, sessionId: "s", cwd: "/tmp" }));
    expect(withPort.map((tool) => tool.name)).toEqual([COMPUTER_USE_TOOL]);
    const gate = (port: ComputerUsePort | undefined) => (id: string) => id !== "computer-use" || port?.isAvailable() === true;
    expect(builtinToolNames(gate(available))).toContain(COMPUTER_USE_TOOL);
    expect(builtinToolNames(gate({ isAvailable: () => false, execute: async () => ({ content: [] }) }))).not.toContain(COMPUTER_USE_TOOL);
    expect(builtinToolNames(gate(undefined))).not.toContain(COMPUTER_USE_TOOL);
  });

  it("always asks, even under always-approve, a session grant or an automation grant", async () => {
    const root = mkdtempSync(join(tmpdir(), "openbuddy-computer-use-"));
    dirs.push(root);
    const settings = createSettings(root, secure);
    const requests: Array<{ options: Array<{ optionId: string }>; rawInput: unknown }> = [];
    const permissions = new Permissions(settings, (event: string, payload: unknown) => {
      if (event === "agent://permission") requests.push(payload as { options: Array<{ optionId: string }>; rawInput: unknown });
    });
    recordToolHints("s1", [{ name: COMPUTER_USE_TOOL, annotations: { destructiveHint: true, alwaysConfirm: true } as never }]);
    settings.config.write({ ...settings.config.read(), permissionMode: "always-approve" });
    expect(permissions.decide("s1", COMPUTER_USE_TOOL, { command: "click" })).toBeUndefined();
    permissions.grantAll("s1");
    expect(permissions.decide("s1", COMPUTER_USE_TOOL, { command: "click" })).toBeUndefined();

    const pending = permissions.decision("s1", "c1", COMPUTER_USE_TOOL, { command: "click", args: ["@s1:e2"] });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]!.options.map((option) => option.optionId)).toEqual(["allow", "allow_session", "deny"]);
    expect(requests[0]!.rawInput).toEqual({ command: "click", args: ["@s1:e2"] });
    const [requestId] = [...(permissions as unknown as { pending: Map<string, unknown> }).pending.keys()];
    permissions.resolve(requestId, "deny", false);
    await expect(pending).resolves.toMatchObject({ allow: false });
    // A destructive tool without the annotation keeps its existing behaviour.
    expect(permissions.decide("s1", "write", { path: "/tmp/x" })).toBe(true);
  });
});
