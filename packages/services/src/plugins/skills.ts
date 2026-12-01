import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { SkillInfo, SkillTier } from "@openbuddy/protocol/dto";
import { frontMatter, pluginIdOf, within } from "./manifest.js";
import type { PluginRecord } from "./registry.js";
import type { PluginResources, PluginService } from "./service.js";

/**
 * Skills 打通 (20261130-buddy B1-10 §7.1.6)：技能列表由插件注册表驱动。
 *
 * - 旧加载器（skillPaths / `<pi>/skills` / 项目 `.pi/skills`）发现的技能与注册表插件里的技能合并成一张表；
 *   同一目录只出现一次，归属插件取注册表。
 * - 同名技能按「项目 > 用户创建 > 市场 > 内置」排序，第一名生效，其余标 `shadowedBy`；
 *   用户可在 `<plugins>/skill-preferences.json` 里指定某个名字用哪一份。
 * - `userEdited`：插件技能目录里任一文件的 SHA-256 与安装（或迁移登记）时记下的 `fileHashes` 不同。
 * - Claude Code 技能（`~/.claude/skills`、`<cwd>/.claude/skills`）原地登记成单技能插件，不复制、不改文件。
 */
export const SKILL_TIERS: readonly SkillTier[] = ["project", "user", "market", "builtin"];

/** One concrete copy of a skill (the same name may have several). */
export interface SkillCandidate {
  name: string;
  /** Skill directory (holds SKILL.md). */
  path: string;
  tier: SkillTier;
  enabled: boolean;
  description?: string;
  displayName?: string;
  version?: string;
  pluginId?: string;
  userEdited?: boolean;
  agentCreated?: boolean;
  /** Pi's own scope label for legacy entries (`user` / `repo`). */
  scope?: string;
  market?: boolean;
}

export interface RankedSkill extends SkillCandidate {
  /** True for the copy the agent uses. */
  active: boolean;
  /** Path of the winning copy when this one is overridden. */
  shadowedBy?: string;
  /** Other copies with the same name. */
  alternatives: string[];
}

const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

const readMeta = (dir: string): Record<string, string> => {
  try {
    return frontMatter(readFileSync(join(dir, "SKILL.md"), "utf8").slice(0, 16 * 1024));
  } catch {
    return {};
  }
};

const isTrue = (value: string | undefined) => value === "true" || value === "yes";

/** Which tier an installed plugin's skills belong to. */
export function tierOfRecord(record: PluginRecord, skillDir: string, cwd: string): SkillTier {
  // Reserved builtin packs (openbuddy-* / builtin-*) stay builtin even if the plugins dir sits under the cwd.
  if (record.id.startsWith("builtin-") || record.id.startsWith("openbuddy-")) return "builtin";
  if (isProjectPath(skillDir, cwd)) return "project";
  if (isTrue(readMeta(skillDir).agent_created)) return "user";
  switch (record.origin.kind) {
    case "user":
    case "import":
      return "user";
    case "marketplace":
    case "zip":
      return "market";
    case "migrated":
      // 技能目录 / 我的命令 are the user's own; 能力包 and Pi 包 came from a market.
      return record.source === "skill" ? "user" : "market";
    default:
      return record.source === "skill" ? "user" : "market";
  }
}

/** A project skill lives under the session cwd (but a cwd of `~` does not make every user skill a project one). */
export function isProjectPath(path: string, cwd: string): boolean {
  if (!cwd) return false;
  const root = real(cwd);
  if (root === real(homedir()) || root === dirname(root)) return false;
  return within(root, real(path));
}

/** Files of `skillDir` changed since the plugin recorded its hashes (added / removed count too). */
export function skillUserEdited(service: PluginService, record: PluginRecord, skillDir: string): boolean {
  const root = service.rootOf(record);
  if (!root || !Object.keys(record.fileHashes).length) return false;
  const rel = relative(real(root), real(skillDir)).split("\\").join("/");
  if (rel.startsWith("..")) return false;
  const prefix = rel ? `${rel}/` : "";
  const edits = service.edits(record.id);
  return [...edits.changed, ...edits.added, ...edits.removed].some((file) => file.startsWith(prefix));
}

