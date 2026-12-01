import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PluginService } from "./service.js";

/**
 * WorkBuddy 内置技能包 (20261130-buddy 补充)：把随应用分发的 WorkBuddy 技能集复制到
 * `<plugins>/builtin/openbuddy-workbuddy-skills/skills/`，再以 linked 插件登记进注册表。
 *
 * 源码资源在 `packages/services/builtin-skills/`（electron-builder `files` 会一并打进 asar）；
 * 运行时按文件内容比对复制到 userData（Pi 从磁盘读取，asar 内的路径不直接交给它），内容不变则跳过。
 * 技能名用目录名（frontmatter 里的中文名不影响注册），tier 由 `openbuddy-` 前缀判定为 builtin。
 */
export const BUILTIN_WORKBUDDY_PLUGIN_ID = "openbuddy-workbuddy-skills";
const PLUGIN_NAME = "WorkBuddy 内置技能";
const PLUGIN_VERSION = "1.0.0";
const PLUGIN_DESCRIPTION = "随应用分发的 WorkBuddy 内置技能集合（办公、文档、云服务、创意等）";

interface SkillCopy {
  name: string;
  path: string;
}

/** Copy `sourceRoot/<skill>/...` into `<pluginsRoot>/builtin/<id>/skills/<skill>/`, skipping unchanged files. */
export function materializeBuiltinSkills(pluginsRoot: string, sourceRoot: string): { dir: string; skills: SkillCopy[] } {
  const dir = join(pluginsRoot, "builtin", BUILTIN_WORKBUDDY_PLUGIN_ID);
  const skillsRoot = join(dir, "skills");
  const names = existsSync(sourceRoot)
    ? readdirSync(sourceRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && existsSync(join(sourceRoot, entry.name, "SKILL.md")))
        .map((entry) => entry.name)
        .sort()
    : [];
  // 旧版本留下的技能目录：新版本里没有就删掉。
  if (existsSync(skillsRoot))
    for (const entry of readdirSync(skillsRoot, { withFileTypes: true }))
      if (entry.isDirectory() && !names.includes(entry.name)) rmSync(join(skillsRoot, entry.name), { recursive: true, force: true });
  const skills: SkillCopy[] = [];
  for (const name of names) {
    const dest = join(skillsRoot, name);
    copyTree(join(sourceRoot, name), dest);
    skills.push({ name, path: dest });
  }
  const manifestDir = join(dir, ".openbuddy-plugin");
  mkdirSync(manifestDir, { recursive: true });
  const manifestPath = join(manifestDir, "plugin.json");
  const manifest = `${JSON.stringify({ name: BUILTIN_WORKBUDDY_PLUGIN_ID, version: PLUGIN_VERSION, description: PLUGIN_DESCRIPTION, author: "WorkBuddy", skills: "skills" }, null, 2)}\n`;
  if (!existsSync(manifestPath) || readFileSync(manifestPath, "utf8") !== manifest) writeFileSync(manifestPath, manifest);
  return { dir, skills };
}

function copyTree(src: string, dest: string): void {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    if (entry.name === ".DS_Store") continue;
    const from = join(src, entry.name);
    const to = join(dest, entry.name);
    if (entry.isDirectory()) copyTree(from, to);
    else if (entry.isFile()) {
      const bytes = readFileSync(from);
      if (existsSync(to)) {
        try {
          if (statSync(to).size === bytes.length && readFileSync(to).equals(bytes)) continue;
        } catch {
          /* rewrite below */
        }
      }
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, bytes);
    }
  }
}

/**
 * Materialize + register the built-in skill pack as a linked, trusted plugin (idempotent).
 * No-op when `sourceRoot` is missing (tests / gateway) or the resource holds no skills.
 */
export function registerBuiltinSkills(service: PluginService, sourceRoot: string | undefined): void {
  if (!sourceRoot) return;
  let materialized: { dir: string; skills: SkillCopy[] };
  try {
    materialized = materializeBuiltinSkills(service.root, sourceRoot);
  } catch {
    return;
  }
  if (!materialized.skills.length) return;
  try {
    service.link({
      id: BUILTIN_WORKBUDDY_PLUGIN_ID,
      name: PLUGIN_NAME,
      version: PLUGIN_VERSION,
      description: PLUGIN_DESCRIPTION,
      source: "skill",
      origin: { kind: "import", importSource: "builtin", path: materialized.dir },
      root: materialized.dir,
      skills: materialized.skills,
      trusted: true,
      enabled: true,
    });
  } catch {
    /* 登记失败不影响其它插件 */
  }
}
