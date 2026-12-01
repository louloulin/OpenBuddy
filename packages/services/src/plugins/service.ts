import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { MarketplaceScanResult, PluginEntry } from "@openbuddy/protocol/dto";
import { hasExecutableParts, isPluginId, readPluginManifest, within, type PluginManifest } from "./manifest.js";
import { MAX_VERSIONS, PluginRegistry, hashTree, type MarketplaceSource, type PluginOrigin, type PluginRecord } from "./registry.js";
import { scanPlugin, type ScanFinding } from "./scan.js";
import { PluginHookRunner, hookEntriesOf, type PluginHookEntry } from "./hooks.js";
import { PluginUsageStore, type PluginUsageOwner } from "./usage.js";
import {
  addMarketplaceSource,
  autoUpdatePlugins,
  findMarketplaceSource,
  installFromMarketplace,
  marketplaceSources,
  refreshMarketplaces,
  removeMarketplaceSource,
  scanMarketplaceSources,
  setMarketplaceSourceTrusted,
  type MarketplaceHost,
} from "./marketplace-ops.js";
import {
  installGitFrom,
  installNpmFrom,
  installZipFrom,
  inspectZipFrom,
  withZip,
  type InstallSourcesHost,
} from "./install-sources.js";
import { SHARE_MANIFEST, buildShare, verifyShare, writeShareFile, type ShareManifest, type ShareResult } from "./share.js";
import { defaultExec, execDigestOf, fail, safeVersion, type AutoUpdateResult, type InstallOptions, type PluginExec } from "./service-shared.js";
import {
  componentOff,
  pluginEdits,
  pluginList,
  pluginMcpOwners,
  pluginMcpServersOf,
  pluginResources,
  usageOwnersOf,
  type InventoryHost,
  type PluginResources,
} from "./inventory.js";

export type { AutoUpdateResult, InstallOptions, PluginExec } from "./service-shared.js";
export type { PluginResources } from "./inventory.js";

export interface PluginServiceOptions {
  exec?: PluginExec;
  /** List the OpenBuddy 官方内置市场 (B4-3) among the sources (the desktop host turns this on). */
  builtinMarketplace?: boolean;
}

/** The subset of McpService a plugin needs: register disabled, flip on trust, remove on uninstall. */
export interface PluginMcpBridge {
  registerFromPack(servers: Array<{ name: string; config: Record<string, unknown> }>): { installed: string[]; skipped: Array<{ name: string; reason: string }> };
  toggle(name: string, enabled: boolean): void;
  delete(name: string): void;
}

/** One MCP server a store-installed plugin declares (B1-1a: handed to Pi via `pi.registerMcpServer`). */
export interface PluginMcpServer {
  name: string;
  config: Record<string, unknown>;
  pluginId: string;
}

/** Input of `PluginService.link` (in-place registration; paths are absolute or resolved against cwd). */
export interface LinkInput {
  id: string;
  name: string;
  version?: string;
  description?: string;
  source: PluginRecord["source"];
  origin: PluginOrigin;
  root?: string;
  skills?: Array<{ name: string; path: string }>;
  prompts?: Array<{ name: string; path: string }>;
  promptDir?: string;
  extensions?: string[];
  /** MCP servers already in 连接器 that this plugin owns. */
  mcp?: string[];
  enabled?: boolean;
  /** Initial trust (kept on re-link). Defaults to trusted only without executable parts. */
  trusted?: boolean;
}

/**
 * 统一插件服务 (20261130-buddy B1-1)：一个注册表管理六种来源的插件。
 * 文件布局：`<pi>/plugins/registry.json`、`store/<id>/<version>/`、`marketplaces/<name>/`。
 * 安装 = 复制到 store + 解析清单 + 门禁扫描 + 记录哈希；可执行部分（MCP/hooks/extensions）默认不信任。
 */
export class PluginService {
  readonly registry: PluginRegistry;
  private readonly exec: PluginExec;
  /** Adapts this service to the extracted zip/npm/git installer (B1-5). */
  private readonly installHost: InstallSourcesHost;
  /** Adapts this service to the extracted marketplace / auto-update logic (B1-5 / B4-1). */
  private readonly market: MarketplaceHost;
  /** Adapts this service to the extracted list / resources / MCP inventory. */
  private readonly inventory: InventoryHost;

