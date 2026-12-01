import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { MAX_VERSIONS, hashTree } from "./registry.js";
import { hasExecutableParts, readPluginManifest, within } from "./manifest.js";
import { scanPlugin } from "./scan.js";
import { execDigestOf, fail, safeVersion } from "./service-shared.js";
import type { PluginService } from "./service.js";

/**
 * 技能补丁 → 插件新版本 (20261130-buddy §6.6 / B3-6 / §6.7)。
 *
 * 技能补丁被评估达标并晋升时，不原地改文件，而是在 `store/<id>/<newVersion>/` 复制一份当前版本、
 * 把补丁写进对应的 SKILL.md，再更新注册表的 `version` / `versions` / 哈希 / 信任。
 * 这样：
 * - 详情页「版本」会多一条，`plugins_action` 的 `rollback` 可以回到上一版；
 * - `user_edited` 的技能（用户手动改过、现状哈希与安装时不同）一律拒绝自动晋升（§6.7）。
 */
export interface PromoteSkillInput {
  pluginId: string;
  /** Path of the SKILL.md relative to the plugin root (e.g. `skills/foo/SKILL.md`). */
  skillPath: string;
  /** The full new SKILL.md content. */
  content: string;
  reason?: string;
}

export interface PromoteSkillResult {
  pluginId: string;
  fromVersion: string;
  toVersion: string;
  skillPath: string;
}

export function bumpPatch(version: string): string {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  return m ? `${m[1]}.${m[2]}.${Number(m[3]) + 1}` : "0.0.1";
}

const safeRel = (root: string, rel: string): string | undefined => {
  const target = resolve(root, rel);
  return within(root, target) && target !== root ? target : undefined;
};

/** Set `version` in the manifest that `detectPluginSource` reads, so `readPluginManifest` agrees. */
export function setManifestVersion(root: string, version: string): void {
  for (const dir of [".openbuddy-plugin", ".codebuddy-plugin", ".claude-plugin"]) {
    const file = join(root, dir, "plugin.json");
    if (!existsSync(file)) continue;
    try {
      const meta = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      if (meta && typeof meta === "object") {
        meta.version = version;
        writeFileSync(file, JSON.stringify(meta, null, 2));
        return;
      }
    } catch {
      /* malformed manifest: leave the file alone */
    }
  }
  const pkg = join(root, "package.json");
  if (existsSync(pkg)) {
    try {
      const meta = JSON.parse(readFileSync(pkg, "utf8")) as Record<string, unknown>;
      if (meta?.pi && typeof meta.pi === "object") {
        meta.version = version;
        writeFileSync(pkg, JSON.stringify(meta, null, 2));
        return;
      }
    } catch {
      /* ignore */
    }
  }
  const pack = join(root, "pack.json");
  if (existsSync(pack)) {
    try {
      const meta = JSON.parse(readFileSync(pack, "utf8")) as Record<string, unknown>;
      meta.version = version;
      writeFileSync(pack, JSON.stringify(meta, null, 2));
      return;
    } catch {
      /* ignore */
    }
  }
  // Bare skill plugin: the version lives in SKILL.md front matter.
  const skill = join(root, "SKILL.md");
  if (existsSync(skill)) bumpFrontMatterVersion(skill, version);
}

const bumpFrontMatterVersion = (file: string, version: string): void => {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return;
  }
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!fm) return;
  const body = fm[1];
  const next = /^version\s*:.*$/m.test(body) ? body.replace(/^version\s*:.*$/m, `version: ${version}`) : `${body}\nversion: ${version}`;
  writeFileSync(file, text.replace(fm[0], `---\n${next}\n---`));
};

/** Whether the user changed this skill since the plugin recorded its install hashes. */
export function skillFileUserEdited(service: PluginService, pluginId: string, skillPath: string): boolean {
  const record = service.registry.read().plugins[pluginId];
  if (!record || record.linked) return false;
  const root = service.versionDir(pluginId, record.version);
  const target = safeRel(root, skillPath);
  if (!target || !existsSync(target)) return false;
  const key = relative(root, target).split(sep).join("/");
  const before = record.fileHashes[key];
  if (!before) return false;
  const now = hashTree(root)[key];
  return !!now && now !== before;
}

/**
 * Apply a skill patch as a new plugin version. Refuses linked plugins and user-edited skills.
 * The previous version stays on disk, so `plugins_action` `rollback` can return to it.
 */
export function promoteSkillVersion(service: PluginService, input: PromoteSkillInput): PromoteSkillResult {
  const { pluginId, content } = input;
  const record = service.registry.read().plugins[pluginId];
  if (!record) fail("plugin_not_found", `找不到插件 ${pluginId}`);
  if (record.linked) fail("plugin_update_unsupported", "迁移登记的插件不支持生成补丁版本");
  const currentDir = service.versionDir(pluginId, record.version);
  if (!existsSync(currentDir)) fail("plugin_not_found", `插件 ${pluginId} 的当前版本文件不存在`);
  const skillRel = input.skillPath.split(/[\\/]+/).filter(Boolean).join("/");
  const targetInCurrent = safeRel(currentDir, skillRel);
  if (!targetInCurrent) fail("plugin_invalid", "技能路径越界");
  if (skillFileUserEdited(service, pluginId, skillRel))
    fail("plugin_user_edited", `技能 ${skillRel} 被用户修改过，自动进化不会覆盖它`);

  const toVersion = safeVersion(bumpPatch(record.version));
  const newDir = service.versionDir(pluginId, toVersion);
  if (within(service.root, newDir)) rmSync(newDir, { recursive: true, force: true });
  cpSync(currentDir, newDir, { recursive: true });

  const targetInNew = safeRel(newDir, skillRel);
  if (!targetInNew) fail("plugin_invalid", "技能路径越界");
  writeFileSync(targetInNew!, content, { mode: 0o600 });
  // Keep the manifest's own version aligned so readPluginManifest/list agree.
  setManifestVersion(newDir, toVersion);

  const manifest = readPluginManifest(newDir);
  const execDigest = execDigestOf(manifest, newDir);
  const versions = [...record.versions.filter((v) => v !== toVersion), toVersion];
  while (versions.length > MAX_VERSIONS) {
    const dropped = versions.shift()!;
    rmSync(service.versionDir(pluginId, dropped), { recursive: true, force: true });
  }
  service.registry.update((file) => {
    const current = file.plugins[pluginId];
    if (!current) return;
    file.plugins[pluginId] = {
      ...current,
      version: toVersion,
      versions,
      fileHashes: hashTree(newDir),
      findings: scanPlugin(newDir),
      execDigest,
      trusted: !hasExecutableParts(manifest) || (current.trusted && current.execDigest === execDigest),
      updatedAt: Date.now(),
    };
  });
  return { pluginId, fromVersion: record.version, toVersion, skillPath: skillRel };
}

/** Read a skill file inside the plugin's active version (for building a patch preview). */
export function readSkillFile(service: PluginService, pluginId: string, skillPath: string): string | undefined {
  const record = service.registry.read().plugins[pluginId];
  if (!record) return undefined;
  const root = service.rootOf(record);
  if (!root) return undefined;
  const target = safeRel(root, skillPath);
  if (!target) return undefined;
  try {
    return readFileSync(target, "utf8");
  } catch {
    return undefined;
  }
}

/** Directory of a file's parent, exported for tests that build patches. */
export const dirOf = (file: string) => dirname(file);
