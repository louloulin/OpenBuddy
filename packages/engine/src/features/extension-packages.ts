import { DefaultPackageManager } from "@earendil-works/pi-coding-agent";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { buildAppPrompt } from "@openbuddy/services/apps/prompt";
import { readAppEntry } from "@openbuddy/services/apps/manifest";
import { collectApps, type InstalledPackage } from "@openbuddy/services/apps/catalog";
import { AppUsageStore, usageKey } from "@openbuddy/services/apps/usage";
import type { ExtensionPackageFilters, ExtensionPackagePreview, ExtensionResources } from "@openbuddy/protocol/extensions";
import type { Slot } from "../types.js";
import type { EngineContext } from "../engine-context.js";
import { inspectExtensions, packageResources, setPackageFilters, withPackageFilters } from "./extensions.js";

/**
 * 扩展包 / 应用 / 扩展中心的引擎方法 (W2.6 / S14–S17 / U4–U5)，从 pi-engine.ts 拆出（B0-5 行数门禁）。
 * 行为与原来一致：这些函数只读写宿主交给它们的字段与配置，类上的同名方法只是一行转发。
 */
export type ExtensionPackageHost = EngineContext & {
  readonly currentCwd: string;
  /** One package manager per cwd (Pi reads settings once at construction). */
  packageManagers: Map<string, DefaultPackageManager>;
  appUsage?: AppUsageStore;
};

export function extensionsConfig(host: ExtensionPackageHost) {
  const c = host.settings.config.read();
  return {
    enabled: c.extensionsEnabled ?? false,
    paths: c.extensionPaths ?? [],
    disabled: c.extensionDisabled ?? [],
    projectTrusted: host.trusted(host.currentCwd),
  };
}

/** 每个 cwd 一个包管理器；它持有的 SettingsManager 在创建时读一次设置，所以安装/卸载/更新后整表清空。 */
export function packageManager(host: ExtensionPackageHost, cwd = host.currentCwd) {
  let manager = host.packageManagers.get(cwd);
  if (!manager) {
    manager = new DefaultPackageManager({
      cwd,
      agentDir: host.settings.dir,
      settingsManager: host.settings.pi.manager(host.trusted(cwd)),
      // 桌面没有终端：git/npm 输出收进错误信息、git 不弹凭据提示（否则只剩 "failed with code 128"，§1.14）。
      commandOutput: "capture",
    });
    manager.setProgressCallback((event) => host.emit("agent://extension-progress", event));
    host.packageManagers.set(cwd, manager);
  }
  return manager;
}

export function extensionPackages(host: ExtensionPackageHost, cwd?: string) {
  const configured = host.settings.pi.manager(host.trusted(cwd ?? host.currentCwd)).getPackages();
  return withPackageFilters(packageManager(host, cwd).listConfiguredPackages(), configured);
}

/**
 * 当前应用的根 prompt (20261127-upup U4)。只读配置与包 manifest；没有选择应用 / 包已卸载时返回 undefined。
 */
export function appPrompt(host: ExtensionPackageHost, cwd?: string): string | undefined {
  const id = host.settings.config.read().currentAppId;
  if (!id) return undefined;
  const entry = appCatalog(host, cwd).apps.find((app) => app.id === id);
  return entry ? buildAppPrompt(entry) : undefined;
}

/** 已安装应用 (U5)：与宿主 `apps_list` 同一份 `collectApps()`。 */
export function appCatalog(host: ExtensionPackageHost, cwd?: string) {
  const packages = extensionPackages(host, cwd) as InstalledPackage[];
  return { apps: collectApps(packages), packages };
}

/**
 * 应用使用统计 (U5 / UP-6.4)：按工具的来源包（Pi `ToolInfo.sourceInfo.source`）记最近使用日。
 * 内置工具与本地扩展没有包来源，不记；任何异常都吞掉（统计绝不影响一次工具调用）。
 */
