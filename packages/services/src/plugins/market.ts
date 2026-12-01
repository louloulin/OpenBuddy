import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { MarketplacePluginEntry, MarketplaceScanResult } from "@openbuddy/protocol/dto";
import { readPluginManifest, within, type PluginManifest } from "./manifest.js";
import type { MarketplaceSource, PluginRecord } from "./registry.js";
import { safeVersion } from "./service-shared.js";

/**
 * 市场源浏览（从 service.ts 拆出）：读一个市场目录里的插件并给出安装状态。纯函数，不写注册表；
 * 依赖方向 service → market → service-shared。
 */

export const marketplaceSourceKind = (source: MarketplaceSource) => (source.builtin ? "builtin" : source.url ? "git" : "local");

/** Plugin directories of a source: `.claude-plugin/marketplace.json` entries, else child dirs with a manifest. */
export function marketplacePluginsOf(source: MarketplaceSource): Array<{ rel: string; meta: Record<string, unknown> }> {
  const indexFiles = [".claude-plugin/marketplace.json", ".codebuddy-plugin/marketplace.json", ".openbuddy-plugin/marketplace.json", "marketplace.json"];
  for (const rel of indexFiles) {
    const path = join(source.path, rel);
    if (!existsSync(path)) continue;
    try {
      const data = JSON.parse(readFileSync(path, "utf8")) as {
        plugins?: Array<Record<string, unknown>>;
      };
      return (data.plugins ?? [])
        .filter((item) => typeof item.source === "string" || typeof item.path === "string")
        .map((item) => ({
          rel: String(item.source ?? item.path).replace(/^\.\//, ""),
          meta: item,
        }))
        .filter((item) => within(source.path, resolve(source.path, item.rel)));
    } catch {
      // fall through to directory discovery
    }
  }
  const out: Array<{ rel: string; meta: Record<string, unknown> }> = [];
  const visit = (rel: string, depth: number) => {
    const dir = join(source.path, rel);
    try {
      readPluginManifest(dir);
      if (rel) return void out.push({ rel, meta: {} });
    } catch {
      // not a plugin
    }
    if (depth >= 2) return;
    for (const entry of readdirSync(dir, { withFileTypes: true }))
      if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") visit(rel ? `${rel}/${entry.name}` : entry.name, depth + 1);
  };
  visit("", 0);
  return out;
}

/** One `marketplace_list` row: the plugins of a source with install status against the registry. */
export function scanMarketplaceSource(source: MarketplaceSource, installed: Record<string, PluginRecord>): MarketplaceScanResult {
  try {
    const plugins: MarketplacePluginEntry[] = [];
    for (const { rel, meta } of marketplacePluginsOf(source)) {
      const dir = resolve(source.path, rel);
      let manifest: PluginManifest;
      try {
        manifest = readPluginManifest(dir);
      } catch {
        continue;
      }
      const record = installed[manifest.id];
      plugins.push({
        name: manifest.name,
        version: manifest.version,
        ...(manifest.description ? { description: manifest.description } : {}),
        ...(typeof meta.category === "string" ? { category: meta.category } : {}),
        ...(manifest.author ? { author: manifest.author } : {}),
        ...(Array.isArray(meta.tags)
          ? {
              tags: meta.tags.filter((tag): tag is string => typeof tag === "string"),
            }
          : {}),
        ...(typeof meta.homepage === "string" ? { homepage: meta.homepage } : {}),
        relativePath: rel,
        skillCount: manifest.skillNames.length,
        hasHooks: manifest.hookCount > 0,
        hasAgents: manifest.agentNames.length > 0,
        hasMcp: Object.keys(manifest.mcpServers).length > 0,
        installStatus: !record ? "not_installed" : record.version === safeVersion(manifest.version) ? "installed" : "update_available",
        ...(record ? { installedVersion: record.version } : {}),
        ...(source.url ? { remoteUrl: source.url } : {}),
      });
    }
    return {
      sourceName: source.name,
      sourceKind: marketplaceSourceKind(source),
      sourceUrlOrPath: source.url ?? source.path,
      plugins,
      ...(source.builtin ? { builtin: true } : {}),
      ...(source.trusted ? { trusted: true } : {}),
    };
  } catch (error) {
    return {
      sourceName: source.name,
      sourceKind: marketplaceSourceKind(source),
      sourceUrlOrPath: source.url ?? source.path,
      plugins: [],
      error: error instanceof Error ? error.message : String(error),
      ...(source.builtin ? { builtin: true } : {}),
      ...(source.trusted ? { trusted: true } : {}),
    };
  }
}
