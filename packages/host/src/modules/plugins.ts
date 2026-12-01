import { readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { migrateLegacy, migrationFailure, retireLegacyLoaders, type LegacySources } from "@openbuddy/services/plugins/migrate";
import type { PluginRecord } from "@openbuddy/services/plugins/registry";
import type { Handler, HostContext, HostModule } from "../module.js";

/**
 * `plugins` module (20261130-buddy B1-4)：统一插件注册表与本地/Git 市场。
 * 命令名沿用渲染端已在用的 `plugins_*` / `marketplace_*`；每次改动后 `engine.reload()`，
 * 让运行时扩展重新上报技能/指令目录、让 MCP 启停生效。
 */
type Action = Record<string, unknown>;
const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const actionOf = (p: Record<string, unknown>): Action =>
  p.action && typeof p.action === "object" && !Array.isArray(p.action) ? (p.action as Action) : {};

/** Same `code: message` shape the plugin service throws (codes are not in the closed ProtocolError list). */
const fail = (code: string, message: string): never => {
  throw Error(`${code}: ${message}`);
};

/** What the pre-plugin loaders serve today (B1-2 §7.1.10): settings, Pi packages and 连接器. */
export function legacySourcesOf(ctx: HostContext): LegacySources {
  const config = ctx.settings.config.read();
  const dir = ctx.settings.dir;
  const packages = (() => {
    try {
      return ctx.engine.extensionPackages().filter((pkg) => pkg.scope === "user");
    } catch {
      return [];
    }
  })();
  return {
    piDir: dir,
    skillPaths: [...config.skillPaths],
    disabledSkills: [...config.disabledSkills],
    extensionPaths: config.extensionPaths ?? [],
    extensionDisabled: config.extensionDisabled ?? [],
    extensionsEnabled: config.extensionsEnabled,
    piPackages: packages.map((pkg) => pkg.source),
    resolvePackage: (source) => packages.find((pkg) => pkg.source === source)?.installedPath,
    mcpServers: ctx.engine.mcp.list().map((server) => ({ name: server.name, enabled: server.enabled })),
    snapshotFiles: ["openbuddy.json", "mcp.json", "pi-settings.json"].map((file) => join(dir, file)),
  };
}

export function pluginsModule(ctx: HostContext): HostModule {
  const service = () => ctx.plugins();
  // 一次性迁移：旧加载器继续服务（legacyActive），注册表只登记归属；失败不影响旧路径，下次启动重试。
  try {
    migrateLegacy(service(), legacySourcesOf(ctx));
  } catch {
    /* recorded in migration-failed.json by migrateLegacy; old loaders keep working */
  }
  // 自动更新 (B4-1)：启动时把可信来源（含官方内置市场）里有新版本的插件更新掉，用户改过的文件保留。
  // 没有新版本、来源不可信或更新失败都不影响启动。
  try {
    if (service().autoUpdate().updated.length) void ctx.engine.reload().catch(() => {});
  } catch {
    /* retry on next start */
  }
  /** The action names a plugin by id or by display name (PluginsPanel sends `pluginName`). */
  const idOf = (a: Action) => {
    const key = str(a.pluginId) || str(a.pluginName);
    if (service().get(key)) return key;
    const byName = service().list().find((entry) => entry.name === key);
    if (!byName?.id) return fail("plugin_not_found", "找不到这个插件");
    return byName.id;
  };
  const changed = async <T>(fn: () => T | Promise<T>) => {
    const result = await fn();
    await ctx.engine.reload();
    return result;
  };
  /** Read a local `.zip` (插件导出包) for 预检 / 安装. */
  const readZip = (path: string): Buffer => {
    if (!path || !/\.zip$/i.test(path)) return fail("invalid_payload", "需要 .zip 文件路径");
    try {
      if (!statSync(path).isFile()) return fail("plugin_not_found", `找不到 zip 文件：${path}`);
      return readFileSync(path);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("plugin_not_found")) throw error;
      return fail("plugin_not_found", `找不到 zip 文件：${path}`);
    }
  };
  const summary = (record: PluginRecord) => ({ id: record.id, name: record.name, version: record.version, enabled: record.enabled, trusted: record.trusted, findings: record.findings });
  /** Installed plugin that came from this marketplace path (for 市场 → 卸载). */
  const installedFrom = (sourceUrlOrPath: string, relativePath: string) => {
    const source = service().sources().find((s) => s.path === sourceUrlOrPath || s.url === sourceUrlOrPath || s.name === sourceUrlOrPath);
    const record = service()
      .list()
      .map((entry) => (entry.id ? service().get(entry.id) : undefined))
      .find((r) => r && r.origin.kind === "marketplace" && r.origin.relativePath === relativePath && (!source || r.origin.marketplace === source.name));
    if (!record) return fail("plugin_not_found", "这个插件尚未安装");
    return record.id;
  };

  /** 迁移状态 (B1-2)：界面据此显示「交给插件接管」或「插件迁移未完成，可重试」。 */
  const migration = () => {
    const state = service().registry.read().migration;
    const failure = migrationFailure(service());
    return { done: !!state, legacyActive: state?.legacyActive ?? true, ...(state ? { at: state.at } : {}), ...(failure ? { failure } : {}) };
  };

  const commands: Record<string, Handler> = {
    plugins_list: () => ({ plugins: service().list(), migration: migration() }),
    /** 安装前预检：清单 + 门禁扫描结果，不写任何文件。 */
    plugins_inspect: (p) => {
      if (str(p.zipPath)) return service().inspectZip(readZip(str(p.zipPath)));
      if (str(p.sourceUrlOrPath)) return service().inspectFromSource(str(p.sourceUrlOrPath), str(p.pluginRelativePath));
      return service().inspect(str(p.path));
    },
    plugins_action: (p) => {
      const a = actionOf(p);
      const allowRisky = a.allowRisky === true;
      switch (a.type) {
        case "install":
          return changed(() => summary(service().install(str(a.path), { allowRisky })));
        case "install_zip": {
          const zipPath = str(a.zipPath);
          return changed(() => summary(service().installZip(readZip(zipPath), { allowRisky, name: basename(zipPath) })));
        }
        case "enable":
        case "disable":
          return changed(() => summary(service().setEnabled(idOf(a), a.type === "enable")));
        case "trust":
        case "untrust":
          return changed(() => summary(service().setTrusted(idOf(a), a.type === "trust")));
        case "rollback":
          return changed(() => summary(service().rollback(idOf(a), str(a.version))));
        case "update":
          return changed(async () => summary(await service().update(idOf(a), { allowRisky })));
        /** npm / git 来源 (B1-5)：npm 包名或 git 地址（https / ssh / owner/repo）。 */
        case "install_npm":
          return changed(async () => summary(await service().installNpm(str(a.spec), { allowRisky })));
        case "install_git":
          return changed(async () => summary(await service().installGit(str(a.url), { allowRisky })));
        /** 自动更新 (B4-1)：可信来源里有新版本的插件，保留用户改过的文件。 */
        case "auto_update":
          return changed(() => service().autoUpdate());
        case "uninstall":
          return changed(() => {
            service().uninstall(idOf(a));
            return { ok: true };
          });
        /** 组件单项开关 (B1-13)：`component` 形如 `skills/x` / `commands/x` / `mcp/x` / `hooks/<事件>`。 */
        case "set_component":
          return changed(() => {
            if (typeof a.enabled !== "boolean") return fail("invalid_payload", "需要 enabled");
            const record = service().setComponentEnabled(idOf(a), str(a.component), a.enabled);
            return { ...summary(record), disabledComponents: record.disabledComponents ?? [] };
          });
        /** 迁移后让注册表接管 (B1-2)：旧加载器不再代为服务已迁移的条目。迁移失败或未迁移时拒绝。 */
        case "retire_legacy":
          return changed(() => {
            if (migrationFailure(service())) return fail("migration_failed", "插件迁移未完成，请先重试迁移");
            if (!retireLegacyLoaders(service())) return fail("migration_missing", "还没有完成插件迁移");
            return { migration: migration() };
          });
        /** 重试迁移 (B1-2)：上次失败的那一步重新执行；成功后清掉失败记录。 */
        case "retry_migration":
          return changed(() => {
            // A failure left behind next to a recorded state (a forced re-run failed) must run again, not be skipped.
            migrateLegacy(service(), legacySourcesOf(ctx), { force: !!migrationFailure(service()) });
            return { migration: migration() };
          });
        default:
          return fail("invalid_payload", "未知的插件操作");
      }
    },
    /** 使用遥测 (B1-13)：本机 `<plugins>/usage.json` 里这个插件的总计数与每个组成部分的计数。 */
    plugins_usage_get: (p) => {
      const id = idOf({ pluginId: p.pluginId });
      return { pluginId: id, usage: service().usage().get(id) ?? { count: 0, lastUsedAt: 0, components: {} } };
    },
    /**
     * 分享导出 (B4-2)：门禁扫描通过才导出带签名的 zip；`destPath` 给定时写到该路径，
     * 否则只返回清单摘要。未通过返回 `ok: false` 与原因。
     */
    plugins_export: (p) => {
      const id = idOf({ pluginId: p.pluginId, pluginName: p.pluginName });
      const dest = str(p.destPath);
      if (dest && !/\.zip$/i.test(dest)) return fail("invalid_payload", "导出路径需要以 .zip 结尾");
      const result = service().exportPlugin(id, dest || undefined);
      if (!result.ok) return { ok: false, pluginId: id, reasons: result.reasons, findings: result.findings };
      const { manifest } = result;
      return {
        ok: true,
        pluginId: id,
        ...(result.path ? { path: result.path } : {}),
        bytes: result.zip.length,
        manifest: { plugin: manifest.plugin, digest: manifest.digest, fileCount: Object.keys(manifest.files).length, publicKey: manifest.signature.publicKey, createdAt: manifest.createdAt },
        findings: result.findings,
      };
    },
    marketplace_list: () => ({ sources: service().scanSources() }),
    marketplace_action: async (p) => {
      const a = actionOf(p);
      const source = str(a.sourceUrlOrPath);
      const rel = str(a.pluginRelativePath);
      const allowRisky = a.allowRisky === true;
      switch (a.type) {
        case "add_source":
          return service().addSource(str(a.url), { trusted: a.trusted === true });
        /** 可信来源开关 (B4-1)：可信来源里的插件可以自动更新。 */
        case "set_trusted":
          if (typeof a.trusted !== "boolean") return fail("invalid_payload", "需要 trusted");
          return service().setSourceTrusted(source, a.trusted);
        case "remove_source":
          service().removeSource(source);
          return { ok: true };
        case "refresh":
          await service().refresh(source || undefined);
          return { sources: service().scanSources() };
        case "install":
        case "update":
          return changed(() => summary(service().installFromSource(source, rel, { allowRisky })));
        case "uninstall":
          return changed(() => {
            service().uninstall(installedFrom(source, rel));
            return { ok: true };
          });
        default:
          return fail("invalid_payload", "未知的市场操作");
      }
    },
  };
  return { id: "plugins", commands };
}
