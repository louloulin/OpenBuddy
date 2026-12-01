import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { loadSkills } from "@earendil-works/pi-coding-agent";
import { detectPluginSource, pluginIdOf, readPluginManifest, within } from "./manifest.js";
import type { MigrationState, PluginRecord } from "./registry.js";
import type { LinkInput, PluginResources, PluginService } from "./service.js";

/**
 * 旧路径迁移 (20261130-buddy B1-2 / §7.1.10)：把能力包、Pi 包、手动 MCP、技能目录里的技能、`<pi>/prompts`
 * 原地登记进插件注册表（`PluginService.link`，不复制、不改旧文件）。
 *
 * 1. 快照：registry.json、openbuddy.json / pi-settings.json / mcp.json、`<pi>/prompts`、`<pi>/capability-packs`
 *    复制到 `<plugins>/migration-backup/<时间戳>/`。
 * 2. 收集：每一步只读旧配置、产出 `LinkInput`；任何一步抛错 → 不写注册表、写 `migration-failed.json`，旧路径照常。
 * 3. 落库：逐个 `link`；中途失败把 registry.json 还原成快照。
 * 4. `migration.legacyActive = true`：旧加载器（skillPaths / promptsOverride / mcp.json / extensionPaths）继续服务，
 *    `resources()` 默认不再重复交出这些插件；运行时扩展接管后调用 `retireLegacyLoaders` 翻转。
 *
 * 插件 id 稳定（`migrated-pack-<id>` / `migrated-pi-<slug>` / `migrated-skill-<slug>` / `migrated-mcp` /
 * `migrated-prompts` / `migrated-extensions`），重复执行只刷新组成部分，不改用户的开关与信任。
 */

export type MigrationStep = "packs" | "pi-packages" | "skills" | "mcp" | "prompts" | "extensions";
export const MIGRATION_STEPS: MigrationStep[] = ["packs", "pi-packages", "skills", "mcp", "prompts", "extensions"];

export const MIGRATED_MCP_ID = "migrated-mcp";
export const MIGRATED_PROMPTS_ID = "migrated-prompts";
export const MIGRATED_EXTENSIONS_ID = "migrated-extensions";

/** The pre-migration loader configuration (what `openbuddy.json` / `pi-settings.json` / `mcp.json` say). */
export interface LegacySources {
  /** `<userData>/pi`: holds `capability-packs/` and `prompts/`. */
  piDir: string;
  skillPaths: string[];
  disabledSkills: string[];
  extensionPaths?: string[];
  extensionDisabled?: string[];
  extensionsEnabled?: boolean;
  /** `pi-settings.json` → `pi.packages` (string sources or `{source}` objects). */
  piPackages?: Array<string | { source?: unknown }>;
  /** Installed directory of a Pi package source (`DefaultPackageManager.getInstalledPath`). */
  resolvePackage?: (source: string) => string | undefined;
  /** Current 连接器 servers (`McpService.list()`). */
  mcpServers?: Array<{ name: string; enabled: boolean }>;
  /** Config files copied into the snapshot as-is. */
  snapshotFiles?: string[];
  /** Working directory used to resolve relative skill paths (defaults to `process.cwd()`). */
  cwd?: string;
}

export interface MigrateOptions {
  /** Run again even when the registry already records a successful migration. */
  force?: boolean;
  /** Test hook: called before each step; throwing simulates a failed step. */
  beforeStep?: (step: MigrationStep) => void;
  now?: number;
}

export type MigrationResult =
  | { status: "skipped"; state: MigrationState }
  | { status: "migrated"; state: MigrationState; plugins: PluginRecord[] }
  | { status: "failed"; step: MigrationStep | "apply"; error: string; backup: string };

/** Comparable view of what one session can use (§7.1.10 step 4). */
export interface CapabilityInventory {
  skills: string[];
  commands: string[];
  mcp: string[];
  extensions: string[];
}

interface StoredPackContribution {
  kind: string;
  name: string;
  enabled: boolean;
}

interface StoredPack {
  id: string;
  name: string;
  enabled: boolean;
  contributions: StoredPackContribution[];
}

const sorted = (items: Iterable<string>) => [...new Set(items)].sort();

const slugId = (prefix: string, value: string) => {
  const slug = pluginIdOf(value);
  return `${prefix}-${slug}`.slice(0, 64).replace(/-+$/, "");
};

