import { existsSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { PluginEntry } from "@openbuddy/protocol/dto";
import { hasExecutableParts, readPluginManifest, type PluginManifest } from "./manifest.js";
import { hashTree, type PluginRegistry, type PluginRecord } from "./registry.js";
import type { PluginUsageOwner } from "./usage.js";

/**
 * 插件清单 / 资源路径 / MCP 声明 (B1-1a / B1-12) 从 service.ts 拆出：
 * 只读注册表与安装目录，不写任何状态；service 保留安装、启停与信任语义。
 */
export interface InventoryHost {
  root: string;
  registry: PluginRegistry;
  versionDir(id: string, version: string): string;
  manifestOf(record: PluginRecord, plugins?: Record<string, PluginRecord>): PluginManifest;
  rootOf(record: PluginRecord): string | undefined;
  linkedPrompts(record: PluginRecord, plugins: Record<string, PluginRecord>): Array<{ name: string; path: string }>;
}

/** Paths the runtime extension hands to Pi (`resources_discover`) for enabled plugins. */
export interface PluginResources {
  skillPaths: string[];
  promptPaths: string[];
  /** Pi extension entry points of enabled **and trusted** plugins only. */
  extensionPaths: string[];
  /** Pi theme files / directories of enabled plugins (B1-1a; themes run no code). */
  themePaths: string[];
}

/** A component switched off inside an enabled plugin. */
export function componentOff(record: PluginRecord, kind: "skills" | "commands" | "mcp", name: string): boolean {
  const list = record.disabledComponents;
  return !!list?.length && list.includes(`${kind}/${name}`);
}

/** Rows for 插件 panel (`plugins_list`). */
export function pluginList(host: InventoryHost): PluginEntry[] {
  const plugins = host.registry.read().plugins;
  return Object.values(plugins)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((record) => {
      let manifest: PluginManifest | undefined;
      try {
        manifest = host.manifestOf(record, plugins);
      } catch {
        manifest = undefined;
      }
      const mcpCount = manifest && !record.linked ? Object.keys(manifest.mcpServers).length : record.mcpRegistered.length;
      const executable = manifest ? hasExecutableParts(manifest) || (!!record.linked && record.mcpRegistered.length > 0) : false;
      return {
        name: record.name,
        id: record.id,
        root: host.rootOf(record) ?? "",
        scope: record.source,
        trusted: record.trusted,
        enabled: record.enabled,
        version: record.version,
        ...(record.description ? { description: record.description } : {}),
        ...(manifest?.template ? { template: manifest.template } : {}),
        skillCount: manifest?.skillNames.length ?? 0,
        skillNames: manifest?.skillNames ?? [],
        agentCount: manifest?.agentNames.length ?? 0,
        agentNames: manifest?.agentNames ?? [],
        hookCount: manifest?.hookCount ?? 0,
        hookStatus: !manifest?.hookCount ? "none" : record.trusted ? "active" : "untrusted",
        mcpServerCount: mcpCount,
        mcpStatus: !mcpCount ? "none" : record.enabled && record.trusted ? "enabled" : "disabled",
        ...(record.origin.marketplace ? { marketplaceSource: record.origin.marketplace } : {}),
        // 详情页 (B1-12): 来源、版本历史、门禁结果与组成部分的名字。
        ...(record.author ? { author: record.author } : {}),
        origin: { ...record.origin },
        versions: [...record.versions],
        installedAt: record.installedAt,
        updatedAt: record.updatedAt,
        findings: record.findings.map((finding) => ({ ...finding })),
        commandNames: manifest?.commandNames ?? [],
        mcpServerNames: manifest && !record.linked ? Object.keys(manifest.mcpServers) : [...record.mcpRegistered],
        hookEvents: manifest ? Object.keys(manifest.hooks) : [],
        ...(record.disabledComponents?.length ? { disabledComponents: [...record.disabledComponents] } : {}),
        ...(executable && !record.trusted ? { conflict: { kind: "untrusted", findings: record.findings.length } } : {}),
        ...(!manifest ? { conflict: { kind: "missing_files" } } : {}),
      };
    });
}

/** Enabled plugins translated to Pi resource paths (consumed by the runtime extension). */
export function pluginResources(host: InventoryHost, options: { includeMigrated?: boolean } = {}): PluginResources {
  const out: PluginResources = { skillPaths: [], promptPaths: [], extensionPaths: [], themePaths: [] };
  const file = host.registry.read();
  const plugins = file.plugins;
  // While the old loaders still serve migrated items (B1-2 §7.1.10 step 3), handing them to Pi again would load them twice.
  const include = options.includeMigrated ?? !file.migration?.legacyActive;
  const legacy = new Set(include ? [] : (file.migration?.plugins ?? []));
  for (const record of Object.values(plugins)) {
    if (!record.enabled || legacy.has(record.id)) continue;
    const off = (kind: "skills" | "commands", name: string) => componentOff(record, kind, name);
    if (record.linked) {
      out.skillPaths.push(...record.linked.skills.filter((skill) => !off("skills", skill.name) && existsSync(skill.path)).map((skill) => skill.path));
      out.promptPaths.push(
        ...host
          .linkedPrompts(record, plugins)
          .filter((p) => !off("commands", p.name) && existsSync(p.path))
          .map((p) => p.path),
      );
      if (record.trusted) out.extensionPaths.push(...record.linked.extensions.filter((path) => existsSync(path)));
      continue;
    }
    const dir = host.versionDir(record.id, record.version);
    let manifest: PluginManifest;
    try {
      manifest = readPluginManifest(dir);
    } catch {
      continue;
    }
    out.skillPaths.push(...manifest.skills.filter((_, i) => !off("skills", manifest.skillNames[i])).map((rel) => resolve(dir, rel)));
    for (const rel of manifest.commandDirs) {
      const commandDir = resolve(dir, rel);
      const names = readdirSync(commandDir).filter((name) => name.endsWith(".md"));
      // Only fall back to single files when the user switched some command off.
      if (names.some((name) => off("commands", name.slice(0, -3))))
        out.promptPaths.push(...names.filter((name) => !off("commands", name.slice(0, -3))).map((name) => join(commandDir, name)));
      else out.promptPaths.push(commandDir);
    }
    if (record.trusted) out.extensionPaths.push(...manifest.extensions.map((rel) => resolve(dir, rel)));
    out.themePaths.push(...(manifest.themes ?? []).map((rel) => resolve(dir, rel)));
  }
  return out;
}

/**
 * MCP servers a store-installed plugin declares, for the runtime extension to hand to Pi with
 * `pi.registerMcpServer` (B1-1a). Only enabled + trusted plugins contribute, minus switched-off
 * `mcp/<name>` components; the user's own `mcp.json` is never touched.
 */
export function pluginMcpServersOf(host: InventoryHost): Array<{ name: string; config: Record<string, unknown>; pluginId: string }> {
  const out: Array<{ name: string; config: Record<string, unknown>; pluginId: string }> = [];
  for (const record of Object.values(host.registry.read().plugins)) {
    if (!record.enabled || !record.trusted || record.linked) continue;
    let manifest: PluginManifest;
    try {
      manifest = readPluginManifest(host.versionDir(record.id, record.version));
    } catch {
      continue;
    }
    for (const [name, config] of Object.entries(manifest.mcpServers))
      if (!componentOff(record, "mcp", name)) out.push({ name, config, pluginId: record.id });
  }
  return out;
}

/** MCP server name → owning plugin id (B1-9: 一切 MCP 都属于某个插件；连接器列表显示归属). */
export function pluginMcpOwners(host: InventoryHost): Map<string, string> {
  const out = new Map<string, string>();
  for (const record of Object.values(host.registry.read().plugins)) for (const name of record.mcpRegistered) if (!out.has(name)) out.set(name, record.id);
  for (const server of pluginMcpServersOf(host)) if (!out.has(server.name)) out.set(server.name, server.pluginId);
  return out;
}

/** Files of the active version the user changed since install (用户改过 → 更新前提示). */
export function pluginEdits(host: InventoryHost, record: PluginRecord): { changed: string[]; added: string[]; removed: string[] } {
  const root = host.rootOf(record);
  const now = root ? hashTree(root) : {};
  const before = record.fileHashes;
  return {
    changed: Object.keys(now).filter((file) => file in before && before[file] !== now[file]).sort(),
    added: Object.keys(now).filter((file) => !(file in before)).sort(),
    removed: Object.keys(before).filter((file) => !(file in now)).sort(),
  };
}

/** Usage attribution rows (B1-13): one entry per installed plugin with its skills / commands / MCP names. */
export function usageOwnersOf(host: InventoryHost, entries: PluginEntry[]): PluginUsageOwner[] {
  const out: PluginUsageOwner[] = [];
  for (const entry of entries) {
    if (!entry.id) continue;
    let skills: PluginUsageOwner["skills"] = [];
    try {
      const manifest = host.manifestOf(host.registry.read().plugins[entry.id]!);
      skills = manifest.skills.map((rel, i) => ({ name: manifest.skillNames[i] ?? basename(rel), path: resolve(entry.root || ".", rel) }));
    } catch {
      /* missing files: commands / MCP can still be attributed */
    }
    out.push({ id: entry.id, skills, commandNames: entry.commandNames ?? [], mcpServerNames: entry.mcpServerNames ?? [] });
  }
  return out;
}