  constructor(
    readonly root: string,
    private readonly mcp?: PluginMcpBridge,
    options: PluginServiceOptions = {},
  ) {
    this.registry = new PluginRegistry(join(root, "registry.json"));
    this.exec = options.exec ?? defaultExec;
    this.installHost = {
      exec: this.exec,
      install: (path, installOptions) => this.install(path, installOptions),
      inspect: (path) => this.inspect(path),
      verifyShareDir: (path) => this.verifyShareDir(path),
    };
    this.market = {
      root,
      registry: this.registry,
      exec: this.exec,
      builtinMarketplace: options.builtinMarketplace ?? false,
      install: (path, installOptions) => this.install(path, installOptions),
      rootOf: (record) => this.rootOf(record),
      edits: (id) => this.edits(id),
      syncMcp: (record, manifest) => this.syncMcp(record, manifest),
    };
    this.inventory = {
      root,
      registry: this.registry,
      versionDir: (id, version) => this.versionDir(id, version),
      manifestOf: (record, plugins) => this.manifestOf(record, plugins),
      rootOf: (record) => this.rootOf(record),
      linkedPrompts: (record, plugins) => this.linkedPrompts(record, plugins),
    };
  }

  versionDir(id: string, version: string): string { return join(this.root, "store", id, safeVersion(version)); }