export function recordToolUse(host: ExtensionPackageHost, slot: Slot, toolName: string): void {
  try {
    const cache = (slot.toolSources ??= new Map<string, string | null>());
    let source = cache.get(toolName);
    if (source === undefined) {
      const info = slot.session.getAllTools().find((tool) => tool.name === toolName);
      const packages = extensionPackages(host, slot.session.sessionManager.getCwd()) as InstalledPackage[];
      const where = info?.sourceInfo;
      // 先按 Pi 记的包来源匹配；本地/改写过的来源再按扩展文件是否在包目录里匹配。
      const inside = (path: string | undefined, dir: string | undefined) => !!path && !!dir && (path === dir || path.startsWith(`${dir}/`));
      const pkg = where
        ? packages.find((item) => item.source === where.source) ??
          packages.find((item) => inside(where.path, item.installedPath) || inside(where.baseDir, item.installedPath))
        : undefined;
      source = pkg ? usageKey(pkg) : null;
      cache.set(toolName, source);
    }
    if (source) (host.appUsage ??= new AppUsageStore(host.settings.dir)).touch(source);
  } catch {
    /* 统计失败不影响工具调用 */
  }
}

/** 包资源开关 (S17): write Pi's object-form filters, then rebuild sessions so loading changes apply. */
export async function setExtensionPackageResources(host: ExtensionPackageHost, source: string, resources: ExtensionPackageFilters, cwd?: string) {
  const root = cwd ?? host.currentCwd;
  await setPackageFilters(host, source, resources, root);
  host.packageManagers.delete(root);
  return extensionPackages(host, cwd);
}

export async function installExtensionPackage(host: ExtensionPackageHost, source: string, cwd?: string) {
  // 本地路径统一成绝对路径再入库：Pi 会把相对路径按当时 cwd 记下来，换个目录就解析不到（UP-0 实测）。
  const raw = source.trim();
  const normalized = /^file:\/\//i.test(raw)
    ? resolve(decodeURIComponent(raw.replace(/^file:\/\/+/i, "/")))
    : /^(npm:|git:|https?:|ssh:|github:)/i.test(raw)
      ? raw
      : resolve(raw);
  await packageManager(host, cwd).installAndPersist(normalized);
  // Pi 把本地包按"安装时的 cwd"记成相对路径；这里把这一条改回绝对路径后重载（UP-2.5 实测）。
  try {
    const manager = host.settings.pi.manager(host.trusted(cwd ?? host.currentCwd));
    const entries = manager.getPackages() as Array<string | { source: string }>;
    const isLocal = (entry: string | { source: string }) =>
      !/^(npm:|git:|https?:|ssh:|github:|file:)/i.test(typeof entry === "string" ? entry : entry.source);
    const absolute = normalized;
    const next = entries.map((entry) => {
      const source = typeof entry === "string" ? entry : entry.source;
      if (!isLocal(entry)) return entry;
      const tail = absolute.split(/[\\/]/).slice(-2).join("/");
      return source.endsWith(tail) ? absolute : entry;
    });
    manager.setPackages(next as never);
  } catch { /* 兼容性兜底：改不动就按 Pi 原样 */ }
  host.packageManagers.clear();
  host.extensionsDirty = true;
  await host.reload();
  return extensionPackages(host, cwd);
}

export async function removeExtensionPackage(host: ExtensionPackageHost, source: string, cwd?: string) {
  await packageManager(host, cwd).removeAndPersist(source);
  host.packageManagers.clear();
  host.extensionsDirty = true;
  await host.reload();
  return extensionPackages(host, cwd);
}

export async function updateExtensionPackages(host: ExtensionPackageHost, source?: string, cwd?: string) {
  await packageManager(host, cwd).update(source);
  host.packageManagers.clear();
  host.extensionsDirty = true;
  await host.reload();
  return extensionPackages(host, cwd);
}

/** 安装前预览 (W2.6 P2): resolve into a temporary folder, inspect, then throw it away. */
export async function previewExtensionPackage(host: ExtensionPackageHost, source: string, cwd?: string): Promise<ExtensionPackagePreview> {
  const root = cwd ?? host.currentCwd;
  const resolved = await packageManager(host, root).resolveExtensionSources([source], { temporary: true });
  const reports = await inspectExtensions(host, resolved.extensions.map((entry) => entry.path), root);
  // UP-2.5：预演目录里读 `pi.app`，确认卡据此展示应用名、分类与工具策略。
  const first = [...resolved.extensions, ...resolved.skills, ...resolved.prompts][0]?.metadata;
  const pkgRoot = first?.packageRoot ?? first?.baseDir;
  const entry = pkgRoot ? readAppEntry(pkgRoot) : null;
  const app = entry && entry.kind !== "extension"
    ? {
        name: entry.name,
        ...(entry.version ? { version: entry.version } : {}),
        kind: entry.kind,
        ...(entry.tagline ? { tagline: entry.tagline } : {}),
        ...(entry.category ? { category: entry.category } : {}),
        ...(entry.toolPolicy ? { toolPolicy: entry.toolPolicy } : {}),
        scenes: entry.sceneList?.length ?? 0,
      }
    : undefined;
  return {
    ...(app ? { app } : {}),
    source,
    extensions: reports.map((report) => ({ path: report.path, tools: report.tools, commands: report.commands, shortcuts: report.shortcuts, error: report.error })),
    skills: resolved.skills.map((entry) => entry.path),
    prompts: resolved.prompts.map((entry) => entry.path),
    failures: (resolved.installFailures ?? []).map((failure) => ({ source: failure.source, message: failure.message })),
  };
}

