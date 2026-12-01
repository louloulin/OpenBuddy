import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { HookOutcome, PluginHookEvent, PluginHookRunner } from "@openbuddy/services/plugins/hooks";
import type { PluginUsageEvent } from "@openbuddy/services/plugins/usage";
import { notePluginUse } from "../builtin/evolution.js";
import { recordToolHints } from "../permissions/tool-hints.js";

/** Pi resource paths contributed by installed plugins (shape of `PluginService.resources()`). */
export interface PluginResourcePaths {
  skillPaths: string[];
  promptPaths: string[];
  /** 插件主题目录 (B1-1a 收尾)；缺省时不返回。 */
  themePaths?: string[];
}

export interface PluginRuntimeSources {
  resources: () => PluginResourcePaths;
  /**
   * MCP servers of enabled **and trusted** store plugins, registered with `pi.registerMcpServer`
   * (B1-1a §7.1.4) instead of writing them into the user's `mcp.json`. `mcp.json` still wins on a name.
   */
  mcp?: () => Array<{ name: string; config: Record<string, unknown>; pluginId: string }>;
  /** Hook runner for enabled + trusted plugins; snapshotted per session start / reload. */
  hooks?: () => PluginHookRunner;
  /** 通用会话开关表 (B1-11)：本会话关掉的插件 id，它们的 hooks 在这个会话里不运行。 */
  sessionOffPlugins?: (sessionId: string) => readonly string[];
  /** 使用遥测 (B1-13)：上报用到的 MCP 工具 / 技能文件 / 斜杠命令 / hook，由插件注册表归属并计数。不得抛错。 */
  usage?: (event: PluginUsageEvent) => { pluginId: string } | undefined | void;
}

const sessionId = (ctx: { sessionManager: { getSessionId(): string } }) => {
  try {
    return ctx.sessionManager.getSessionId();
  } catch {
    return undefined;
  }
};

/**
 * 统一插件运行时扩展 (20261130-buddy B1-1a / B1-3 / D-7a)：把插件注册表翻译成 Pi 原生装载面。
 * - 每次 `resources_discover`（启动与 reload）现读注册表，所以启停/安装后 `engine.reload()` 即生效。
 * - hooks：session_start → SessionStart，tool_call → PreToolUse（可拦截），tool_result → PostToolUse，agent_end → Stop。
 *   PostToolUse / Stop 不阻塞回合。读取或执行失败都不影响会话。
 */