  /** Preview a directory without installing: manifest + gate findings. */
  inspect(path: string): { manifest: PluginManifest; findings: ScanFinding[] } {
    const dir = resolve(path);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) fail("plugin_not_found", `插件目录不存在：${path}`);
    return { manifest: readPluginManifest(dir), findings: scanPlugin(dir) };
  }

  /** Install (or update to) the plugin at `path`. Same id + same version replaces the files in place. */
  install(path: string, options: InstallOptions = {}): PluginRecord {
    const source = resolve(path);
    const { manifest, findings } = this.inspect(source);
    const blocked = findings.filter((finding) => finding.severity === "block");
    if (blocked.length && !options.allowRisky)
      fail(
        "plugin_blocked",
        `安装门禁拦截 ${blocked.length} 处高危内容：${blocked
          .slice(0, 3)
          .map((f) => `${f.file}:${f.line} ${f.rule}`)
          .join("；")}`,
      );
    const target = this.versionDir(manifest.id, manifest.version);
    if (!within(this.root, target)) fail("plugin_invalid", "插件 id 非法");
    rmSync(target, { recursive: true, force: true });
    mkdirSync(dirname(target), { recursive: true });
    cpSync(source, target, {
      recursive: true,
      filter: (from) => !/[\\/](?:node_modules|\.git)(?:[\\/]|$)/.test(from.slice(source.length)),
    });
    const execDigest = execDigestOf(manifest, target);
    const origin = options.origin ?? { kind: "dir", path: source };
    const now = Date.now();
    const record = this.registry.update((file) => {
      const previous = file.plugins[manifest.id];
      const version = safeVersion(manifest.version);
      const versions = [...(previous?.versions ?? []).filter((item) => item !== version), version];
      while (versions.length > MAX_VERSIONS) {
        const dropped = versions.shift()!;
        rmSync(this.versionDir(manifest.id, dropped), {
          recursive: true,
          force: true,
        });
      }
      const trusted = options.trusted ?? (!hasExecutableParts(manifest) || (!!previous?.trusted && previous.execDigest === execDigest));
      const adopted = (options.adoptMcp ?? []).filter((name) => !(previous?.mcpRegistered ?? []).includes(name));
      const next: PluginRecord = {
        id: manifest.id,
        name: manifest.name,
        version,
        ...(manifest.description ? { description: manifest.description } : {}),
        ...(manifest.author ? { author: manifest.author } : {}),
        source: manifest.source,
        origin,
        enabled: options.enabled ?? previous?.enabled ?? true,
        trusted,
        installedAt: previous?.installedAt ?? now,
        updatedAt: now,
        versions,
        fileHashes: hashTree(target),
        findings,
        mcpRegistered: [...(previous?.mcpRegistered ?? []), ...adopted],
        execDigest,
      };
      file.plugins[manifest.id] = next;
      return next;
    });
    this.syncMcp(record, manifest);
    return this.get(record.id)!;
  }

  /** Install from a zip (WorkBuddy / Claude 插件导出包). Extracts to a temp dir, then `install`. */
  installZip(buffer: Buffer, options: InstallOptions & { name?: string } = {}): PluginRecord {
    return installZipFrom(this.installHost, buffer, options);
  }

  /** Verify a share zip (B4-2) without installing; `undefined` = the zip carries no share manifest. */
  verifyShareZip(buffer: Buffer): { ok: boolean; reasons: string[]; manifest?: ShareManifest } | undefined {
    return withZip(buffer, (root) => this.verifyShareDir(root));
  }

  private verifyShareDir(root: string): { ok: boolean; reasons: string[]; manifest?: ShareManifest } | undefined {
    const path = join(root, SHARE_MANIFEST);
    if (!existsSync(path)) return undefined;
    let manifest: ShareManifest;
    try {
      manifest = JSON.parse(readFileSync(path, "utf8")) as ShareManifest;
    } catch {
      return { ok: false, reasons: ["分享清单无法解析"] };
    }
    const files = new Map<string, Buffer>();
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) files.set(relative(root, full).split("\\").join("/"), readFileSync(full));
      }
    };
    walk(root);
    return { ...verifyShare(manifest, files), manifest };
  }

  /**
   * 分享导出 (B4-2)：门禁扫描通过后生成带 ed25519 签名的 zip（含 sha256 清单与清单摘要）。
   * 未通过返回 `ok: false` 与原因；`dest` 给定时把 zip 写到该路径。
   */
  exportPlugin(id: string, dest?: string): ShareResult & { path?: string } {
    const record = this.require(id);
    const root = this.rootOf(record);
    if (!root || !existsSync(root)) return fail("plugin_export_unsupported", "这个插件没有可导出的文件目录");
    const result = buildShare(root, this.manifestOf(record), join(this.root, "keys"));
    if (!result.ok || !dest) return result;
    const path = resolve(dest);
    writeShareFile(path, result.zip);
    return { ...result, path };
  }

  /** 从 npm 安装 (B1-5)：`npm pack --ignore-scripts` 下载，包内脚本不执行。 */
  async installNpm(spec: string, options: Omit<InstallOptions, "origin"> = {}): Promise<PluginRecord> {
    return installNpmFrom(this.installHost, spec, options);
  }

  /** 从 git 仓库直接安装单个插件 (B1-5)：浅克隆到临时目录后安装；三种地址写法见 `parseGitSource`。 */
  async installGit(address: string, options: Omit<InstallOptions, "origin"> = {}): Promise<PluginRecord> {
    return installGitFrom(this.installHost, address, options);
  }

  /** Preview a zip without installing (安装前预检). */
  inspectZip(buffer: Buffer): {
    manifest: PluginManifest;
    findings: ScanFinding[];
  } {
    return inspectZipFrom(this.installHost, buffer);
  }

  /** Preview one plugin of a marketplace source without installing. */
  inspectFromSource(sourceUrlOrPath: string, relativePath: string): { manifest: PluginManifest; findings: ScanFinding[] } {
    const source = this.findSource(sourceUrlOrPath);
    const dir = resolve(source.path, relativePath);
    if (!within(source.path, dir)) fail("plugin_invalid", "插件路径越界");
    return this.inspect(dir);
  }

  get(id: string): PluginRecord | undefined { return this.registry.read().plugins[id]; }

  private require(id: string): PluginRecord {
    if (!isPluginId(id)) fail("plugin_invalid", "插件 id 非法");
    return this.get(id) ?? fail("plugin_not_found", `插件不存在：${id}`);
  }

  /** Manifest of the active version on disk. */
  manifest(id: string): PluginManifest {
    return this.manifestOf(this.require(id));
  }

  /** Where the plugin's files are: `store/<id>/<version>/`, or the original directory of a linked (迁移) plugin. */
  rootOf(record: PluginRecord): string | undefined {
    return record.linked ? record.linked.root : this.versionDir(record.id, record.version);
  }

  /** Prompt files of a linked plugin: explicit ones plus its prompt dir minus files other plugins claim. */
  private linkedPrompts(record: PluginRecord, plugins: Record<string, PluginRecord>): Array<{ name: string; path: string }> {
    const link = record.linked;
    if (!link) return [];
    const out = [...link.prompts];
    if (link.promptDir && existsSync(link.promptDir)) {
      const claimed = new Set(Object.values(plugins).flatMap((other) => (other.id === record.id ? [] : (other.linked?.prompts ?? []).map((p) => resolve(p.path)))));
      for (const entry of readdirSync(link.promptDir, {
        withFileTypes: true,
      })) {
        const path = resolve(link.promptDir, entry.name);
        if (entry.isFile() && entry.name.endsWith(".md") && !claimed.has(path) && !out.some((p) => resolve(p.path) === path)) out.push({ name: entry.name.slice(0, -3), path });
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The unified manifest; linked plugins get one synthesized from their recorded components. */
  manifestOf(record: PluginRecord, plugins = this.registry.read().plugins): PluginManifest {
    if (!record.linked) return readPluginManifest(this.versionDir(record.id, record.version));
    const link = record.linked;
    return {
      id: record.id,
      name: record.name,
      version: record.version,
      ...(record.description ? { description: record.description } : {}),
      source: record.source,
      skills: link.skills.map((skill) => skill.path),
      skillNames: link.skills.map((skill) => skill.name),
      commandDirs: [],
      commandNames: this.linkedPrompts(record, plugins).map((prompt) => prompt.name),
      agentNames: [],
      hookCount: 0,
      hooks: {},
      mcpServers: {},
      extensions: [...link.extensions],
    };
  }

  /**
   * 手动 / 导入的连接器 live in `mcp.json`, so their switch is toggled there (B1-9). Store-installed
   * plugins keep their MCP out of the user's config: the runtime extension registers them with
   * `pi.registerMcpServer` (B1-1a), so enabling / trusting / a component switch needs no write here.
   */
  private syncMcp(record: PluginRecord, _manifest = this.manifest(record.id)): void {
    if (!this.mcp || !record.linked) return;
    for (const name of record.mcpRegistered) {
      try {
        this.mcp.toggle(name, record.enabled && record.trusted && !componentOff(record, "mcp", name));
      } catch {
        // The user deleted it in 连接器; leave it gone.
      }
    }
  }

  setEnabled(id: string, enabled: boolean): PluginRecord {
    this.require(id);
    const record = this.registry.update((file) => Object.assign(file.plugins[id], { enabled, updatedAt: Date.now() }));
    this.syncMcp(record);
    return record;
  }

  setTrusted(id: string, trusted: boolean): PluginRecord {
    this.require(id);
    const record = this.registry.update((file) => Object.assign(file.plugins[id], { trusted, updatedAt: Date.now() }));
    this.syncMcp(record);
    return record;
  }

  /** Switch the active version to an older kept one. Trust is re-evaluated against its exec digest. */
  rollback(id: string, version: string): PluginRecord {
    const current = this.require(id);
    if (current.linked) fail("plugin_update_unsupported", "迁移登记的插件没有保留版本");
    if (!current.versions.includes(version)) fail("plugin_version_missing", `没有保留版本 ${version}`);
    const dir = this.versionDir(id, version);
    const manifest = readPluginManifest(dir);
    const execDigest = execDigestOf(manifest, dir);
    const record = this.registry.update((file) =>
      Object.assign(file.plugins[id], {
        version,
        fileHashes: hashTree(dir),
        findings: scanPlugin(dir),
        execDigest,
        trusted: !hasExecutableParts(manifest) || (current.trusted && current.execDigest === execDigest),
        updatedAt: Date.now(),
      }),
    );
    this.syncMcp(record, manifest);
    return record;
  }

  uninstall(id: string): void {
    const record = this.require(id);
    for (const name of record.mcpRegistered) {
      try {
        this.mcp?.delete(name);
      } catch {
        // already removed by the user
      }
    }
    // Linked (迁移) plugins never owned their files: only the registry row goes.
    if (!record.linked) rmSync(join(this.root, "store", id), { recursive: true, force: true });
    this.registry.update((file) => void delete file.plugins[id]);
    try {
      this.usage().forget(id);
    } catch {
      /* usage counters are best effort */
    }
  }

  /**
   * Register a plugin in place (B1-2 迁移 / B1-9 手动 MCP)：不复制文件，组成部分以绝对路径记录。
   * 同 id 再次登记会覆盖组成部分、保留启用/信任/安装时间与禁用的组件（幂等）。
   */
  link(input: LinkInput): PluginRecord {
    if (!isPluginId(input.id)) fail("plugin_invalid", "插件 id 非法");
    const linked = {
      ...(input.root ? { root: resolve(input.root) } : {}),
      skills: (input.skills ?? []).map((skill) => ({
        name: skill.name,
        path: resolve(skill.path),
      })),
      prompts: (input.prompts ?? []).map((prompt) => ({
        name: prompt.name,
        path: resolve(prompt.path),
      })),
      ...(input.promptDir ? { promptDir: resolve(input.promptDir) } : {}),
      extensions: (input.extensions ?? []).map((path) => resolve(path)),
    };
    const now = Date.now();
    const record = this.registry.update((file) => {
      const previous = file.plugins[input.id];
      const mcp = [...new Set([...(previous?.mcpRegistered ?? []), ...(input.mcp ?? [])])];
      const executable = linked.extensions.length > 0 || mcp.length > 0;
      const next: PluginRecord = {
        id: input.id,
        name: input.name,
        version: safeVersion(input.version ?? previous?.version ?? "0.0.0"),
        ...(input.description ? { description: input.description } : {}),
        source: input.source,
        origin: input.origin,
        enabled: previous?.enabled ?? input.enabled ?? true,
        trusted: previous?.trusted ?? input.trusted ?? !executable,
        installedAt: previous?.installedAt ?? now,
        updatedAt: now,
        versions: [],
        fileHashes: previous?.fileHashes ?? (linked.root && existsSync(linked.root) ? hashTree(linked.root) : {}),
        findings: previous?.findings ?? (linked.root && existsSync(linked.root) ? scanPlugin(linked.root) : []),
        mcpRegistered: mcp,
        execDigest: createHash("sha256")
          .update(JSON.stringify({ mcp, ext: linked.extensions }))
          .digest("hex"),
        linked,
        ...(previous?.disabledComponents?.length ? { disabledComponents: previous.disabledComponents } : {}),
      };
      file.plugins[input.id] = next;
      return next;
    });
    return record;
  }

  /** Switch one component (`skills/<name>` / `commands/<name>` / `mcp/<name>`) of a plugin on or off. */
  setComponentEnabled(id: string, component: string, enabled: boolean): PluginRecord {
    this.require(id);
    if (!/^(?:skills|commands|mcp|hooks)\/[^/\0]{1,128}$/.test(component)) fail("plugin_invalid", `非法的组件：${component}`);
    const record = this.registry.update((file) => {
      const current = file.plugins[id];
      const set = new Set(current.disabledComponents ?? []);
      if (enabled) set.delete(component);
      else set.add(component);
      current.disabledComponents = [...set].sort();
      if (!current.disabledComponents.length) delete current.disabledComponents;
      current.updatedAt = Date.now();
      return current;
    });
    this.syncMcp(record);
    return record;
  }

  private usageStore: PluginUsageStore | undefined;

  /** 使用遥测 (B1-13): `<plugins>/usage.json`, attributing skills / commands / MCP tools / hooks to their plugin. */
  usage(): PluginUsageStore {
    return (this.usageStore ??= new PluginUsageStore(join(this.root, "usage.json"), () => this.usageOwners()));
  }

  private usageOwners(): PluginUsageOwner[] {
    return usageOwnersOf(this.inventory, this.list());
  }

  /** MCP server name → owning plugin id (B1-9: 一切 MCP 都属于某个插件；连接器列表显示归属). */
  mcpOwners(): Map<string, string> {
    return pluginMcpOwners(this.inventory);
  }

  /**
   * MCP servers a store-installed plugin declares, for the runtime extension to hand to Pi with
   * `pi.registerMcpServer` (B1-1a). Only enabled + trusted plugins contribute, minus switched-off
   * `mcp/<name>` components; the user's own `mcp.json` is never touched.
   */
  pluginMcpServers(): PluginMcpServer[] {
    return pluginMcpServersOf(this.inventory);
  }

  /** Files of the active version the user changed since install (用户改过 → 更新前提示). */
  edits(id: string): { changed: string[]; added: string[]; removed: string[] } {
    return pluginEdits(this.inventory, this.require(id));
  }

  /** Rows for 插件 panel (`plugins_list`). */
  list(): PluginEntry[] {
    return pluginList(this.inventory);
  }

  /** Enabled plugins translated to Pi resource paths (consumed by the runtime extension). */
  resources(options: { includeMigrated?: boolean } = {}): PluginResources {
    return pluginResources(this.inventory, options);
  }

  /** Hook commands of enabled **and trusted** plugins (B1-3); untrusted plugins never run. */
  hookRunner(): PluginHookRunner {
    const entries: PluginHookEntry[] = [];
    for (const record of Object.values(this.registry.read().plugins)) {
      if (!record.enabled || !record.trusted || record.linked) continue;
      const dir = this.versionDir(record.id, record.version);
      try {
        // 组件单项开关 (B1-13): a switched-off `hooks/<event>` never runs.
        entries.push(...hookEntriesOf(record.id, dir, readPluginManifest(dir).hooks).filter((entry) => !(record.disabledComponents ?? []).includes(`hooks/${entry.event}`)));
      } catch {
        continue;
      }
    }
    return new PluginHookRunner(entries, this.hookAuditPath);
  }

  get hookAuditPath(): string {
    return join(this.root, "hooks-audit.jsonl");
  }

  // ---------- marketplace sources ----------

  /** Registered sources; the OpenBuddy 官方内置市场 (B4-3) comes first when enabled. */
  sources(): MarketplaceSource[] {
    return marketplaceSources(this.market);
  }

  /** Add a local directory or a git address (https / ssh / `owner/repo` shorthand, B1-5). */
  async addSource(pathOrUrl: string, options: { trusted?: boolean } = {}): Promise<MarketplaceSource> {
    return addMarketplaceSource(this.market, pathOrUrl, options);
  }

  removeSource(nameOrPath: string): void {
    removeMarketplaceSource(this.market, nameOrPath);
  }

  /** 设为可信来源 (B4-1)：其中已安装的插件会被 `autoUpdate` 自动更新。内置市场始终可信。 */
  setSourceTrusted(nameOrPath: string, trusted: boolean): MarketplaceSource {
    return setMarketplaceSourceTrusted(this.market, nameOrPath, trusted);
  }

  /** `git pull` for cloned sources; local directories are re-read on every scan anyway. */
  async refresh(nameOrPath?: string): Promise<void> {
    return refreshMarketplaces(this.market, nameOrPath);
  }

  /** 自动更新 (B4-1)：可信来源里有新版本的插件，用户改过 / 新加的文件原样保留。 */
  autoUpdate(): AutoUpdateResult {
    return autoUpdatePlugins(this.market);
  }

  private findSource(nameOrPath: string): MarketplaceSource {
    return findMarketplaceSource(this.market, nameOrPath);
  }

  /** `marketplace_list`: every source with install status per plugin. */
  scanSources(): MarketplaceScanResult[] {
    return scanMarketplaceSources(this.market);
  }

  /** Install / update one plugin from a source. */
  installFromSource(sourceUrlOrPath: string, relativePath: string, options: Omit<InstallOptions, "origin"> = {}): PluginRecord {
    return installFromMarketplace(this.market, sourceUrlOrPath, relativePath, options);
  }

  /** Re-install from the recorded origin (更新). */
  updateFromOrigin(id: string, options: Omit<InstallOptions, "origin"> = {}): PluginRecord {
    const record = this.require(id);
    if (record.linked) fail("plugin_update_unsupported", "迁移登记的插件原地使用旧文件，无需更新");
    if (record.origin.kind === "zip") fail("plugin_update_unsupported", "zip 安装的插件请重新导入新包");
    if (record.origin.kind === "user" || record.origin.kind === "import") fail("plugin_update_unsupported", "连接器插件没有可更新的来源，请在连接器里修改或重新导入");
    if (record.origin.kind === "npm" || record.origin.kind === "git") fail("plugin_update_unsupported", "npm / git 安装的插件请用 update 重新拉取");
    return this.install(record.origin.path, {
      ...options,
      origin: record.origin,
    });
  }

  /** 更新：npm / git 来源重新拉取，其余同 `updateFromOrigin`。 */
  async update(id: string, options: Omit<InstallOptions, "origin"> = {}): Promise<PluginRecord> {
    const record = this.require(id);
    if (record.origin.kind === "npm") return this.installNpm(record.origin.path, options);
    if (record.origin.kind === "git") return this.installGit(record.origin.path, options);
    return this.updateFromOrigin(id, options);
  }
}