/** Skill copies held by registry plugins (store or linked), with their owner and tier. */
export function registrySkillCandidates(service: PluginService, cwd: string): SkillCandidate[] {
  const plugins = service.registry.read().plugins;
  const out: SkillCandidate[] = [];
  for (const record of Object.values(plugins)) {
    let skills: Array<{ name: string; path: string }>;
    try {
      const manifest = service.manifestOf(record, plugins);
      const root = service.rootOf(record) ?? "";
      skills = manifest.skillNames.map((name, i) => ({ name, path: resolve(root, manifest.skills[i]) }));
    } catch {
      continue;
    }
    for (const skill of skills) {
      if (!existsSync(join(skill.path, "SKILL.md"))) continue;
      const meta = readMeta(skill.path);
      out.push({
        name: skill.name,
        path: skill.path,
        tier: tierOfRecord(record, skill.path, cwd),
        enabled: record.enabled && !(record.disabledComponents ?? []).includes(`skills/${skill.name}`),
        ...(meta.description ? { description: meta.description } : {}),
        ...(meta.displayName ? { displayName: meta.displayName } : {}),
        ...(meta.version ? { version: meta.version } : {}),
        pluginId: record.id,
        userEdited: skillUserEdited(service, record, skill.path),
        ...(isTrue(meta.agent_created) ? { agentCreated: true } : {}),
        scope: "plugin",
      });
    }
  }
  return out;
}

/** Tier of a skill only the old loaders know about. */
export function tierOfLegacy(skill: SkillInfo, cwd: string, builtinRoots: string[] = []): SkillTier {
  const path = skill.path ?? "";
  if (skill.scope === "bundled") return "builtin";
  if (path && builtinRoots.some((root) => within(real(root), real(path)))) return "builtin";
  if (path && isProjectPath(path, cwd)) return "project";
  if (skill.market) return "market";
  return "user";
}

/** Rank every copy: per name the preferred path wins, else the best tier (stable by input order). */
export function rankSkills(candidates: SkillCandidate[], preferences: Record<string, string> = {}): RankedSkill[] {
  const groups = new Map<string, SkillCandidate[]>();
  for (const candidate of candidates) groups.set(candidate.name, [...(groups.get(candidate.name) ?? []), candidate]);
  const out: RankedSkill[] = [];
  for (const [name, group] of groups) {
    const order = group
      .map((candidate, index) => ({ candidate, index }))
      .sort((a, b) => SKILL_TIERS.indexOf(a.candidate.tier) - SKILL_TIERS.indexOf(b.candidate.tier) || a.index - b.index)
      .map((entry) => entry.candidate);
    const preferred = preferences[name] ? order.find((candidate) => real(candidate.path) === real(preferences[name])) : undefined;
    // A switched-off copy does not hide an enabled one.
    const winner = preferred ?? order.find((candidate) => candidate.enabled) ?? order[0];
    for (const candidate of order)
      out.push({
        ...candidate,
        active: candidate === winner,
        ...(candidate === winner ? {} : { shadowedBy: winner.path }),
        alternatives: order.filter((other) => other !== candidate).map((other) => other.path),
      });
  }
  return out;
}

