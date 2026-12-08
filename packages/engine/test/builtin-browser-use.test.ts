// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { BrowserUsePort, BrowserUseResult } from "@openbuddy/protocol/browser-use";
import { BROWSER_USE_TOOL, createBrowserUseExtension } from "../src/builtin/browser-use.js";
import { BUILTIN_EXTENSIONS, builtinToolNames } from "../src/builtin/index.js";

function register(factory: ReturnType<typeof createBrowserUseExtension>) {
  const tools: Array<{ name: string; execute: (...args: never[]) => Promise<{ content: Array<{ type: string; text?: string }>; isError?: boolean }> }> = [];
  const pi = { registerTool: (tool: never) => tools.push(tool) };
  (factory as unknown as (api: unknown) => void)(pi);
  return tools;
}

const ctx = { sessionManager: { getSessionId: () => "session-a" } } as never;
const call = (tools: ReturnType<typeof register>, input: unknown) =>
  tools[0]!.execute("call-1", input as never, undefined as never, undefined as never, ctx);

describe("浏览器操控内置工具 (20261206 BR-2)", () => {
  it("未就绪时原样回传端口给出的真实原因，不派发给端口", async () => {
    const execute = vi.fn(async () => ({ content: [] }) as BrowserUseResult);
    const port: BrowserUsePort = {
      isAvailable: () => false,
      unavailableReason: () => "策略允许受管浏览器，但受管 Chrome 尚未启动。",
      execute,
    };
    const tools = register(createBrowserUseExtension(port));
    const result = await call(tools, { command: "status" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe("策略允许受管浏览器，但受管 Chrome 尚未启动。");
    expect(execute).not.toHaveBeenCalled();
  });

  it("可用时把校验后的输入转发给端口", async () => {
    const execute = vi.fn(async () => ({ content: [{ type: "text" as const, text: "ok" }] }) as BrowserUseResult);
    const tools = register(createBrowserUseExtension({ isAvailable: () => true, execute }));
    const result = await call(tools, { command: "status" });
    expect(result.isError).toBeUndefined();
    expect(execute).toHaveBeenCalledWith({ command: "status" }, { sessionId: "session-a", toolCallId: "call-1", signal: undefined });
  });

  it("没有端口时本会话不注册工具；可用性门控沿用端口结论", () => {
    expect(register(createBrowserUseExtension(undefined))).toEqual([]);
    const entry = BUILTIN_EXTENSIONS.find((builtin) => builtin.id === "browser-use")!;
    const gate = (port?: BrowserUsePort) => (id: string) => id !== "browser-use" || port?.isAvailable() === true;
    expect(builtinToolNames(gate({ isAvailable: () => true, execute: async () => ({ content: [] }) }))).toContain(BROWSER_USE_TOOL);
    expect(builtinToolNames(gate({ isAvailable: () => false, execute: async () => ({ content: [] }) }))).not.toContain(BROWSER_USE_TOOL);
    expect(builtinToolNames(gate(undefined))).not.toContain(BROWSER_USE_TOOL);
    expect(entry.tools).toEqual([BROWSER_USE_TOOL]);
  });
});
