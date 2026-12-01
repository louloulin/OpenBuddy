import { bool, text } from "@openbuddy/services/settings/settings";
import { ExtensionRegistryService } from "@openbuddy/services/extensions/registry";
import { MIGRATED_EXTENSIONS_ID } from "@openbuddy/services/plugins/migrate";
import { resolve } from "node:path";
import type { ExtensionPackageFilters } from "@openbuddy/protocol/extensions";
import type { Handler, HostContext, HostModule } from "../module.js";
/** Optional text payload (absent, null and "" all mean "not supplied"). */
const opt = (value: unknown) => (typeof value === "string" && value ? value : undefined);
/** §5.3 `extensions` module. Pi extension configuration + 扩展中心 (W2.6). */
export function extensionsModule(ctx: HostContext): HostModule {
  const { engine } = ctx;
  // Pi 包市场 (S15): the public npm registry, filtered by Pi's `pi-package` keyword.
  const registry = new ExtensionRegistryService({ ...(ctx.options.fetchImpl ? { fetchImpl: ctx.options.fetchImpl } : {}) });
  /**
   * 扩展旧命令的薄适配层 (B1-12 D-9a)：`openbuddy.json` 仍是权威，写完把活动路径镜像进
   * `migrated-extensions` 插件，使 `plugins_list` / 插件详情与扩展中心一致。`legacyActive` 时旧加载器
   * 仍服务这些路径，注册表只用于展示；B4-5 删除适配层时一并移除。
   */
  const mirrorExtensions = async (cwd?: string) => {
    let service: ReturnType<HostContext["plugins"]>;
    try {
      service = ctx.plugins();
    } catch {
      return; // registry unavailable: openbuddy.json remains the only source
    }
    try {
      const list = await engine.extensionsList(cwd);
      const active = list.items.filter((item) => item.enabled).map((item) => resolve(item.path));
      const existing = service.get(MIGRATED_EXTENSIONS_ID);
      if (!existing && active.length === 0) return;
      service.link({
        id: MIGRATED_EXTENSIONS_ID,
        name: "我的扩展",
        source: "openbuddy",
        origin: { kind: "migrated", path: "openbuddy.json#extensionPaths" },
        extensions: active,
        enabled: list.enabled,
        trusted: true,
      });
      // `link()` keeps the previous whole switch; mirror the master switch explicitly.
      if (service.get(MIGRATED_EXTENSIONS_ID)?.enabled !== list.enabled) service.setEnabled(MIGRATED_EXTENSIONS_ID, list.enabled);
      // The engine reload for the old config ran before this mirror; reload again so the runtime
      // extension sees the registry's new path list (otherwise a disabled path lingers loaded).
      await engine.reload();
    } catch {
      // best effort: a broken mirror must not fail the user's extension edit
    }
  };
  const commands: Record<string, Handler> = {
    /**
     * 扩展中心 (W2.6 / B1-12 D-9a): configured paths + what each registers, each marked enabled or not.
     * Enabled + trusted plugins' Pi extensions join the list (they are not in `openbuddy.json`), so the
     * runtime view matches the registry's active extension paths.
     */
    agent_extensions_list: async (p) => {
      const base = await engine.extensionsList(opt(p.cwd));
      if (!base.enabled) return base;
      let registryPaths: string[];
      try {
        registryPaths = ctx.plugins().resources().extensionPaths;
      } catch {
        return base;
      }
      const known = new Set(base.items.map((item) => resolve(item.path)));
      const extra = registryPaths.filter((path) => !known.has(resolve(path))).map((path) => ({ path, enabled: true }));
      return extra.length ? { ...base, items: [...base.items, ...extra] } : base;
    },
    agent_extensions_inspect: (p) => engine.extensionsInspect(text(p.path), opt(p.cwd)),
    agent_extensions_add: async (p) => {
      const result = await engine.configureExtensions("add", text(p.path));
      await mirrorExtensions(opt(p.cwd));
      return result;
    },
    agent_extensions_remove: async (p) => {
      const result = await engine.configureExtensions("remove", text(p.path));
      await mirrorExtensions(opt(p.cwd));
      return result;
    },
    agent_extensions_set_enabled: async (p) => {
      const result = await engine.configureExtensions("enabled", bool(p.enabled));
      await mirrorExtensions(opt(p.cwd));
      return result;
    },
    /** Per-extension switch (W2.6): disabled paths stay configured but are not loaded. */
    agent_extensions_set_path_enabled: async (p) => {
      const result = await engine.setExtensionPathEnabled(text(p.path), bool(p.enabled));
      await mirrorExtensions(opt(p.cwd));
      return result;
    },
    // 扩展包 (W2.6 P2 / S14): npm / git sources through Pi's DefaultPackageManager.
    agent_extensions_packages: (p) => engine.extensionPackages(opt(p.cwd)),
    agent_extensions_install_package: (p) =>
      engine.installExtensionPackage(text(p.source, "source"), opt(p.cwd)),
    agent_extensions_remove_package: (p) =>
      engine.removeExtensionPackage(text(p.source, "source"), opt(p.cwd)),
    agent_extensions_update_packages: (p) =>
      engine.updateExtensionPackages(opt(p.source), opt(p.cwd)),
    agent_extensions_preview_package: (p) =>
      engine.previewExtensionPackage(text(p.source, "source"), opt(p.cwd)),
    agent_extensions_check_updates: (p) => engine.extensionUpdates(opt(p.cwd)),
    // Pi 包市场与包资源 (S15): real npm search results + what installed packages contribute.
    agent_extensions_search_registry: (p) =>
      registry.search(typeof p.query === "string" ? p.query : "", { from: typeof p.offset === "number" ? p.offset : 0 }),
    // 包详情 (E1): integrity / 维护者 / 发布时间 / git commit —— 审查一个包的真实依据。
    agent_extensions_package_details: (p) => registry.details(text(p.name, "name")),
    agent_extensions_resources: (p) => engine.extensionResources(opt(p.cwd)),
    // 包资源开关 (S17): the payload is validated by the protocol before reaching here.
    agent_extensions_set_package_resources: (p) =>
      engine.setExtensionPackageResources(text(p.source, "source"), p.resources as ExtensionPackageFilters, opt(p.cwd)),
  };
  return { id: "extensions", commands };
}
