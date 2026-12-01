// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PluginHookRunner, type PluginHookEntry } from "@openbuddy/services/plugins/hooks";
import { pluginRuntimeExtension } from "../src/plugins/runtime-extension";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SignalStore } from "@openbuddy/services/evolution/signals";
import type { EngineContext } from "../src/engine-context";
import { createEvolutionExtension } from "../src/builtin/evolution";

type Handler = (event: Record<string, unknown>, ctx: Record<string, unknown>) => unknown;

const load = (entries: PluginHookEntry[]) => {
  const handlers = new Map<string, Handler>();
  let snapshots = 0;
  pluginRuntimeExtension({
    resources: () => ({ skillPaths: ["/s"], promptPaths: ["/p"] }),
    hooks: () => {
      snapshots++;
      return new PluginHookRunner(entries);
    },
  })({ on: (name: string, handler: Handler) => handlers.set(name, handler) } as unknown as ExtensionAPI);
  const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => "s1" } };
  return { fire: (name: string, event: Record<string, unknown>) => handlers.get(name)!(event, ctx), handlers, snapshots: () => snapshots };
};

describe("插件运行时扩展 (B1-1a / B1-3)", () => {
  it("resources_discover 返回技能与指令目录；无 hooks 时不订阅工具事件", () => {
    const handlers = new Map<string, unknown>();
    pluginRuntimeExtension(() => ({ skillPaths: ["/s"], promptPaths: ["/p"] }))({ on: (n: string, h: unknown) => handlers.set(n, h) } as unknown as ExtensionAPI);
    expect([...handlers.keys()]).toEqual(["resources_discover"]);
  });

  it("插件 MCP 经 registerMcpServer 交给 Pi，启停后按 resources_discover 重新同步", () => {
    const handlers = new Map<string, Handler>();
    const registered = new Map<string, unknown>();
    let servers = [{ name: "gh", config: { command: "node" }, pluginId: "p1" }];
    const api = {
      on: (name: string, handler: Handler) => handlers.set(name, handler),
      registerMcpServer: (name: string, config: unknown) => void registered.set(name, config),
      unregisterMcpServer: (name: string) => void registered.delete(name),
    } as unknown as ExtensionAPI;
    pluginRuntimeExtension({ resources: () => ({ skillPaths: [], promptPaths: [] }), mcp: () => servers })(api);
    const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => "s1" } };
    handlers.get("resources_discover")!({ reason: "startup" }, ctx);
    expect([...registered.entries()]).toEqual([["gh", { command: "node" }]]);
    // The plugin is disabled (its servers are gone): the next reload unregisters them.
    servers = [];
    handlers.get("resources_discover")!({ reason: "reload" }, ctx);
    expect(registered.size).toBe(0);
  });

  it("PreToolUse 拦截映射为 tool_call block；hooks 每次 reload 重新快照", async () => {
    const { fire, snapshots } = load([{ pluginId: "guard", root: process.cwd(), event: "PreToolUse", matcher: "Bash", command: "echo nope >&2; exit 2" }]);
    expect(fire("resources_discover", { reason: "startup" })).toEqual({ skillPaths: ["/s"], promptPaths: ["/p"] });
    expect(await fire("tool_call", { toolName: "read", input: {} })).toBeUndefined();
    expect(await fire("tool_call", { toolName: "bash", input: { command: "ls" } })).toEqual({ block: true, reason: "插件 guard 拦截了此操作：nope" });
    expect(snapshots()).toBe(1);
    fire("resources_discover", { reason: "reload" });
    await fire("tool_call", { toolName: "bash", input: {} });
    expect(snapshots()).toBe(2);
  });

  it("使用遥测 (B1-13)：上报 MCP 工具、技能文件读取、斜杠命令与跑过的 hook", async () => {
    const events: unknown[] = [];
    const handlers = new Map<string, Handler[]>();
    pluginRuntimeExtension({
      resources: () => ({ skillPaths: [], promptPaths: [] }),
      hooks: () => new PluginHookRunner([{ pluginId: "audit", root: process.cwd(), event: "PreToolUse", command: "true" }]),
      usage: (event) => {
        events.push(event);
        throw new Error("never breaks the session");
      },
    })({ on: (name: string, handler: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler]) } as unknown as ExtensionAPI);
    const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => "s1" } };
    const fire = (name: string, event: Record<string, unknown>) => Promise.all((handlers.get(name) ?? []).map((handler) => handler(event, ctx)));
    fire("tool_result", { toolName: "mcp__github__create_issue", input: {}, content: [], isError: false });
    fire("tool_result", { toolName: "read", input: { path: "/p/skills/x/SKILL.md" }, content: [], isError: false });
    fire("tool_result", { toolName: "bash", input: { command: "ls" }, content: [], isError: false });
    fire("input", { text: "/pr 12", source: "interactive" });
    fire("input", { text: "hello", source: "interactive" });
    await fire("tool_call", { toolName: "bash", input: {} });
    expect(events).toEqual([
      { kind: "mcp", toolName: "mcp__github__create_issue" },
      { kind: "skill", path: "/p/skills/x/SKILL.md" },
      { kind: "command", name: "pr" },
      { kind: "hook", pluginId: "audit", event: "PreToolUse" },
    ]);
  });

  it("使用遥测：归属到的插件进入本回合的进化信号 refs.plugins", async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "openbuddy-usage-"));
    mkdirSync(join(root, "pi"));
    const sessionId = `s-${Math.random().toString(36).slice(2)}`;
    const handlers = new Map<string, Handler[]>();
    const api = { on: (name: string, handler: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler]) } as unknown as ExtensionAPI;
    const engine = { settings: { dir: join(root, "pi") } } as unknown as EngineContext;
    createEvolutionExtension({ engine, sessionId })(api);
    pluginRuntimeExtension({
      resources: () => ({ skillPaths: [], promptPaths: [] }),
      usage: (event) => (event.kind === "mcp" && event.toolName.startsWith("mcp__github__") ? { pluginId: "gh" } : undefined),
    })(api);
    const ctx = { cwd: root, sessionManager: { getSessionId: () => sessionId } };
    const fire = async (name: string, event: Record<string, unknown>) => {
      for (const handler of handlers.get(name) ?? []) await handler(event, ctx);
    };
    try {
      await fire("agent_start", {});
      await fire("tool_result", { toolName: "mcp__github__create_issue", input: {}, content: [], isError: false });
      await fire("tool_result", { toolName: "mcp__other__x", input: {}, content: [], isError: false });
      await fire("agent_end", { messages: [{ role: "user", content: "x", timestamp: 1 }] });
      const [turn] = await new SignalStore(root).list({ sessionId });
      expect(turn.refs?.plugins).toEqual(["gh"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