/** `<plugins>/skill-preferences.json`: name → chosen skill directory. */
export class SkillPreferences {
  readonly path: string;
  constructor(pluginsRoot: string) {
    this.path = join(pluginsRoot, "skill-preferences.json");
  }
  read(): Record<string, string> {
    try {
      const data = JSON.parse(readFileSync(this.path, "utf8")) as unknown;
      if (!data || typeof data !== "object" || Array.isArray(data)) return {};
      return Object.fromEntries(Object.entries(data as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    } catch {
      return {};
    }
  }
  /** Choose `path` for `name`; `undefined` goes back to the default order. */
  set(name: string, path: string | undefined): Record<string, string> {
    const value = this.read();
    if (path) value[name] = path;
    else delete value[name];
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
    renameSync(tmp, this.path);
    return value;
  }
}

export interface SkillListOptions {
  cwd: string;
  /** Directories of skills shipped with the app. */
  builtinRoots?: string[];
}

/**
 * The 技能 page list: legacy entries (as the old loaders discover them) merged with registry plugins.
 * The same directory appears once; legacy entries a plugin owns get its id, tier and user_edited flag.
 */
export function buildSkillList(service: PluginService, legacy: SkillInfo[], options: SkillListOptions): SkillInfo[] {
  const fromRegistry = registrySkillCandidates(service, options.cwd);
  const byPath = new Map(fromRegistry.map((candidate) => [real(candidate.path), candidate]));
  const candidates: SkillCandidate[] = [];
  const seen = new Set<string>();
  for (const skill of legacy) {
    const key = skill.path ? real(skill.path) : `legacy:${skill.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const owned = skill.path ? byPath.get(key) : undefined;
    candidates.push({
      ...(owned ?? {}),
      name: skill.name,
      path: skill.path ?? "",
      tier: owned?.tier ?? tierOfLegacy(skill, options.cwd, options.builtinRoots),
      // The old loaders' own switch (disabledSkills) still decides while they serve the skill.
      enabled: skill.enabled && (owned ? owned.enabled : true),
      ...(skill.description ? { description: skill.description } : {}),
      ...(skill.displayName ? { displayName: skill.displayName } : {}),
      ...(skill.version ? { version: skill.version } : {}),
      ...(skill.scope ? { scope: skill.scope } : {}),
      ...(skill.market ? { market: true } : {}),
    });
  }
  for (const candidate of fromRegistry) {
    const key = real(candidate.path);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(candidate);
  }
  return rankSkills(candidates, new SkillPreferences(service.root).read()).map(toInfo);
}

const toInfo = (skill: RankedSkill): SkillInfo => ({
  name: skill.name,
  ...(skill.displayName ? { displayName: skill.displayName } : {}),
  ...(skill.description ? { description: skill.description } : {}),
  scope: skill.scope ?? (skill.pluginId ? "plugin" : "user"),
  enabled: skill.enabled,
  userInvocable: true,
  ...(skill.path ? { path: skill.path } : {}),
  ...(skill.version ? { version: skill.version } : {}),
  ...(skill.market ? { market: true } : {}),
  tier: skill.tier,
  active: skill.active,
  ...(skill.shadowedBy ? { shadowedBy: skill.shadowedBy } : {}),
  ...(skill.alternatives.length ? { alternatives: skill.alternatives } : {}),
  ...(skill.pluginId ? { pluginId: skill.pluginId } : {}),
  ...(skill.userEdited ? { userEdited: true } : {}),
  ...(skill.agentCreated ? { agentCreated: true } : {}),
});

/**
 * Drop registry skill directories that lose their name to another copy, so Pi never loads two
 * skills with one name (Pi keeps the first one it sees: the old loaders' copies come first).
 */
export function applySkillRanking(service: PluginService, resources: PluginResources, legacy: SkillInfo[], options: SkillListOptions): PluginResources {
  const losers = new Set(
    buildSkillList(service, legacy, options)
      .filter((skill) => skill.pluginId && !skill.active && skill.path)
      .map((skill) => real(skill.path!)),
  );
  if (!losers.size) return resources;
  return { ...resources, skillPaths: resources.skillPaths.filter((path) => !losers.has(real(path))) };
}

/**
 * Skill directories the session must not load (B1-10 运行时收尾): every copy that loses its name
 * to another copy which really reaches Pi — a legacy-loader copy, or a registry copy handed over in
 * `resources.skillPaths`. A loser whose winner does not load (untrusted / still served by the old
 * loaders) stays, so the name never disappears from the session.
 */
export function shadowedSkillDirs(service: PluginService, resources: PluginResources, legacy: SkillInfo[], options: SkillListOptions): string[] {
  const loads = new Set([...legacy.flatMap((skill) => (skill.path ? [real(skill.path)] : [])), ...resources.skillPaths.map(real)]);
  return [
    ...new Set(
      buildSkillList(service, legacy, options)
        .filter((skill) => !skill.active && skill.path && skill.shadowedBy && loads.has(real(skill.shadowedBy)))
        .map((skill) => real(skill.path!)),
    ),
  ];
}

/**
 * Choose which copy of `name` the agent uses (`path` undefined → default order). The path must be
 * one of the listed copies; returns the refreshed list.
 */
export function setPreferredSkill(service: PluginService, legacy: SkillInfo[], options: SkillListOptions, name: string, path?: string): SkillInfo[] {
  if (path) {
    const copies = buildSkillList(service, legacy, options).filter((skill) => skill.name === name && skill.path);
    if (!copies.some((skill) => real(skill.path!) === real(path))) throw Error(`skill_not_found: 没有名为 ${name} 的这份技能：${path}`);
  }
  new SkillPreferences(service.root).set(name, path);
  return buildSkillList(service, legacy, options);
}

/** `~/.claude/skills` and `<cwd>/.claude/skills` (only the ones that exist). */
export function claudeSkillRoots(cwd?: string, home = homedir()): Array<{ root: string; scope: "user" | "project" }> {
  const out: Array<{ root: string; scope: "user" | "project" }> = [];
  const user = join(home, ".claude", "skills");
  if (existsSync(user)) out.push({ root: user, scope: "user" });
  if (cwd) {
    const project = join(cwd, ".claude", "skills");
    if (existsSync(project) && real(project) !== real(user)) out.push({ root: project, scope: "project" });
  }
  return out;
}

export interface ClaudeSkillImport {
  imported: Array<{ id: string; name: string; path: string; scope: "user" | "project"; already: boolean }>;
  skipped: Array<{ path: string; reason: string }>;
}

/**
 * 导入 Claude Code 技能：每个含 SKILL.md 的子目录原地登记为单技能插件（`claude-skill-<slug>`，
 * origin `import` / `claude-skills`）。文件留在原处，用户在 Claude Code 里的修改照常生效；重复导入幂等。
 */
export function importClaudeSkills(service: PluginService, roots: Array<{ root: string; scope: "user" | "project" }>): ClaudeSkillImport {
  const result: ClaudeSkillImport = { imported: [], skipped: [] };
  const existing = service.registry.read().plugins;
  for (const { root, scope } of roots) {
    let entries: string[];
    try {
      entries = readdirSync(root).filter((name) => !name.startsWith("."));
    } catch (error) {
      result.skipped.push({ path: root, reason: error instanceof Error ? error.message : String(error) });
      continue;
    }
    for (const entry of entries.sort()) {
      const dir = join(root, entry);
      try {
        if (!statSync(dir).isDirectory()) continue;
      } catch {
        continue;
      }
      if (!existsSync(join(dir, "SKILL.md"))) {
        result.skipped.push({ path: dir, reason: "缺少 SKILL.md" });
        continue;
      }
      const meta = readMeta(dir);
      const name = meta.name || basename(dir);
      const id = `claude-skill-${scope === "project" ? "p-" : ""}${pluginIdOf(name)}`.slice(0, 64);
      const already = !!existing[id];
      try {
        service.link({
          id,
          name,
          ...(meta.version ? { version: meta.version } : {}),
          ...(meta.description ? { description: meta.description } : {}),
          source: "skill",
          origin: { kind: "import", importSource: "claude-skills", path: dir },
          root: dir,
          skills: [{ name, path: dir }],
        });
        result.imported.push({ id, name, path: dir, scope, already });
      } catch (error) {
        result.skipped.push({ path: dir, reason: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return result;
}