export function pluginRuntimeExtension(sources: PluginRuntimeSources | (() => PluginResourcePaths)): ExtensionFactory {
  const { resources, mcp, hooks, sessionOffPlugins, usage } = typeof sources === "function" ? { resources: sources, mcp: undefined, hooks: undefined, sessionOffPlugins: undefined, usage: undefined } : sources;
  /** Count the use and tag this run's evolution signals with the owning plugin. */
  const report = (event: PluginUsageEvent, ctx: { sessionManager: { getSessionId(): string } }) => {
    if (!usage) return;
    try {
      const hit = usage(event);
      const id = hit ? sessionId(ctx) : undefined;
      if (hit && id) notePluginUse(id, hit.pluginId);
    } catch {
      /* usage is best effort */
    }
  };
  const reportHooks = (event: PluginHookEvent, outcome: HookOutcome, ctx: { sessionManager: { getSessionId(): string } }) => {
    for (const pluginId of new Set(outcome.plugins ?? [])) report({ kind: "hook", pluginId, event }, ctx);
  };
  return (pi) => {
    let runner: PluginHookRunner | undefined;
    /** Names this session registered with `pi.registerMcpServer` and their last config. */
    const mcpRegistered = new Map<string, string>();
    /** Re-read enabled+trusted plugin MCP servers: register new/changed, unregister gone. Never throws. */
    const syncMcp = () => {
      if (!mcp) return;
      let servers: Array<{ name: string; config: Record<string, unknown> }>;
      try {
        servers = mcp();
      } catch {
        return;
      }
      const present = new Set(servers.map((server) => server.name));
      for (const name of [...mcpRegistered.keys()])
        if (!present.has(name)) {
          try {
            pi.unregisterMcpServer(name);
          } catch {
            /* already gone */
          }
          mcpRegistered.delete(name);
        }
      for (const server of servers) {
        const signature = JSON.stringify(server.config);
        if (mcpRegistered.get(server.name) === signature) continue;
        try {
          pi.registerMcpServer(server.name, server.config as unknown as Parameters<typeof pi.registerMcpServer>[1]);
          mcpRegistered.set(server.name, signature);
        } catch {
          // Invalid config or a name clash with another extension: skip it, keep the session usable.
        }
      }
    };
    const current = (ctx: { sessionManager: { getSessionId(): string } }) => {
      if (!hooks) return undefined;
      let active: PluginHookRunner;
      try {
        active = runner ??= hooks();
        const id = sessionOffPlugins ? sessionId(ctx) : undefined;
        if (id) active = active.without(sessionOffPlugins!(id));
      } catch {
        return undefined;
      }
      return active.size ? active : undefined;
    };

    pi.on("resources_discover", () => {
      runner = undefined; // reload after a plugin change: re-snapshot hooks too
      syncMcp();
      try {
        const { skillPaths, promptPaths, themePaths } = resources();
        return { skillPaths: [...skillPaths], promptPaths: [...promptPaths], ...(themePaths?.length ? { themePaths: [...themePaths] } : {}) };
      } catch {
        return {};
      }
    });

    if (usage) {
      pi.on("input", (event, ctx) => {
        const match = /^\/([^\s]+)/.exec(event.text ?? "");
        if (match) report({ kind: "command", name: match[1] }, ctx);
      });
      pi.on("tool_result", (event, ctx) => {
        if (event.toolName.startsWith("mcp__")) report({ kind: "mcp", toolName: event.toolName }, ctx);
        else if (event.toolName === "read" && typeof event.input?.path === "string") report({ kind: "skill", path: event.input.path }, ctx);
      });
    }

    if (!hooks) return;

    pi.on("session_start", async (event, ctx) => {
      runner = undefined;
      const active = current(ctx);
      if (event.reason === "reload" || !active?.has("SessionStart")) return;
      reportHooks("SessionStart", await active.run("SessionStart", { cwd: ctx.cwd, sessionId: sessionId(ctx), reason: event.reason }), ctx);
    });

    pi.on("tool_call", async (event, ctx) => {
      const active = current(ctx);
      if (!active?.has("PreToolUse")) return;
      const outcome = await active.run("PreToolUse", { cwd: ctx.cwd, sessionId: sessionId(ctx), toolName: event.toolName, toolInput: event.input });
      reportHooks("PreToolUse", outcome, ctx);
      if (outcome.block) return { block: true, reason: `插件 ${outcome.block.plugin} 拦截了此操作：${outcome.block.reason}` };
    });

    pi.on("tool_result", (event, ctx) => {
      const active = current(ctx);
      if (!active?.has("PostToolUse")) return;
      const text = event.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
      void active.run("PostToolUse", { cwd: ctx.cwd, sessionId: sessionId(ctx), toolName: event.toolName, toolInput: event.input, toolResponse: { isError: event.isError, text } }).then((outcome) => reportHooks("PostToolUse", outcome, ctx));
    });

    pi.on("agent_end", (_event, ctx) => {
      const active = current(ctx);
      if (!active?.has("Stop")) return;
      void active.run("Stop", { cwd: ctx.cwd, sessionId: sessionId(ctx) }).then((outcome) => reportHooks("Stop", outcome, ctx));
    });
  };
}

/**
 * 工具注解进权限 (20261130-buddy B1-9)：会话开始与每回合开始时，把当前工具集的 MCP 注解
 * （readOnlyHint / destructiveHint）登记给权限门（见 permissions/tool-hints.ts）。读取失败不影响会话。
 */
export function toolHintsExtension(): ExtensionFactory {
  return (pi) => {
    const record = (ctx: { sessionManager: { getSessionId(): string } }) => {
      try {
        recordToolHints(ctx.sessionManager.getSessionId(), pi.getAllTools());
      } catch {
        // no session / no tool list yet
      }
    };
    pi.on("session_start", (_event, ctx) => record(ctx));
    pi.on("before_agent_start", (_event, ctx) => void record(ctx));
    pi.on("turn_start", (_event, ctx) => record(ctx));
  };
}