const readJson = (path: string): Record<string, unknown> | undefined => {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Throws on an unreadable descriptor: a pack we cannot read must fail the step, not vanish. */
function readPacks(piDir: string): StoredPack[] {
  const root = join(piDir, "capability-packs");
  if (!isDir(root)) return [];
  const packs: StoredPack[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = join(root, entry.name, "pack.json");
    if (!existsSync(file)) continue;
    const data = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    if (data.schemaVersion !== 1 || typeof data.name !== "string" || !Array.isArray(data.contributions)) throw Error(`能力包描述符无效：${file}`);
    packs.push({
      id: entry.name,
      name: data.name,
      enabled: data.enabled !== false,
      contributions: (data.contributions as Array<Record<string, unknown>>)
        .filter((item) => item && typeof item.kind === "string" && typeof item.name === "string")
        .map((item) => ({ kind: String(item.kind), name: String(item.name), enabled: item.enabled !== false })),
    });
  }
  return packs.sort((a, b) => a.id.localeCompare(b.id));
}

/** Skills Pi discovers under the given paths, exactly as its loader does (first one wins per name). */
function discoverSkills(paths: string[], cwd: string): Array<{ name: string; path: string }> {
  if (!paths.length) return [];
  const { skills } = loadSkills({ cwd, agentDir: join(cwd, ".openbuddy-no-agent-dir"), skillPaths: paths, includeDefaults: false });
  return skills.map((skill) => ({ name: skill.name, path: basename(skill.filePath) === "SKILL.md" ? dirname(skill.filePath) : skill.filePath }));
}

/** Prompt template names Pi loads from these paths: top-level `*.md` of a directory, or an `.md` file (Pi's rule). */
function discoverPrompts(paths: string[], cwd: string): string[] {
  const out: string[] = [];
  for (const raw of paths) {
    const path = resolve(cwd, raw);
    let stats;
    try {
      stats = statSync(path);
    } catch {
      continue;
    }
    if (stats.isFile() && path.endsWith(".md")) out.push(basename(path).slice(0, -3));
    else if (stats.isDirectory())
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        const full = join(path, entry.name);
        let file = entry.isFile();
        if (entry.isSymbolicLink())
          try {
            file = statSync(full).isFile();
          } catch {
            continue;
          }
        if (file && entry.name.endsWith(".md")) out.push(entry.name.slice(0, -3));
      }
  }
  return out;
}

const packageSources = (sources: LegacySources) =>
  (sources.piPackages ?? []).flatMap((item) => {
    const value = typeof item === "string" ? item : typeof item?.source === "string" ? item.source : undefined;
    return value?.trim() ? [value.trim()] : [];
  });

/** A Pi package's skills / prompts / extensions: `package.json#pi`, else Pi's conventional directories. */
function piPackageParts(root: string): { name: string; version?: string; description?: string; skillDirs: string[]; promptDirs: string[]; extensions: string[] } {
  if (detectPluginSource(root) === "pi-package") {
    const manifest = readPluginManifest(root);
    const pi = (readJson(join(root, "package.json"))?.pi ?? {}) as Record<string, unknown>;
    const promptRel = typeof pi.prompts === "string" ? [pi.prompts] : Array.isArray(pi.prompts) ? pi.prompts.filter((p): p is string => typeof p === "string") : ["prompts"];
    return {
      name: manifest.name,
      version: manifest.version,
      ...(manifest.description ? { description: manifest.description } : {}),
      skillDirs: manifest.skills.map((rel) => resolve(root, rel)),
      promptDirs: promptRel.map((rel) => resolve(root, rel)).filter((path) => within(root, path) && existsSync(path)),
      extensions: manifest.extensions.map((rel) => resolve(root, rel)),
    };
  }
  const pkg = readJson(join(root, "package.json"));
  const extDir = join(root, "extensions");
  return {
    name: typeof pkg?.name === "string" ? pkg.name : basename(root),
    ...(typeof pkg?.version === "string" ? { version: pkg.version } : {}),
    skillDirs: isDir(join(root, "skills")) ? [join(root, "skills")] : [],
    promptDirs: isDir(join(root, "prompts")) ? [join(root, "prompts")] : [],
    extensions: isDir(extDir)
      ? readdirSync(extDir, { withFileTypes: true }).filter((e) => e.isFile() && /\.[cm]?[jt]s$/.test(e.name)).map((e) => join(extDir, e.name))
      : [],
  };
}

/** Every resolvable Pi package with its parts; unresolved (not installed) sources are skipped, like Pi does. */
function piPackages(sources: LegacySources) {
  const out: Array<{ source: string; root: string; parts: ReturnType<typeof piPackageParts> }> = [];
  for (const source of packageSources(sources)) {
    const root = sources.resolvePackage?.(source);
    if (!root || !isDir(root)) continue;
    out.push({ source, root: resolve(root), parts: piPackageParts(root) });
  }
  return out;
}

