import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { MarketplaceScanResult } from "@openbuddy/protocol/dto";
import { hasExecutableParts, readPluginManifest, within, type PluginManifest } from "./manifest.js";
import { BUILTIN_MARKETPLACE_NAME, materializeBuiltinMarketplace } from "./builtin-marketplace.js";
import { scanMarketplaceSource } from "./market.js";
import type { MarketplaceSource, PluginRecord } from "./registry.js";
import type { PluginRegistry } from "./registry.js";
import { parseGitSource } from "./git-source.js";
import { execDigestOf, fail, safeVersion, type AutoUpdateResult, type InstallOptions, type PluginExec } from "./service-shared.js";

/**
 * 市场源与自动更新 (20261130-buddy B1-5 / B4-1) 从 service.ts 拆出：
 * 添加/移除/刷新来源、可信开关、自动更新与市场扫描。service 只保留注册表与安装语义。
 */
export interface MarketplaceHost {
  root: string;
  registry: PluginRegistry;
  exec: PluginExec;
  /** List the OpenBuddy 官方内置市场 (B4-3) among the sources. */
  builtinMarketplace: boolean;
  /** Materialized built-in source, cached for the lifetime of the service. */
  builtinSource?: MarketplaceSource;
  install(path: string, options?: InstallOptions): PluginRecord;
  rootOf(record: PluginRecord): string | undefined;
  edits(id: string): { changed: string[]; added: string[]; removed: string[] };
  syncMcp(record: PluginRecord, manifest?: PluginManifest): void;
}

const marketplaceDir = (host: MarketplaceHost, name: string) => join(host.root, "marketplaces", name);

/**
 * Registered sources; with `builtinMarketplace` the OpenBuddy 官方内置市场 (B4-3) comes first:
 * 每次启动从内置模板物化到 `<plugins>/builtin-marketplace/`，可信、不可删除。
 */
export function marketplaceSources(host: MarketplaceHost): MarketplaceSource[] {
  const registered = host.registry.read().marketplaces;
  if (!host.builtinMarketplace) return registered;
  host.builtinSource ??= {
    name: BUILTIN_MARKETPLACE_NAME,
    path: materializeBuiltinMarketplace(join(host.root, "builtin-marketplace")),
    builtin: true,
    trusted: true,
  };
  return [host.builtinSource, ...registered.filter((source) => source.name !== BUILTIN_MARKETPLACE_NAME)];
}

/**
 * Add a local directory or a git address (shallow clone into `marketplaces/<name>`).
 * git 地址支持 https / ssh / `owner/repo` 简写三种写法 (B1-5)，见 `parseGitSource`。
 */
export async function addMarketplaceSource(
  host: MarketplaceHost,
  pathOrUrl: string,
  options: { trusted?: boolean } = {},
): Promise<MarketplaceSource> {
  const value = pathOrUrl.trim();
  if (!value) fail("marketplace_invalid", "市场地址不能为空");
  if (value.startsWith("-")) fail("marketplace_invalid", "非法的市场地址");
  const git = parseGitSource(value);
  if (!git && /^(?:https?:\/\/|git@|ssh:\/\/)/.test(value)) fail("marketplace_invalid", `无法识别的 git 地址：${value}`);
  const rawName = git ? git.name : basename(value.replace(/\.git$/, "").replace(/[\\/]+$/, ""));
  const name =
    rawName
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "marketplace";
  if (marketplaceSources(host).some((source) => source.name === name || (git && source.url === git.url) || (!git && source.path === resolve(value))))
    fail("marketplace_exists", `市场已存在：${name}`);
  let source: MarketplaceSource;
  if (git) {
    const dir = marketplaceDir(host, name);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dirname(dir), { recursive: true });
    await host.exec("git", ["clone", "--depth", "1", "--", git.url, dir], { timeout: 120_000 });
    source = { name, path: dir, url: git.url };
  } else {
    const dir = resolve(value);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) fail("marketplace_not_found", `目录不存在：${value}`);
    source = { name, path: dir };
  }
  if (options.trusted) source.trusted = true;
  host.registry.update((file) => void file.marketplaces.push(source));
  return source;
}

export function removeMarketplaceSource(host: MarketplaceHost, nameOrPath: string): void {
  const source = findMarketplaceSource(host, nameOrPath);
  if (source.builtin) fail("marketplace_builtin", "官方内置市场不能删除");
  if (source.url && within(join(host.root, "marketplaces"), source.path)) rmSync(source.path, { recursive: true, force: true });
  host.registry.update((file) => void (file.marketplaces = file.marketplaces.filter((item) => item.name !== source.name)));
}

