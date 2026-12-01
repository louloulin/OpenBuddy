import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { writeZip, type ZipEntry } from "../skills/zip.js";
import { hasExecutableParts, isPluginId, pluginIdOf, readPluginManifest, within, type PluginManifest } from "./manifest.js";
import { hashTree } from "./registry.js";
import { scanPlugin, type ScanFinding } from "./scan.js";
import type { PluginService } from "./service.js";
import { BUILTIN_CREATOR_PLUGIN_ID, BUILTIN_CREATOR_SKILLS } from "./creator-skills.js";
import { lineDiff, nextContent } from "./creator-diff.js";
import { PLUGIN_TEMPLATES, templateFiles, type PluginTemplate } from "./templates.js";

/**
 * Plugin Creator 的后端 (20261130-buddy §7.3 / §7.4，B2-2)：智能体工具 `ob_plugin_*` 与
 * `ob_skill_manage` 的纯文件逻辑，engine 侧只做参数解析与会话编排。
 *
 * 写权限边界：
 * - scaffold / package 只写 `<plugins>/drafts/`（路径解析后必须仍在其中，符号链接也不例外）。
 * - validate / try 只读，范围限于 drafts、已安装的 store 与内置技能目录。
 * - skill patch 只作用于 drafts，或 `agent_created: true` 且未被用户编辑（fileHashes 一致）的已装技能；
 *   清单、hooks、MCP、extensions 等可执行部分一律不能经由补丁改动。其余情况只能 propose（写进化候选）。
 * - 安装、卸载、启停、信任不在这里，只有界面能做（§7.4）。
 */

export { PLUGIN_TEMPLATES, pluginTemplateFiles, type PluginTemplate } from "./templates.js";
export { lineDiff } from "./creator-diff.js";

export const MAX_DRAFT_FILE_BYTES = 512 * 1024;
export const MAX_DRAFT_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_DRAFT_FILES = 500;

/** Pi skill name rule: lowercase a-z0-9 and single dashes, ≤ 64. */
const SKILL_NAME = /^[a-z0-9](?:[a-z0-9]|-(?!-)){0,62}[a-z0-9]$|^[a-z0-9]$/;

const fail = (code: string, message: string): never => {
  throw Error(`${code}: ${message}`);
};

export interface ValidationIssue {
  file?: string;
  message: string;
}

export interface DraftValidation {
  ok: boolean;
  path: string;
  manifest?: PluginManifest;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  findings: ScanFinding[];
  /** Executable parts (MCP / hooks / extensions): never run until the user trusts the installed plugin. */
  executable: { mcpServers: string[]; hookCount: number; extensions: string[] };
  needsTrust: boolean;
}

export interface SkillFrontMatter {
  name?: string;
  description?: string;
  agent_created?: string;
  quickPrompts?: string[];
  [key: string]: string | string[] | undefined;
}

/** YAML-lite front matter: `key: value` plus `key:` followed by `- item` lists (enough for SKILL.md). */
export function parseSkillFrontMatter(text: string): { data: SkillFrontMatter; body: string; present: boolean } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { data: {}, body: text, present: false };
  const data: SkillFrontMatter = {};
  let list: string | undefined;
  for (const line of match[1].split(/\r?\n/)) {
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && list) {
      (data[list] as string[]).push(unquote(item[1]));
      continue;
    }
    const kv = /^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    list = undefined;
    const value = kv[2].trim();
    if (value === "") {
      list = kv[1];
      data[list] = [];
    } else if (/^\[.*\]$/.test(value)) {
      data[kv[1]] = value.slice(1, -1).split(",").map((part) => unquote(part.trim())).filter(Boolean);
    } else data[kv[1]] = unquote(value);
  }
  return { data, body: text.slice(match[0].length), present: true };
}

