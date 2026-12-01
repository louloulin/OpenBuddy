import { bool, text } from "@openbuddy/services/settings/settings";
import { ConnectorCatalogService } from "@openbuddy/services/mcp/catalog";
import { applyImports, scanImports, syncManualConnectors, type ImportEnv, type ImportSelection } from "@openbuddy/services/plugins/connectors";
import type { McpProjectServers, SessionTogglesState } from "@openbuddy/protocol/dto";
import { sessionOffOf, setSessionToggle } from "@openbuddy/services/plugins/session-toggles";
import { observedSkills } from "@openbuddy/engine/plugins/session-toggles";
import { homedir } from "node:os";
import type { Handler, HostContext, HostModule } from "../module.js";
/** §5.3 `mcp` module. MCP servers, config file, test-connect and OAuth sign-in (pii W2.4). */
export function mcpModule(ctx: HostContext): HostModule {
  const { engine } = ctx;
  const catalog = new ConnectorCatalogService();
  const catalogIds = () => catalog.catalog().connectors.map((item) => item.id);
  /**
   * 一切 MCP 都属于某个插件 (20261130-buddy B1-9)：手动改动后为无主服务器合成 `origin: "user"` 的连接器插件，
   * 删掉的服务器从手动/导入连接器插件里移除。注册表出错不影响连接器本身的读写。
   */
  const syncOwners = () => {
    try {
      syncManualConnectors(ctx.plugins(), engine.mcp.list().map((server) => server.name), engine.mcp.path, catalogIds());
    } catch {
      /* the registry is advisory for 连接器 */
    }
  };
  const togglesOf = (sessionId: string): SessionTogglesState => {
    const off = sessionOffOf(ctx.settings.config, sessionId);
    let skills: Array<{ name: string; description?: string }> = observedSkills(sessionId) ?? [];
    if (!observedSkills(sessionId)) {
      try {
        skills = engine.skills.list(engine.currentCwd).filter((skill) => skill.enabled);
      } catch {
        skills = [];
      }
    }
    let plugins: Array<{ id: string; name: string }> = [];
    try {
      plugins = ctx.plugins().list().flatMap((entry) => (entry.id && entry.enabled ? [{ id: entry.id, name: entry.name }] : []));
    } catch {
      plugins = [];
    }
    return {
      sessionId,
      mcp: engine.sessionMcp(sessionId).servers,
      skills: skills.map((skill) => ({ name: skill.name, ...(skill.description ? { description: skill.description } : {}), enabled: !off.skills.includes(skill.name) })),
      plugins: plugins.map((plugin) => ({ ...plugin, enabled: !off.plugins.includes(plugin.id) })),
    };
  };
  const importEnv = (p: Record<string, unknown>): ImportEnv => ({
    // Tests point the wizard at a fixture home; the renderer never chooses which files are read.
    home: process.env.OPENBUDDY_MCP_IMPORT_HOME || homedir(),
    ...(typeof p.cwd === "string" && p.cwd ? { cwd: p.cwd } : {}),
    ...(process.env.APPDATA ? { appData: process.env.APPDATA } : {}),
    ...(process.env.CODEX_HOME ? { codexHome: process.env.CODEX_HOME } : {}),
  });
  const selections = (value: unknown): ImportSelection[] => {
    if (!Array.isArray(value) || !value.length) throw Error("invalid_payload: items");
    return value.map((item) => {
      const it = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      if (typeof it.source !== "string" || typeof it.name !== "string") throw Error("invalid_payload: items");
      return { source: it.source as ImportSelection["source"], name: it.name, ...(typeof it.path === "string" ? { path: it.path } : {}) };
    });
  };
  const commands: Record<string, Handler> = {
    mcp_list: () => {
      let owners = new Map<string, string>();
      let records: Record<string, { trusted: boolean }> = {};
      try {
        owners = ctx.plugins().mcpOwners();
        records = ctx.plugins().registry.read().plugins;
      } catch {
        /* no registry yet */
      }
      return engine.mcp.list().map((server) => {
        const pluginId = owners.get(server.name);
        if (!pluginId) return server;
        return { ...server, source: `plugin:${pluginId}`, pluginId, ...(records[pluginId] && !records[pluginId].trusted ? { untrusted: true } : {}) };
      });
    },
    /** 导入向导第一步 (B1-9)：只读扫描外部客户端配置，列出可导入的服务器。 */
    mcp_import_scan: (p) => scanImports(importEnv(p), engine.mcp.list().map((server) => server.name)),
    /** 导入向导第二步：勾选的服务器以停用状态写入连接器，每个合成一个未信任的连接器插件。 */
    mcp_import_apply: async (p) => {
      const result = applyImports(ctx.plugins(), engine.mcp, importEnv(p), selections(p.items));
      if (result.imported.length) await engine.reload();
      return result;
    },
    /** 项目级 MCP (B1-9)：`.pi/mcp.json` / `.mcp.json` 的来源与是否已因项目受信任而加载。 */
    mcp_project_list: (p) => {
      const cwd = text(p.cwd);
      const project = engine.mcp.projectServers(cwd);
      const global = new Set(engine.mcp.list().map((server) => server.name));
      const result: McpProjectServers = {
        cwd,
        trusted: project.trusted,
        servers: project.servers.map((server) => ({
          name: server.name,
          transport: typeof server.config.command === "string" ? "stdio" : "streamable_http",
          target: String(server.config.command ?? server.config.url ?? ""),
          source: server.source,
          shadowed: global.has(server.name),
        })),
        errors: project.errors,
      };
      return result;
    },
    mcp_config_path: () => engine.mcp.path,
    mcp_config_read: () => engine.mcp.read(),
    mcp_config_save: async (p) => {
      engine.mcp.save(text(p.content));
      syncOwners();
      await engine.reload();
    },
    mcp_upsert: async (p) => {
      engine.mcp.upsert(p.server);
      syncOwners();
      await engine.reload();
    },
    mcp_delete: async (p) => {
      engine.mcp.delete(text(p.name));
      syncOwners();
      await engine.reload();
    },
    mcp_toggle: async (p) => {
      engine.mcp.toggle(text(p.name), bool(p.enabled));
      await engine.reload();
    },
    /** 测试连接 (W2.4): one real connect + tool listing; no session needed. */
    mcp_test: (p) => engine.mcp.testConnect(text(p.name)),
    // 延迟暴露 (W2.4 P2 / S11): all servers switch together; advanced JSON can override one server.
    mcp_deferred_get: () => ({ deferred: engine.mcp.usesDeferred() }),
    mcp_deferred_set: async (p) => {
      if (typeof p.deferred !== "boolean") throw Error("invalid_payload: deferred");
      const deferred = engine.mcp.setDeferred(p.deferred);
      await engine.reload();
      return { deferred };
    },
    // Sign-in no longer requires an open task (W2.4): the session id only tags the request so a
    // closing session can cancel its own pending sign-in.
    mcp_auth_trigger: async (p) => {
      const id = typeof p.sessionId === "string" ? p.sessionId : "";
      const result = await engine.mcp.signIn(id, text(p.serverName));
      if (result.status === "authenticated") await engine.reload();
      return result;
    },
    mcp_auth_status: (p) => {
      const id = typeof p.sessionId === "string" ? p.sessionId : "";
      if (id && !engine.has(id)) throw Error("会话未加载");
      return engine.mcp.authStatus();
    },
    // 授权尝试 (B3a): begin returns immediately; closing the modal cancels through `mcp_auth_cancel`.
    mcp_auth_begin: (p) => {
      const id = typeof p.sessionId === "string" ? p.sessionId : "";
      return engine.mcp.authBegin(id, text(p.serverName));
    },
    mcp_auth_attempt: (p) => engine.mcp.authAttempt(text(p.id)) ?? null,
    mcp_auth_attempts: (p) => {
      const id = typeof p.sessionId === "string" ? p.sessionId : undefined;
      return engine.mcp.authAttempts(id);
    },
    mcp_auth_cancel: (p) => engine.mcp.authCancelAttempt(text(p.id)),
    // 连接器目录 (W2.4 P2): built-in catalog with real MCP config templates.
    connectors_default_root: () => catalog.root,
    connectors_list_roots: () => [catalog.root],
    connectors_load: () => catalog.catalog(),
    connectors_read_mcp_config: (p) => catalog.mcpConfig(text(p.source)),
    // No local icon files: the UI falls back to the first letter.
    connectors_icon: () => "",
    // 本任务连接器开关 (W2.4 P2).
    session_mcp_get: (p) => engine.sessionMcp(text(p.sessionId)),
    session_mcp_set: (p) => engine.setSessionMcp(text(p.sessionId), text(p.name), bool(p.enabled)),
    // 通用会话开关表 (20261130-buddy B1-11): MCP 委托 session_mcp（重载本会话），技能/插件下一回合生效。
    session_toggles_get: (p) => togglesOf(text(p.sessionId)),
    session_toggles_set: async (p) => {
      const sessionId = text(p.sessionId);
      const name = text(p.name);
      const enabled = bool(p.enabled);
      if (p.kind === "mcp") await engine.setSessionMcp(sessionId, name, enabled);
      else if (p.kind === "plugin") {
        if (!ctx.plugins().get(name)) throw new Error(`plugin_not_found: ${name}`);
        setSessionToggle(ctx.settings.config, sessionId, "plugin", name, enabled);
      } else if (p.kind === "skill") setSessionToggle(ctx.settings.config, sessionId, "skill", name, enabled);
      else throw new Error("invalid_payload: kind");
      return togglesOf(sessionId);
    },
  };
  return { id: "mcp", commands };
}