const packSkillsRoot = (piDir: string, id: string) => resolve(piDir, "capability-packs", id, "skills");

/** What the old loaders hand one session: the reference side of the §7.1.10 equality check. */
export function legacyInventory(sources: LegacySources): CapabilityInventory {
  const cwd = resolve(sources.cwd ?? process.cwd());
  const packages = piPackages(sources);
  const disabled = new Set(sources.disabledSkills);
  const skills = discoverSkills([...sources.skillPaths.map((p) => resolve(cwd, p)), ...packages.flatMap((p) => p.parts.skillDirs)], cwd)
    .map((skill) => skill.name)
    .filter((name) => !disabled.has(name));
  const commands = discoverPrompts([resolve(sources.piDir, "prompts"), ...packages.flatMap((p) => p.parts.promptDirs)], cwd);
  const extensions = sources.extensionsEnabled
    ? [
        ...(sources.extensionPaths ?? []).filter((path) => !(sources.extensionDisabled ?? []).includes(path)).map((path) => resolve(cwd, path)),
        ...packages.flatMap((p) => p.parts.extensions),
      ]
    : [];
  return {
    skills: sorted(skills),
    commands: sorted(commands),
    mcp: sorted((sources.mcpServers ?? []).filter((server) => server.enabled).map((server) => server.name)),
    extensions: sorted(extensions.filter((path) => existsSync(path))),
  };
}

/**
 * What the registry hands one session: every enabled plugin's resources (migrated ones included) and the
 * 连接器 servers that are on **and** owned by a plugin — an MCP left unowned after migration shows up missing.
 */
export function registryInventory(service: PluginService, mcpServers: Array<{ name: string; enabled: boolean }>, cwd = process.cwd()): CapabilityInventory {
  const resources: PluginResources = service.resources({ includeMigrated: true });
  const owners = service.mcpOwners();
  const plugins = service.registry.read().plugins;
  const mcpOn = (name: string) => {
    const owner = plugins[owners.get(name) ?? ""];
    return !!owner && owner.enabled && !(owner.disabledComponents ?? []).includes(`mcp/${name}`);
  };
  return {
    skills: sorted(discoverSkills(resources.skillPaths, resolve(cwd)).map((skill) => skill.name)),
    commands: sorted(discoverPrompts(resources.promptPaths, resolve(cwd))),
    mcp: sorted(mcpServers.filter((server) => server.enabled && mcpOn(server.name)).map((server) => server.name)),
    extensions: sorted(resources.extensionPaths.map((path) => resolve(path))),
  };
}

/** Per-category differences; empty arrays everywhere means 逐项相等. */
export function diffInventory(before: CapabilityInventory, after: CapabilityInventory) {
  const diff = (a: string[], b: string[]) => ({ missing: a.filter((x) => !b.includes(x)), extra: b.filter((x) => !a.includes(x)) });
  return { skills: diff(before.skills, after.skills), commands: diff(before.commands, after.commands), mcp: diff(before.mcp, after.mcp), extensions: diff(before.extensions, after.extensions) };
}

function snapshot(service: PluginService, sources: LegacySources, stamp: number): string {
  const backup = join(service.root, "migration-backup", String(stamp));
  mkdirSync(backup, { recursive: true, mode: 0o700 });
  const copy = (from: string, to: string) => {
    if (existsSync(from)) cpSync(from, join(backup, to), { recursive: true, filter: (src) => !/[\\/](?:node_modules|\.git)(?:[\\/]|$)/.test(src) });
  };
  copy(service.registry.path, "registry.json");
  for (const file of sources.snapshotFiles ?? []) copy(file, join("config", basename(file)));
  copy(join(sources.piDir, "prompts"), "prompts");
  copy(join(sources.piDir, "capability-packs"), "capability-packs");
  writeFileSync(
    join(backup, "sources.json"),
    JSON.stringify({ skillPaths: sources.skillPaths, disabledSkills: sources.disabledSkills, extensionPaths: sources.extensionPaths ?? [], extensionDisabled: sources.extensionDisabled ?? [], extensionsEnabled: !!sources.extensionsEnabled, piPackages: packageSources(sources), mcpServers: sources.mcpServers ?? [] }, null, 2),
    { mode: 0o600 },
  );
  return backup;
}