/** 设为可信来源 (B4-1)：其中已安装的插件会被 `autoUpdate` 自动更新。内置市场始终可信。 */
export function setMarketplaceSourceTrusted(host: MarketplaceHost, nameOrPath: string, trusted: boolean): MarketplaceSource {
  const source = findMarketplaceSource(host, nameOrPath);
  if (source.builtin) return source;
  return host.registry.update((file) => {
    const item = file.marketplaces.find((entry) => entry.name === source.name) ?? fail("marketplace_not_found", `市场不存在：${nameOrPath}`);
    if (trusted) item.trusted = true;
    else delete item.trusted;
    return item;
  });
}

/** `git pull` for cloned sources; local directories are re-read on every scan anyway. */
export async function refreshMarketplaces(host: MarketplaceHost, nameOrPath?: string): Promise<void> {
  const targets = nameOrPath ? [findMarketplaceSource(host, nameOrPath)] : marketplaceSources(host);
  for (const source of targets)
    if (source.url)
      await host.exec("git", ["-C", source.path, "pull", "--ff-only"], { timeout: 120_000 });
}

/**
 * 自动更新 (B4-1)：只处理来自可信来源（内置市场或用户标记可信的市场）且有新版本的插件。
 * 用户改过 / 新加的文件（与安装时 fileHashes 比对）原样保留到新版本里；保留的文件让可执行部分
 * 摘要变了就撤销信任。门禁扫描不通过的更新跳过。
 */
export function autoUpdatePlugins(host: MarketplaceHost): AutoUpdateResult {
  const result: AutoUpdateResult = { updated: [], skipped: [] };
  const sources = marketplaceSources(host);
  for (const record of Object.values(host.registry.read().plugins)) {
    if (record.origin.kind !== "marketplace" || record.linked || !record.origin.relativePath) continue;
    const skip = (reason: string) => void result.skipped.push({ id: record.id, reason });
    const source = sources.find((item) => item.name === record.origin.marketplace);
    if (!source) {
      skip("来源市场已移除");
      continue;
    }
    if (!source.builtin && !source.trusted) {
      skip("来源未设为可信");
      continue;
    }
    const dir = resolve(source.path, record.origin.relativePath);
    if (!within(source.path, dir)) {
      skip("插件路径越界");
      continue;
    }
    let manifest: PluginManifest;
    try {
      manifest = readPluginManifest(dir);
    } catch {
      skip("来源里找不到这个插件");
      continue;
    }
    if (manifest.id !== record.id || safeVersion(manifest.version) === record.version) continue;
    const oldRoot = host.rootOf(record);
    const edits = host.edits(record.id);
    const kept = [...edits.changed, ...edits.added];
    const saved = new Map<string, Buffer>();
    if (oldRoot) for (const rel of kept) saved.set(rel, readFileSync(join(oldRoot, rel)));
    let next: PluginRecord;
    try {
      next = host.install(dir, { origin: { ...record.origin, path: dir } });
    } catch (error) {
      skip(error instanceof Error ? error.message : String(error));
      continue;
    }
    const newRoot = host.rootOf(next);
    if (newRoot && saved.size) {
      for (const [rel, bytes] of saved) {
        const out = resolve(newRoot, rel);
        if (!within(newRoot, out)) continue;
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, bytes);
      }
      // fileHashes stay the upstream ones, so the kept files still count as 用户改过.
      const restored = readPluginManifest(newRoot);
      const digest = execDigestOf(restored, newRoot);
      if (digest !== next.execDigest) {
        next = host.registry.update((file) => {
          const item = file.plugins[next.id];
          item.execDigest = digest;
          item.trusted = !hasExecutableParts(restored);
          return item;
        });
        host.syncMcp(next, restored);
      }
    }
    result.updated.push({ id: record.id, from: record.version, to: next.version, keptEdits: kept });
  }
  return result;
}

export function findMarketplaceSource(host: MarketplaceHost, nameOrPath: string): MarketplaceSource {
  return (
    marketplaceSources(host).find(
      (item) => item.name === nameOrPath || item.path === nameOrPath || item.url === nameOrPath || item.path === resolve(nameOrPath),
    ) ?? fail("marketplace_not_found", `市场不存在：${nameOrPath}`)
  );
}

/** `marketplace_list`: every source with install status per plugin. */
export function scanMarketplaceSources(host: MarketplaceHost): MarketplaceScanResult[] {
  const installed = host.registry.read().plugins;
  return marketplaceSources(host).map((source) => scanMarketplaceSource(source, installed));
}

/** Install / update one plugin from a source. */
export function installFromMarketplace(
  host: MarketplaceHost,
  sourceUrlOrPath: string,
  relativePath: string,
  options: Omit<InstallOptions, "origin"> = {},
): PluginRecord {
  const source = findMarketplaceSource(host, sourceUrlOrPath);
  const dir = resolve(source.path, relativePath);
  if (!within(source.path, dir)) fail("plugin_invalid", "插件路径越界");
  return host.install(dir, {
    ...options,
    origin: { kind: "marketplace", path: dir, marketplace: source.name, relativePath },
  });
}