export function extensionUpdates(host: ExtensionPackageHost, cwd?: string) {
  return packageManager(host, cwd).checkForAvailableUpdates();
}

/** What configured packages contribute (S15): Pi resolves each package; missing sources are skipped. */
export async function extensionResources(host: ExtensionPackageHost, cwd?: string): Promise<ExtensionResources> {
  return packageResources(await packageManager(host, cwd).resolve(async () => "skip"));
}

/** 扩展中心 (W2.6): the configured paths plus what each one registers and why it failed. */
export async function extensionsList(host: ExtensionPackageHost, cwd?: string) {
  const cfg = extensionsConfig(host);
  const items = await inspectExtensions(host, cfg.paths, cwd ?? host.currentCwd);
  return {
    ...cfg,
    items: items.map((item) => ({ ...item, enabled: !cfg.disabled.includes(item.path) })),
    errors: host.extensionErrors,
  };
}

/** Preview one path in an isolated loader before it is added (W2.6). */
export async function extensionsInspect(host: ExtensionPackageHost, path: string, cwd?: string) {
  const [report] = await inspectExtensions(host, [path], cwd ?? host.currentCwd);
  return report;
}

export async function configureExtensions(host: ExtensionPackageHost, action: "add" | "remove" | "enabled", value: string | boolean) {
  const previous = host.settings.config.read(),
    next = structuredClone(previous);
  if (action === "enabled") next.extensionsEnabled = value as boolean;
  else {
    const path = action === "add" ? await realpath(value as string) : (value as string);
    if (action === "add") {
      const { stat } = await import("node:fs/promises");
      const s = await stat(path);
      if (!s.isDirectory() && !/\.(ts|js|mjs|cjs)$/.test(path)) throw new Error("invalid_extension_path");
      // Load it alone first: a broken extension is refused here, instead of breaking every session (W2.6).
      const report = await extensionsInspect(host, path);
      if (!report.ok) throw new Error(`extension_load_failed: ${report.error}`);
    }
    next.extensionPaths = (next.extensionPaths ?? []).filter((p) => p !== path);
    if (action === "add") next.extensionPaths.push(path);
    // A removed path also leaves the disabled list; a re-added one starts enabled again.
    next.extensionDisabled = (next.extensionDisabled ?? []).filter((p) => p !== path);
  }
  host.settings.config.write(next);
  host.extensionsDirty = true;
  try {
    await host.reload();
  } catch (error) {
    host.settings.config.write(previous);
    try {
      await host.reload();
    } catch {
      /* Preserve the original load failure. */
    }
    throw error;
  }
  return extensionsConfig(host);
}

/** 开关单个扩展（W2.6）：禁用只写入 extensionDisabled，不改动已配置的路径。 */
export async function setExtensionPathEnabled(host: ExtensionPackageHost, path: string, enabled: boolean) {
  // Configured paths are canonical (`configureExtensions` realpaths on add); match them.
  try { path = await realpath(path); } catch { /* already gone: keep the given path */ }
  const previous = host.settings.config.read(),
    next = structuredClone(previous);
  const disabled = (next.extensionDisabled ?? []).filter((p) => p !== path);
  if (!enabled) disabled.push(path);
  next.extensionDisabled = disabled;
  host.settings.config.write(next);
  host.extensionsDirty = true;
  try {
    await host.reload();
  } catch (error) {
    host.settings.config.write(previous);
    try {
      await host.reload();
    } catch {
      /* Preserve the original load failure. */
    }
    throw error;
  }
  return extensionsList(host);
}
