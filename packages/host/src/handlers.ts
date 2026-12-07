import { createSettings } from "@openbuddy/services/settings/settings";
import { KnowledgeToolService } from "@openbuddy/services/knowledge/tool";
import { NotifyChannelsService } from "@openbuddy/services/notifications/channels";
import { PiEngine } from "@openbuddy/engine/pi-engine";
import { pluginRuntimeExtension, toolHintsExtension } from "@openbuddy/engine/plugins/runtime-extension";
import { PluginService } from "@openbuddy/services/plugins/service";
import { registerBuiltinSkills } from "@openbuddy/services/plugins/builtin-skills";
import { applySkillRanking, shadowedSkillDirs } from "@openbuddy/services/plugins/skills";
import { pluginSkillRoots, sessionOffOf } from "@openbuddy/services/plugins/session-toggles";
import { sessionTogglesExtension } from "@openbuddy/engine/plugins/session-toggles";
import { join } from "node:path";
import type { Emit } from "@openbuddy/kernel";
import type { EngineOptions, Handler, HostContext } from "./module.js";
import { HOST_MODULES } from "./modules/index.js";
export type { EngineOptions, Handler, HostContext, HostModule } from "./module.js";
export async function createEngineHandlers(options: EngineOptions) {
  const settings = createSettings(options.userDataDir, options.safeStorage);
  // 通知渠道 (W4.6): approval / completion pushes leave the renderer and go out from here.
  const channels = new NotifyChannelsService(settings, { openExternal: (url) => options.shell.openExternal(url) });
  /** The session the user is reading; a turn that ends in another session still deserves a notice. */
  let currentSessionId: () => string | undefined = () => undefined;
  const emit: Emit = (event, payload) => {
    const redacted = settings.secrets.redact(payload);
    options.emit(event, redacted);
    if (event === "agent://permission" || event === "agent://session-status") channels.observe(event, redacted);
    if (event === "agent://session-status") {
      const data = (redacted ?? {}) as { sessionId?: string; status?: string };
      if (data.sessionId && data.status && data.status !== "running" && data.sessionId !== currentSessionId())
        options.emit("agent://background-notice", { sessionId: data.sessionId, status: data.status });
    }
  };
  // 统一插件 (20261130-buddy B1)：注册表的技能/指令目录经运行时扩展进入 Pi 的 resources_discover。
  // MCP 桥在首次使用时才读 engine.mcp（此时引擎已初始化）。
  let pluginService: PluginService | undefined;
  const plugins = (): PluginService =>
    (pluginService ??= (() => {
      const service = new PluginService(join(settings.dir, "plugins"), {
        registerFromPack: (servers) => engine.mcp.registerFromPack(servers),
        toggle: (name, enabled) => engine.mcp.toggle(name, enabled),
        delete: (name) => engine.mcp.delete(name),
      }, { builtinMarketplace: true });
      // WorkBuddy 内置技能包：复制到 <plugins>/builtin/ 并登记为 linked 插件（缺资源时跳过）。
      registerBuiltinSkills(service, options.builtinSkillsRoot);
      return service;
    })());
  // 内置技能目录 (B1-10)：随应用分发的 WorkBuddy 技能与「插件创建」物化到 <plugins>/builtin，
  // 老加载器看到的这些路径据此判为 builtin，排序时才不会被当成用户技能。
  const builtinRoots = [join(settings.dir, "plugins", "builtin"), ...(options.builtinSkillsRoot ? [options.builtinSkillsRoot] : [])];
  // Skills 打通 (B1-10): 同名技能只交给 Pi 生效的一份；被覆盖的注册表副本不再进入 resources_discover。
  const rankedPluginResources = () => {
    const resources = plugins().resources();
    try {
      const cwd = engine.currentCwd;
      return applySkillRanking(plugins(), resources, engine.skills.list(cwd), { cwd, builtinRoots });
    } catch {
      return resources;
    }
  };
  // 通用会话开关表 (B1-11): 本会话关掉的技能与插件（插件按根目录屏蔽其技能），每回合现读。
  const sessionOff = (id: string) => {
    const off = sessionOffOf(settings.config, id);
    return { skills: off.skills, skillRoots: off.plugins.length ? pluginSkillRoots(plugins(), off.plugins) : [] };
  };
  const engine: PiEngine = new PiEngine(
    settings,
    emit,
    (url) => options.shell.openExternal(url),
    [...(options.extensionFactories ?? []), pluginRuntimeExtension({ resources: () => rankedPluginResources(), mcp: () => plugins().pluginMcpServers(), hooks: () => plugins().hookRunner(), sessionOffPlugins: (id) => sessionOffOf(settings.config, id).plugins, usage: (event) => plugins().usage().record(event) }), toolHintsExtension(), sessionTogglesExtension(sessionOff)],
    undefined, // default pool limits
    options.shell.trash ? (path: string) => options.shell.trash!(path) : undefined,
    options.computerUse,
    options.browserUse,
    new KnowledgeToolService(settings),
  );
  // Skills 打通 (B1-10 运行时收尾): 输给同名另一份的技能目录不进会话，运行时与 skills_list 的「生效」一致。
  engine.skillShadows = (cwd) => shadowedSkillDirs(plugins(), plugins().resources(), engine.skills.list(cwd), { cwd, builtinRoots });
  // 统一插件 (B1-1a 收尾): 已启用且已信任插件的 Pi extension 随会话装载。
  engine.pluginExtensionPaths = () => plugins().resources().extensionPaths;
  await engine.initialize();
  currentSessionId = () => engine.currentSessionId;
  const update = (fn: (c: ReturnType<typeof settings.config.read>) => void) => {
    const c = settings.config.read();
    fn(c);
    settings.config.write(c);
  };
  // The commands live in the §5.3 modules (modules/*.ts), assembled in HOST_MODULES order.
  const handlers: Record<string, Handler> = {};
  const ctx: HostContext = { options, settings, emit, engine, update, servedCommands: () => Object.keys(handlers), plugins };
  for (const hostModule of HOST_MODULES.map((create) => create(ctx)))
    Object.assign(handlers, hostModule.commands);
  // Redact every successful IPC return; failures never include provider response bodies or keys.
  for (const [name, handler] of Object.entries(handlers))
    handlers[name] = async (p) => {
      try {
        return settings.secrets.redact(await handler(p));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw Error(String(settings.secrets.redact(message)));
      }
    };
  return { handlers, reload: () => engine.reload(), dispose: () => engine.shutdown(), previewRoots: () => engine.previewRoots(), exportHtml: (id: string, path: string) => engine.exportHtml(id, path), notificationsEnabled: () => settings.config.read().notifyPrefs?.system !== false };
}