const unquote = (value: string) => value.replace(/^["']|["']$/g, "").trim();

const isTrue = (value: unknown) => value === "true" || value === "yes";

/** Resolve through symlinks of the deepest existing ancestor, so a link cannot smuggle a path out. */
function realOf(path: string): string {
  let current = resolve(path);
  const tail: string[] = [];
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    tail.unshift(current.slice(parent.length).replace(/^[\\/]/, ""));
    current = parent;
  }
  try {
    current = realpathSync(current);
  } catch {
    /* keep the lexical path */
  }
  return tail.length ? join(current, ...tail) : current;
}

const withinReal = (root: string, child: string) => within(realOf(root), realOf(child));

function walkFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out.push(path);
      if (out.length > MAX_DRAFT_FILES) return;
    }
  };
  walk(root);
  return out;
}

const relPath = (root: string, path: string) => relative(root, path).split("\\").join("/");

const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

/** Files that make up executable parts or the manifest itself: a skill patch may never touch them. */
function isProtectedFile(rel: string, manifest: PluginManifest | undefined): boolean {
  const norm = rel.replace(/^\.\//, "");
  if (/^\.(?:openbuddy|codebuddy|claude)-plugin\//.test(norm)) return true;
  if (norm === "package.json" || norm === "pack.json" || norm === ".mcp.json" || norm.startsWith("hooks/")) return true;
  if (/\.(?:js|mjs|cjs|ts|sh|bash|zsh|py|rb|ps1|exe)$/i.test(norm)) return true;
  return !!manifest?.extensions.some((ext) => ext.replace(/^\.\//, "") === norm);
}

export interface PluginCreatorOptions {
  /** `<appData>/plugins` (the PluginService root). */
  pluginsRoot: string;
  /** `<appData>` — skill proposals go to `<appData>/evolution/skill-proposals/`. */
  appData: string;
  /** Installed plugins: name conflicts, patching agent-created skills. */
  service?: PluginService;
}

export interface SkillEntry {
  /** Patch target: `<pluginId>/<skillName>` for installed, the draft path for drafts. */
  target: string;
  name: string;
  description?: string;
  kind: "draft" | "installed" | "builtin";
  pluginId?: string;
  agentCreated: boolean;
  userEdited: boolean;
  enabled?: boolean;
  /** Whether `patch` may apply directly (otherwise only `propose`). */
  patchable: boolean;
}

export interface SkillPatch {
  target: string;
  /** File inside the skill directory (default `SKILL.md`). */
  file?: string;
  /** Replace exactly one occurrence of `oldText` with `newText` … */
  oldText?: string;
  newText?: string;
  /** … or replace the whole file. */
  content?: string;
  reason?: string;
}

export class PluginCreator {
  readonly draftsRoot: string;
  readonly builtinRoot: string;

  constructor(private readonly options: PluginCreatorOptions) {
    this.draftsRoot = join(options.pluginsRoot, "drafts");
    this.builtinRoot = join(options.pluginsRoot, "builtin");
  }

  /** A draft directory from a bare name or a path; must resolve strictly inside drafts. */
  draftDir(nameOrPath: string): string {
    if (typeof nameOrPath !== "string" || !nameOrPath.trim() || nameOrPath.includes("\0")) fail("plugin_path_invalid", "缺少草稿路径");
    const raw = nameOrPath.trim();
    const dir = isAbsolute(raw) || raw.includes("/") || raw.includes("\\") ? resolve(this.draftsRoot, raw) : join(this.draftsRoot, raw);
    if (!withinReal(this.draftsRoot, dir) || realOf(dir) === realOf(this.draftsRoot))
      fail("plugin_path_outside_drafts", `只能操作草稿目录 ${this.draftsRoot} 下的插件：${raw}`);
    return dir;
  }

  /** Read-only roots: drafts, installed store, built-in creator skills. */
  readableDir(nameOrPath: string): string {
    const raw = typeof nameOrPath === "string" ? nameOrPath.trim() : "";
    if (raw && isAbsolute(raw)) {
      const dir = resolve(raw);
      const roots = [this.draftsRoot, join(this.options.pluginsRoot, "store"), this.builtinRoot];
      if (roots.some((root) => withinReal(root, dir) && realOf(dir) !== realOf(root))) return dir;
      fail("plugin_path_outside_drafts", `只能读取草稿、已安装插件或内置技能目录：${raw}`);
    }
    return this.draftDir(raw);
  }

  /** `ob_plugin_scaffold`: create a draft skeleton from a template, then write the given files into it. */
  scaffold(input: { template: PluginTemplate; name: string; description?: string; files?: Array<{ path: string; content: string }>; overwrite?: boolean }): { path: string; files: string[] } {
    if (!PLUGIN_TEMPLATES.includes(input.template)) fail("plugin_template_unknown", `未知模板：${String(input.template)}`);
    const id = pluginIdOf(input.name ?? "");
    if (!isPluginId(id) || (id === "plugin" && !/^plugin$/i.test(String(input.name ?? "").trim()))) fail("plugin_name_invalid", "插件名需含字母或数字（会转成小写短横线形式）");
    const dir = this.draftDir(id);
    const exists = existsSync(dir);
    const written: string[] = [];
    if (!exists || input.overwrite) {
      if (exists) rmSync(dir, { recursive: true, force: true });
      for (const [rel, content] of Object.entries(templateFiles(input.template, id, input.description))) {
        this.writeDraftFile(dir, rel, content);
        written.push(rel);
      }
    } else if (!input.files?.length) fail("plugin_draft_exists", `草稿已存在：${id}（要重建请传 overwrite: true，或只传 files 写入文件）`);
    for (const file of input.files ?? []) {
      this.writeDraftFile(dir, file.path, file.content);
      if (!written.includes(file.path)) written.push(file.path.replace(/^\.\//, ""));
    }
    return { path: dir, files: written };
  }

  private writeDraftFile(dir: string, rel: string, content: string): void {
    if (typeof rel !== "string" || !rel.trim() || rel.includes("\0")) fail("plugin_path_invalid", "文件路径为空");
    if (typeof content !== "string") fail("plugin_path_invalid", `文件内容必须是文本：${rel}`);
    const target = resolve(dir, rel);
    if (!withinReal(dir, target) || target === dir) fail("plugin_path_outside_drafts", `文件路径越出草稿目录：${rel}`);
    if (Buffer.byteLength(content) > MAX_DRAFT_FILE_BYTES) fail("plugin_file_too_large", `${rel} 超过 ${MAX_DRAFT_FILE_BYTES / 1024} KB`);
    if (existsSync(target) && lstatSync(target).isSymbolicLink()) fail("plugin_path_outside_drafts", `不能写入符号链接：${rel}`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }

  /** `ob_plugin_validate`: manifest, front matter, name conflicts, sizes, referenced paths, gate scan. */
  validate(nameOrPath: string): DraftValidation {
    const dir = this.readableDir(nameOrPath);
    const isDraft = withinReal(this.draftsRoot, dir);
    const errors: ValidationIssue[] = [];
    const warnings: ValidationIssue[] = [];
    const empty = { mcpServers: [], hookCount: 0, extensions: [] };
    if (!existsSync(dir) || !statSync(dir).isDirectory())
      return { ok: false, path: dir, errors: [{ message: "草稿目录不存在" }], warnings, findings: [], executable: empty, needsTrust: false };
    let manifest: PluginManifest | undefined;
    try {
      manifest = readPluginManifest(dir);
    } catch (error) {
      errors.push({ message: error instanceof Error ? error.message : String(error) });
    }
    // Plugin manifest schema (OpenBuddy / CodeBuddy / Claude plugin.json).
    for (const metaDir of [".openbuddy-plugin", ".codebuddy-plugin", ".claude-plugin"]) {
      const file = join(dir, metaDir, "plugin.json");
      if (!existsSync(file)) continue;
      const rel = `${metaDir}/plugin.json`;
      let meta: Record<string, unknown> | undefined;
      try {
        const value = JSON.parse(readFileSync(file, "utf8")) as unknown;
        meta = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
        if (!meta) errors.push({ file: rel, message: "plugin.json 必须是 JSON 对象" });
      } catch {
        errors.push({ file: rel, message: "plugin.json 不是合法 JSON" });
      }
      if (meta) {
        if (typeof meta.name !== "string" || !meta.name.trim()) errors.push({ file: rel, message: "缺少 name" });
        else if (!isPluginId(meta.name)) warnings.push({ file: rel, message: `name 建议用小写短横线形式（会被转成 ${pluginIdOf(meta.name)}）` });
        if (typeof meta.version !== "string" || !/^\d+\.\d+\.\d+/.test(meta.version)) warnings.push({ file: rel, message: "version 建议用 x.y.z 形式" });
        if (typeof meta.description !== "string" || !meta.description.trim()) warnings.push({ file: rel, message: "缺少 description" });
        for (const key of ["skills", "commands", "agents", "extensions"]) {
          const value = meta[key];
          const items = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
          for (const item of items) {
            if (typeof item !== "string") continue;
            const target = resolve(dir, item);
            if (!within(dir, target)) errors.push({ file: rel, message: `${key} 引用的路径越出插件目录：${item}` });
            else if (!existsSync(target)) errors.push({ file: rel, message: `${key} 引用的路径不存在：${item}` });
          }
        }
        for (const key of ["hooks", "mcpServers"]) {
          const value = meta[key];
          if (typeof value !== "string") continue;
          const target = resolve(dir, value);
          if (!within(dir, target)) errors.push({ file: rel, message: `${key} 引用的路径越出插件目录：${value}` });
          else if (!existsSync(target)) errors.push({ file: rel, message: `${key} 引用的文件不存在：${value}` });
        }
      }
    }
    // Sizes.
    let total = 0;
    const files = walkFiles(dir);
    if (files.length > MAX_DRAFT_FILES) errors.push({ message: `文件过多（超过 ${MAX_DRAFT_FILES} 个）` });
    for (const file of files) {
      const size = statSync(file).size;
      total += size;
      if (size > MAX_DRAFT_FILE_BYTES) errors.push({ file: relPath(dir, file), message: `单个文件超过 ${MAX_DRAFT_FILE_BYTES / 1024} KB` });
      if (lstatSync(file).isSymbolicLink() && !withinReal(dir, file)) errors.push({ file: relPath(dir, file), message: "符号链接指向插件目录之外" });
    }
    if (total > MAX_DRAFT_TOTAL_BYTES) errors.push({ message: `插件总大小超过 ${MAX_DRAFT_TOTAL_BYTES / 1024 / 1024} MB` });
    // Skills: front matter rules (§7.3 step 3).
    if (manifest) {
      const seen = new Set<string>();
      for (const skillRel of manifest.skills) {
        const file = join(dir, skillRel, "SKILL.md");
        const rel = relPath(dir, file);
        const { data, body, present } = parseSkillFrontMatter(readFileSync(file, "utf8"));
        if (!present) {
          errors.push({ file: rel, message: "缺少 front matter（--- 包围的 name / description）" });
          continue;
        }
        const name = typeof data.name === "string" ? data.name : "";
        if (!name) errors.push({ file: rel, message: "front matter 缺少 name" });
        else if (!SKILL_NAME.test(name)) errors.push({ file: rel, message: `技能名 ${name} 只能用小写字母、数字和单个短横线，不超过 64 字符` });
        if (name && seen.has(name)) errors.push({ file: rel, message: `插件内技能重名：${name}` });
        seen.add(name);
        const description = typeof data.description === "string" ? data.description : "";
        if (!description) errors.push({ file: rel, message: "front matter 缺少 description" });
        else if (description.length > 1024) errors.push({ file: rel, message: "description 超过 1024 字符" });
        else if (description.length < 20) warnings.push({ file: rel, message: "description 太短：用第三人称写清做什么、什么时候用" });
        if (isDraft && !isTrue(data.agent_created)) errors.push({ file: rel, message: "智能体生成的技能 front matter 必须带 agent_created: true" });
        else if (data.agent_created !== undefined && !["true", "false", "yes", "no"].includes(String(data.agent_created)))
          errors.push({ file: rel, message: "agent_created 只能是 true 或 false" });
        if (data.quickPrompts === undefined) warnings.push({ file: rel, message: "建议提供 quickPrompts（固定 3 条）" });
        else if (!Array.isArray(data.quickPrompts) || data.quickPrompts.length !== 3)
          errors.push({ file: rel, message: `quickPrompts 必须正好 3 条（现有 ${Array.isArray(data.quickPrompts) ? data.quickPrompts.length : 0} 条）` });
        if (!body.trim()) errors.push({ file: rel, message: "技能正文为空" });
      }
      if (manifest.skills.length + manifest.commandNames.length + manifest.agentNames.length + manifest.hookCount + Object.keys(manifest.mcpServers).length + manifest.extensions.length === 0)
        warnings.push({ message: "插件里还没有任何组成部分（技能 / 命令 / 专家 / 连接器 / hooks）" });
      // Name conflicts with installed plugins.
      const installed = this.options.service?.get(manifest.id);
      if (installed) warnings.push({ message: `已安装同名插件 ${installed.name}（${installed.version}）：安装时会作为它的更新` });
      if (manifest.id === BUILTIN_CREATOR_PLUGIN_ID && isDraft) errors.push({ message: `插件名 ${manifest.id} 为内置保留` });
    }
    const findings = scanPlugin(dir);
    for (const finding of findings)
      (finding.severity === "block" ? errors : warnings).push({ file: `${finding.file}:${finding.line}`, message: `安全扫描：${finding.rule}` });
    const executable = manifest
      ? { mcpServers: Object.keys(manifest.mcpServers), hookCount: manifest.hookCount, extensions: manifest.extensions }
      : empty;
    return { ok: errors.length === 0, path: dir, ...(manifest ? { manifest } : {}), errors, warnings, findings, executable, needsTrust: !!manifest && hasExecutableParts(manifest) };
  }

  /** `ob_plugin_package`: write `checksums.json` and a zip into drafts (`drafts/.packages/<id>-<version>.zip`). */
  package(nameOrPath: string): { zipPath: string; bytes: number; files: string[]; checksums: Record<string, string> } {
    const dir = this.draftDir(nameOrPath);
    const check = this.validate(dir);
    if (!check.ok || !check.manifest) fail("plugin_invalid", `校验未通过，不能打包：${check.errors.map((e) => (e.file ? `${e.file} ${e.message}` : e.message)).slice(0, 5).join("；")}`);
    const manifest = check.manifest!;
    const files = walkFiles(dir).map((file) => relPath(dir, file)).filter((rel) => rel !== "checksums.json").sort();
    const checksums: Record<string, string> = {};
    for (const rel of files) checksums[rel] = sha256(readFileSync(join(dir, rel)));
    writeFileSync(join(dir, "checksums.json"), `${JSON.stringify({ algorithm: "sha256", files: checksums }, null, 2)}\n`);
    const entries: ZipEntry[] = [...files, "checksums.json"].map((rel) => ({ name: `${manifest.id}/${rel}`, bytes: readFileSync(join(dir, rel)) }));
    const zip = writeZip(entries);
    const out = join(this.draftsRoot, ".packages", `${manifest.id}-${manifest.version.replace(/[^A-Za-z0-9._+-]/g, "_")}.zip`);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, zip);
    return { zipPath: out, bytes: zip.length, files: [...files, "checksums.json"], checksums };
  }

  /**
   * `ob_plugin_try` preparation: what an isolated trial session may load from the draft. Only text
   * parts (skills, prompt templates, agents) are loaded; executable parts are listed as untrusted
   * and never run during a trial.
   */
  trial(nameOrPath: string): {
    path: string;
    validation: DraftValidation;
    skills: Array<{ name: string; description: string; body: string }>;
    commands: Array<{ name: string; body: string }>;
    agents: Array<{ name: string; body: string }>;
    untrusted: { mcpServers: string[]; hookCount: number; extensions: string[] };
  } {
    const dir = this.draftDir(nameOrPath);
    const validation = this.validate(dir);
    if (!validation.manifest) fail("plugin_invalid", validation.errors.map((e) => e.message).join("；") || "无法读取插件清单");
    const manifest = validation.manifest!;
    const skills = manifest.skills.map((rel) => {
      const { data, body } = parseSkillFrontMatter(readFileSync(join(dir, rel, "SKILL.md"), "utf8"));
      return { name: String(data.name ?? rel), description: String(data.description ?? ""), body: body.trim() };
    });
    const markdownIn = (dirs: string[]) =>
      dirs.flatMap((rel) => {
        const base = resolve(dir, rel);
        if (!existsSync(base) || !statSync(base).isDirectory()) return [];
        return readdirSync(base)
          .filter((name) => name.endsWith(".md"))
          .sort()
          .map((name) => ({ name: name.slice(0, -3), body: readFileSync(join(base, name), "utf8").trim() }));
      });
    const metaDirs = (key: string, fallback: string[]) => {
      for (const metaDir of [".openbuddy-plugin", ".codebuddy-plugin", ".claude-plugin"]) {
        const file = join(dir, metaDir, "plugin.json");
        if (!existsSync(file)) continue;
        try {
          const value = (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)[key];
          if (typeof value === "string") return [value];
          if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
        } catch {
          /* validation reports it */
        }
      }
      return fallback;
    };
    const agentDirs = metaDirs("agents", ["agents"]).filter((rel) => within(dir, resolve(dir, rel)));
    return {
      path: dir,
      validation,
      skills,
      commands: markdownIn(manifest.commandDirs),
      agents: markdownIn(agentDirs),
      untrusted: validation.executable,
    };
  }

  /** `ob_skill_manage list`: drafts, installed and built-in skills with patch eligibility. */
  listSkills(): SkillEntry[] {
    const out: SkillEntry[] = [];
    if (existsSync(this.draftsRoot))
      for (const entry of readdirSync(this.draftsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
        const dir = join(this.draftsRoot, entry.name);
        try {
          const manifest = readPluginManifest(dir);
          for (const rel of manifest.skills) {
            const { data } = parseSkillFrontMatter(readFileSync(join(dir, rel, "SKILL.md"), "utf8"));
            out.push({ target: relPath(this.draftsRoot, join(dir, rel)) || entry.name, name: String(data.name ?? rel), ...(data.description ? { description: String(data.description) } : {}), kind: "draft", agentCreated: isTrue(data.agent_created), userEdited: false, patchable: true });
          }
        } catch {
          /* not a plugin yet */
        }
      }
    const service = this.options.service;
    if (service)
      for (const record of Object.values(service.registry.read().plugins)) {
        let manifest: PluginManifest;
        try {
          manifest = service.manifest(record.id);
        } catch {
          continue;
        }
        const edits = service.edits(record.id);
        const edited = new Set([...edits.changed, ...edits.added, ...edits.removed]);
        const dir = service.versionDir(record.id, record.version);
        manifest.skills.forEach((rel, index) => {
          const { data } = parseSkillFrontMatter(readFileSync(join(dir, rel, "SKILL.md"), "utf8"));
          const agentCreated = isTrue(data.agent_created);
          out.push({ target: `${record.id}/${manifest.skillNames[index]}`, name: manifest.skillNames[index], ...(data.description ? { description: String(data.description) } : {}), kind: "installed", pluginId: record.id, agentCreated, userEdited: edited.size > 0, enabled: record.enabled, patchable: agentCreated && edited.size === 0 });
        });
      }
    for (const skill of BUILTIN_CREATOR_SKILLS) {
      const { data } = parseSkillFrontMatter(skill.content);
      out.push({ target: `${BUILTIN_CREATOR_PLUGIN_ID}/${skill.name}`, name: skill.name, ...(data.description ? { description: String(data.description) } : {}), kind: "builtin", pluginId: BUILTIN_CREATOR_PLUGIN_ID, agentCreated: false, userEdited: false, patchable: false });
    }
    return out;
  }

  /** `ob_skill_manage patch`: apply directly to a draft or an agent-created, unedited installed skill. */
  patchSkill(patch: SkillPatch): { target: string; file: string; kind: "draft" | "installed"; diff: string } {
    const located = this.locateSkill(patch.target);
    if (located.kind === "builtin") fail("skill_patch_denied", "内置技能不能修改；请用 propose 提交改进建议");
    const fileRel = (patch.file ?? "SKILL.md").replace(/^\.\//, "");
    const file = resolve(located.skillDir, fileRel);
    if (!withinReal(located.skillDir, file) || file === located.skillDir) fail("skill_patch_denied", `文件越出技能目录：${fileRel}`);
    const pluginRel = relPath(located.pluginDir, file);
    if (isProtectedFile(pluginRel, located.manifest)) fail("skill_patch_denied", `补丁不能改动清单或可执行部分（${pluginRel}）；这些只能由用户在插件工作室修改`);
    if (located.kind === "installed") {
      const service = this.options.service!;
      const record = service.get(located.pluginId!)!;
      const edits = service.edits(record.id);
      if (edits.changed.length || edits.added.length || edits.removed.length)
        fail("skill_user_edited", `技能 ${located.name} 已被用户编辑过（${[...edits.changed, ...edits.added, ...edits.removed].slice(0, 3).join("、")}），不能直接修改；请用 propose 生成改进建议`);
      const { data } = parseSkillFrontMatter(readFileSync(join(located.skillDir, "SKILL.md"), "utf8"));
      if (!isTrue(data.agent_created)) fail("skill_patch_denied", `技能 ${located.name} 不是智能体创建的（agent_created 不为 true），只能用 propose 生成改进建议`);
    }
    const before = existsSync(file) ? readFileSync(file, "utf8") : "";
    const after = nextContent(before, patch);
    if (fileRel === "SKILL.md" && located.kind === "installed" && !isTrue(parseSkillFrontMatter(after).data.agent_created))
      fail("skill_patch_denied", "补丁不能去掉 agent_created: true");
    if (Buffer.byteLength(after) > MAX_DRAFT_FILE_BYTES) fail("plugin_file_too_large", `${fileRel} 超过 ${MAX_DRAFT_FILE_BYTES / 1024} KB`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, after);
    const findings = scanPlugin(located.pluginDir).filter((finding) => finding.severity === "block" && finding.file.split("\\").join("/") === pluginRel);
    if (findings.length) {
      if (before) writeFileSync(file, before);
      else rmSync(file, { force: true });
      fail("plugin_blocked", `补丁引入高危内容，已撤回：${findings.map((f) => `${f.file}:${f.line} ${f.rule}`).join("；")}`);
    }
    if (located.kind === "installed") {
      // Keep the baseline in step: the change is the agent's, so it must not count as 用户改过.
      const service = this.options.service!;
      service.registry.update((registry) => {
        const record = registry.plugins[located.pluginId!];
        record.fileHashes = hashTree(located.pluginDir);
        record.findings = scanPlugin(located.pluginDir);
        record.updatedAt = Date.now();
      });
    }
    return { target: patch.target, file: fileRel, kind: located.kind === "installed" ? "installed" : "draft", diff: lineDiff(fileRel, before, after) };
  }

  /** `ob_skill_manage propose`: an evolution candidate (`<appData>/evolution/skill-proposals/<id>/`), never applied. */
  proposeSkillPatch(patch: SkillPatch): { id: string; path: string; diff: string } {
    const located = this.locateSkill(patch.target);
    const fileRel = (patch.file ?? "SKILL.md").replace(/^\.\//, "");
    const file = resolve(located.skillDir, fileRel);
    if (!within(located.skillDir, file) || file === located.skillDir) fail("skill_patch_denied", `文件越出技能目录：${fileRel}`);
    const before = located.kind === "builtin" ? located.builtinContent ?? "" : existsSync(file) ? readFileSync(file, "utf8") : "";
    const after = nextContent(before, patch);
    const diff = lineDiff(fileRel, before, after);
    const id = `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${sha256(`${patch.target}\n${fileRel}\n${after}`).slice(0, 8)}`;
    const dir = join(this.options.appData, "evolution", "skill-proposals", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "patch.diff"), diff);
    writeFileSync(join(dir, "after.txt"), after);
    writeFileSync(
      join(dir, "proposal.json"),
      `${JSON.stringify({ id, kind: "skill-patch", status: "candidate", target: patch.target, skill: located.name, file: fileRel, reason: patch.reason ?? "", createdAt: Date.now(), beforeSha256: sha256(before), afterSha256: sha256(after) }, null, 2)}\n`,
    );
    return { id, path: dir, diff };
  }

  private locateSkill(target: string): {
    kind: "draft" | "installed" | "builtin";
    name: string;
    pluginDir: string;
    skillDir: string;
    manifest?: PluginManifest;
    pluginId?: string;
    builtinContent?: string;
  } {
    if (typeof target !== "string" || !target.trim()) fail("skill_not_found", "缺少 target");
    const raw = target.trim();
    const [head, ...rest] = raw.split("/");
    const builtin = head === BUILTIN_CREATOR_PLUGIN_ID ? BUILTIN_CREATOR_SKILLS.find((skill) => skill.name === rest.join("/")) : undefined;
    if (builtin)
      return { kind: "builtin", name: builtin.name, pluginDir: join(this.builtinRoot, BUILTIN_CREATOR_PLUGIN_ID), skillDir: join(this.builtinRoot, BUILTIN_CREATOR_PLUGIN_ID, "skills", builtin.name), pluginId: BUILTIN_CREATOR_PLUGIN_ID, builtinContent: builtin.content };
    const service = this.options.service;
    const record = !isAbsolute(raw) && isPluginId(head) && rest.length <= 1 ? service?.get(head) : undefined;
    if (record && service) {
      const manifest = service.manifest(record.id);
      const pluginDir = service.versionDir(record.id, record.version);
      const index = rest.length ? manifest.skillNames.indexOf(rest[0]) : manifest.skills.length === 1 ? 0 : -1;
      if (index < 0) fail("skill_not_found", `插件 ${record.id} 里没有技能 ${rest[0] ?? "（请写 插件id/技能名）"}`);
      return { kind: "installed", name: manifest.skillNames[index], pluginDir, skillDir: resolve(pluginDir, manifest.skills[index]), manifest, pluginId: record.id };
    }
    // Otherwise a draft: `<draft>` or `<draft>/skills/<name>` (inside drafts only).
    const path = this.draftDir(raw);
    const pluginDir = join(this.draftsRoot, relPath(this.draftsRoot, path).split("/")[0]);
    let manifest: PluginManifest | undefined;
    try {
      manifest = readPluginManifest(pluginDir);
    } catch {
      manifest = undefined;
    }
    if (manifest) {
      const index = manifest.skills.findIndex((rel) => resolve(pluginDir, rel) === path);
      const pick = index >= 0 ? index : path === pluginDir && manifest.skills.length === 1 ? 0 : -1;
      if (pick >= 0) return { kind: "draft", name: manifest.skillNames[pick], pluginDir, skillDir: resolve(pluginDir, manifest.skills[pick]), manifest };
    }
    if (existsSync(join(path, "SKILL.md"))) return { kind: "draft", name: relPath(pluginDir, path), pluginDir, skillDir: path, ...(manifest ? { manifest } : {}) };
    return fail("skill_not_found", `找不到技能：${raw}`);
  }
}

/** Write the built-in creator skills as a read-only plugin under `<plugins>/builtin/` (refreshed when changed). */
export function materializeCreatorSkills(pluginsRoot: string): { dir: string; skillPaths: string[] } {
  const dir = join(pluginsRoot, "builtin", BUILTIN_CREATOR_PLUGIN_ID);
  const files: Record<string, string> = {
    ".openbuddy-plugin/plugin.json": `${JSON.stringify({ name: BUILTIN_CREATOR_PLUGIN_ID, version: "1.0.0", description: "内置创建技能：插件、技能、专家", author: "OpenBuddy", skills: "skills" }, null, 2)}\n`,
  };
  for (const skill of BUILTIN_CREATOR_SKILLS) files[`skills/${skill.name}/SKILL.md`] = skill.content;
  for (const [rel, content] of Object.entries(files)) {
    const path = join(dir, rel);
    if (existsSync(path) && readFileSync(path, "utf8") === content) continue;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return { dir, skillPaths: BUILTIN_CREATOR_SKILLS.map((skill) => join(dir, "skills", skill.name)) };
}