/** Collect the link inputs of one step; read-only. */
function collect(step: MigrationStep, service: PluginService, sources: LegacySources, claimed: { mcp: Set<string>; prompts: Set<string> }): LinkInput[] {
  const cwd = resolve(sources.cwd ?? process.cwd());
  const disabledSkills = new Set(sources.disabledSkills);
  const mcpState = new Map((sources.mcpServers ?? []).map((server) => [server.name, server.enabled]));
  const mcpOff = (names: string[]) => names.filter((name) => mcpState.get(name) === false).map((name) => `mcp/${name}`);
  const withDisabled = (input: LinkInput, disabled: string[]): LinkInput & { disabledComponents?: string[] } => ({ ...input, ...(disabled.length ? { disabledComponents: disabled } : {}) });

  switch (step) {
    case "packs": {
      const out: LinkInput[] = [];
      for (const pack of readPacks(sources.piDir)) {
        const skillsRoot = packSkillsRoot(sources.piDir, pack.id);
        const discovered = discoverSkills([skillsRoot], cwd);
        // Pack contributions are named after the skill directory; Pi names skills by front matter.
        const found = new Map([...discovered.map((skill) => [basename(skill.path), skill] as const), ...discovered.map((skill) => [skill.name, skill] as const)]);
        const skills = pack.contributions.filter((c) => c.kind === "skill" && found.has(c.name)).map((c) => found.get(c.name)!);
        const prompts = pack.contributions
          .filter((c) => c.kind === "prompt")
          .map((c) => ({ name: c.name, path: resolve(sources.piDir, "prompts", `${c.name}.md`) }))
          .filter((p) => within(resolve(sources.piDir, "prompts"), p.path));
        const mcp = pack.contributions.filter((c) => c.kind === "mcp" && mcpState.has(c.name)).map((c) => c.name);
        for (const p of prompts) claimed.prompts.add(p.path);
        for (const name of mcp) claimed.mcp.add(name);
        const disabled = [
          ...skills.filter((s) => disabledSkills.has(s.name) || pack.contributions.some((c) => c.kind === "skill" && c.name === s.name && !c.enabled)).map((s) => `skills/${s.name}`),
          ...pack.contributions.filter((c) => c.kind === "prompt" && !c.enabled).map((c) => `commands/${c.name}`),
          ...mcpOff(mcp),
        ];
        out.push(
          withDisabled(
            {
              id: slugId("migrated-pack", pack.id),
              name: pack.name,
              source: "capability-pack",
              origin: { kind: "migrated", path: resolve(sources.piDir, "capability-packs", pack.id) },
              root: resolve(sources.piDir, "capability-packs", pack.id),
              skills,
              prompts,
              mcp,
              // Packs the user switched off stay off; disabled packs keep their parts off via the plugin switch.
              enabled: pack.enabled || skills.some((s) => !disabledSkills.has(s.name)),
              trusted: true,
            },
            disabled,
          ),
        );
      }
      return out;
    }
    case "pi-packages":
      return piPackages(sources).map(({ source, root, parts }) => {
        const skills = discoverSkills(parts.skillDirs, cwd);
        const prompts = parts.promptDirs.flatMap((dir) =>
          readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith(".md")).map((e) => ({ name: e.name.slice(0, -3), path: join(dir, e.name) })),
        );
        return withDisabled(
          {
            id: slugId("migrated-pi", parts.name),
            name: parts.name,
            ...(parts.version ? { version: parts.version } : {}),
            ...(parts.description ? { description: parts.description } : {}),
            source: "pi-package",
            origin: { kind: "migrated", path: root, relativePath: source },
            root,
            skills,
            prompts,
            extensions: parts.extensions,
            // Pi only loaded package extensions with 扩展 switched on: keep that as the trust state.
            trusted: !!sources.extensionsEnabled,
          },
          skills.filter((s) => disabledSkills.has(s.name)).map((s) => `skills/${s.name}`),
        );
      });
    case "skills": {
      const pluginRoot = resolve(service.root);
      const packRoots = new Set(readPacks(sources.piDir).map((pack) => packSkillsRoot(sources.piDir, pack.id)));
      const paths = sources.skillPaths.map((p) => resolve(cwd, p)).filter((p) => !packRoots.has(p) && !within(pluginRoot, p));
      return discoverSkills(paths, cwd).map((skill) => ({
        id: slugId("migrated-skill", skill.name),
        name: skill.name,
        source: "skill",
        origin: { kind: "migrated", path: skill.path },
        root: isDir(skill.path) ? skill.path : dirname(skill.path),
        skills: [skill],
        enabled: !disabledSkills.has(skill.name),
        trusted: true,
      }));
    }
    case "mcp": {
      const owned = service.mcpOwners();
      const names = [...mcpState.keys()].filter((name) => !claimed.mcp.has(name) && (!owned.has(name) || owned.get(name) === MIGRATED_MCP_ID));
      if (!names.length) return [];
      for (const name of names) claimed.mcp.add(name);
      return [
        withDisabled(
          { id: MIGRATED_MCP_ID, name: "手动添加的连接器", source: "openbuddy", origin: { kind: "migrated", path: "mcp.json" }, mcp: names, trusted: true },
          mcpOff(names),
        ),
      ];
    }
    case "prompts": {
      const dir = resolve(sources.piDir, "prompts");
      if (!isDir(dir)) return [];
      return [
        {
          id: MIGRATED_PROMPTS_ID,
          name: "我的命令",
          source: "openbuddy",
          origin: { kind: "user", path: dir },
          root: dir,
          // Every `*.md` here not claimed by a pack belongs to 我的命令, including ones written later.
          promptDir: dir,
          trusted: true,
        },
      ];
    }
    case "extensions": {
      const paths = (sources.extensionPaths ?? []).map((path) => resolve(cwd, path));
      if (!paths.length) return [];
      const off = new Set((sources.extensionDisabled ?? []).map((path) => resolve(cwd, path)));
      return [
        {
          id: MIGRATED_EXTENSIONS_ID,
          name: "我的扩展",
          source: "openbuddy",
          origin: { kind: "migrated", path: "openbuddy.json#extensionPaths" },
          // Switched-off paths stay configured in openbuddy.json but are not part of the plugin.
          extensions: paths.filter((path) => !off.has(path)),
          enabled: !!sources.extensionsEnabled,
          trusted: true,
        },
      ];
    }
  }
}

/** Run the one-shot migration. Idempotent: a recorded success is skipped unless `force`. */
export function migrateLegacy(service: PluginService, sources: LegacySources, options: MigrateOptions = {}): MigrationResult {
  const existing = service.registry.read().migration;
  if (existing && !options.force) return { status: "skipped", state: existing };
  const now = options.now ?? Date.now();
  const backup = snapshot(service, sources, now);
  const failedPath = join(service.root, "migration-failed.json");
  const failed = (step: MigrationStep | "apply", error: unknown): MigrationResult => {
    const message = error instanceof Error ? error.message : String(error);
    writeFileSync(failedPath, JSON.stringify({ at: now, step, error: message, backup }, null, 2), { mode: 0o600 });
    return { status: "failed", step, error: message, backup };
  };

  const claimed = { mcp: new Set<string>(), prompts: new Set<string>() };
  const inputs: Array<LinkInput & { disabledComponents?: string[] }> = [];
  for (const step of MIGRATION_STEPS) {
    try {
      options.beforeStep?.(step);
      inputs.push(...collect(step, service, sources, claimed));
    } catch (error) {
      return failed(step, error);
    }
  }

  const current = service.registry.read().plugins;
  // Never overwrite a real (store) plugin that happens to use the same id.
  const usable = inputs.filter((input) => !current[input.id] || current[input.id].linked);
  const fresh = new Set(usable.filter((input) => !current[input.id]).map((input) => input.id));
  const records: PluginRecord[] = [];
  try {
    for (const input of usable) {
      const record = service.link(input);
      // Component switches mirror the legacy state only on first registration; later the user owns them.
      if (fresh.has(input.id) && input.disabledComponents?.length)
        service.registry.update((file) => void (file.plugins[input.id].disabledComponents = [...input.disabledComponents!].sort()));
      records.push(service.get(record.id) ?? record);
    }
    const state: MigrationState = { version: 1, at: now, backup, legacyActive: existing?.legacyActive ?? true, plugins: sorted([...(existing?.plugins ?? []), ...usable.map((input) => input.id)]) };
    service.registry.update((file) => void (file.migration = state));
    rmSync(failedPath, { force: true });
    return { status: "migrated", state, plugins: records };
  } catch (error) {
    // Put the registry back exactly as it was before this run.
    const saved = join(backup, "registry.json");
    if (existsSync(saved)) writeFileSync(service.registry.path, readFileSync(saved), { mode: 0o600 });
    else rmSync(service.registry.path, { force: true });
    return failed("apply", error);
  }
}

/** The last failed attempt (设置「数据管理」shows "插件迁移未完成，可重试"). */
export function migrationFailure(service: PluginService): { at: number; step: string; error: string; backup: string } | undefined {
  const data = readJson(join(service.root, "migration-failed.json"));
  return data && typeof data.step === "string" ? (data as { at: number; step: string; error: string; backup: string }) : undefined;
}

/** The runtime extension now serves migrated plugins: stop excluding them from `resources()`. */
export function retireLegacyLoaders(service: PluginService): MigrationState | undefined {
  return service.registry.update((file) => {
    if (file.migration) file.migration.legacyActive = false;
    return file.migration;
  });
}
