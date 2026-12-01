import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";

/**
 * 统一插件清单 (20261130-buddy §7.1.3 / B1-1)：六种来源合成同一个 PluginManifest。
 *
 * 解析顺序（先命中者为准）：
 * 1. `.openbuddy-plugin/plugin.json`（OpenBuddy 原生，WorkBuddy 格式的超集）
 * 2. `.codebuddy-plugin/plugin.json`（WorkBuddy / CodeBuddy）
 * 3. `.claude-plugin/plugin.json`（Claude Code 插件）
 * 4. `package.json` 带 `pi` 字段（Pi 包）
 * 5. `pack.json`（OpenBuddy 能力包描述符）
 * 6. 根目录 `SKILL.md`（单技能目录）
 *
 * 这里只读文件、不执行任何代码；可执行部分（MCP / hooks / extensions）只计数，信任由注册表管理。
 */
export type PluginSourceKind = "openbuddy" | "codebuddy" | "claude" | "pi-package" | "capability-pack" | "skill";

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  source: PluginSourceKind;
  /** 创建时用的模板（`assistant` / `expert` / …，§7.2 / §7.6）；决定插件详情的呈现方式。 */
  template?: string;
  /** Skill directories relative to the plugin root ("." for a bare skill). */
  skills: string[];
  skillNames: string[];
  /** Directories of prompt templates (`*.md`) relative to the root. */
  commandDirs: string[];
  commandNames: string[];
  agentNames: string[];
  hookCount: number;
  /** Normalised hook groups per event (`SessionStart` / `PreToolUse` / …); commands run only once trusted (B1-3). */
  hooks: Record<string, PluginHookGroup[]>;
  mcpServers: Record<string, Record<string, unknown>>;
  /** Pi extension entry points (relative); never loaded until the plugin is trusted. */
  extensions: string[];
  /** Pi theme files / directories (relative, B1-1a); handed to Pi as `themePaths`. Default `themes/`. */
  themes?: string[];
}

export interface PluginHookGroup {
  /** Claude-style matcher: tool-name regex, empty or `*` for every tool. */
  matcher?: string;
  hooks: Array<{ type: "command"; command: string; timeout?: number }>;
}

const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function pluginIdOf(name: string): string {
  const slug = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  return ID.test(slug) ? slug : "plugin";
}

export const isPluginId = (value: unknown): value is string => typeof value === "string" && ID.test(value);

const readJson = (path: string): Record<string, unknown> | undefined => {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

/** True when `child` resolves inside `root` (or is `root` itself). */
export const within = (root: string, child: string): boolean => {
  const rel = relative(root, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const strings = (value: unknown, fallback: string[]): string[] => {
  if (typeof value === "string" && value.trim()) return [value];
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string" && !!item.trim());
  return fallback;
};

/** Relative paths that stay inside the root; anything escaping is dropped, never followed. */
const safeRel = (root: string, items: string[]) =>
  items.map((item) => item.replace(/^\.\//, "")).filter((item) => !item.includes("\0") && within(root, resolve(root, item)));

/** Front matter `key: value` from a markdown file (name / description only).
 *  Also handles YAML block scalars (`description: |` / `>-` + indented lines) so a real
 *  SKILL.md never yields a literal `"|"` / `">"` as its description. */
export function frontMatter(text: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out: Record<string, string> = {};
  if (!match) return out;
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    const key = kv[1];
    const value = kv[2].trim();
    if (value === "|" || value === "|-" || value === ">" || value === ">-") {
      const parts: string[] = [];
      for (const cont of lines.slice(i + 1)) {
        if (!cont.trim()) break;
        if (cont.trimStart().length === cont.length) break; // next top-level key
        parts.push(cont.trim());
      }
      out[key] = parts.join(value.startsWith(">") ? " " : "\n");
      i += parts.length;
    } else {
      out[key] = value.replace(/^["']|["']$/g, "").trim();
    }
  }
  return out;
}

/** Skill roots below `dir`: `dir` itself when it holds SKILL.md, else its direct children that do. */
function skillDirs(root: string, rel: string): Array<{ rel: string; name: string }> {
  const dir = resolve(root, rel);
  if (!isDir(dir)) return [];
  const nameOf = (path: string) => frontMatter(readText(join(path, "SKILL.md"))).name || basename(path);
  if (existsSync(join(dir, "SKILL.md"))) return [{ rel: rel || ".", name: nameOf(dir) }];
  const found: Array<{ rel: string; name: string }> = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (existsSync(join(path, "SKILL.md"))) found.push({ rel: relative(root, path), name: nameOf(path) });
  }
  return found;
}

const readText = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

const markdownNames = (dir: string): string[] => {
  if (!isDir(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name.slice(0, -3))
    .sort();
};

/** Hook groups from a Claude / CodeBuddy `hooks.json` (`{hooks: {Event: [{matcher, hooks: [...]}]}}`). */
function hookGroupsOf(value: unknown): Record<string, PluginHookGroup[]> {
  const events = value && typeof value === "object" ? ((value as Record<string, unknown>).hooks ?? value) : undefined;
  const out: Record<string, PluginHookGroup[]> = {};
  if (!events || typeof events !== "object" || Array.isArray(events)) return out;
  for (const [event, groups] of Object.entries(events as Record<string, unknown>)) {
    if (!/^[A-Za-z]{1,40}$/.test(event) || !Array.isArray(groups)) continue;
    const list: PluginHookGroup[] = [];
    for (const group of groups) {
      if (!group || typeof group !== "object") continue;
      const g = group as Record<string, unknown>;
      const inner = Array.isArray(g.hooks) ? g.hooks : [g];
      const hooks = inner.flatMap((hook) => {
        const h = hook && typeof hook === "object" ? (hook as Record<string, unknown>) : {};
        if (typeof h.command !== "string" || !h.command.trim() || (h.type !== undefined && h.type !== "command")) return [];
        const timeout = typeof h.timeout === "number" && h.timeout > 0 ? h.timeout : undefined;
        return [{ type: "command" as const, command: h.command, ...(timeout ? { timeout } : {}) }];
      });
      if (hooks.length) list.push({ ...(typeof g.matcher === "string" ? { matcher: g.matcher } : {}), hooks });
    }
    if (list.length) out[event] = list;
  }
  return out;
}

function mcpServersOf(root: string, value: unknown): Record<string, Record<string, unknown>> {
  let raw = value;
  if (typeof raw === "string") raw = within(root, resolve(root, raw)) ? readJson(resolve(root, raw)) : undefined;
  if (raw && typeof raw === "object" && "mcpServers" in (raw as Record<string, unknown>)) raw = (raw as Record<string, unknown>).mcpServers;
  const out: Record<string, Record<string, unknown>> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [name, config] of Object.entries(raw as Record<string, unknown>))
    if (/^[A-Za-z0-9._-]{1,64}$/.test(name) && config && typeof config === "object" && !Array.isArray(config))
      out[name] = config as Record<string, unknown>;
  return out;
}

const authorOf = (value: unknown): string | undefined => {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object" && typeof (value as Record<string, unknown>).name === "string") return String((value as Record<string, unknown>).name);
  return undefined;
};

const MANIFEST_DIRS: Array<[string, PluginSourceKind]> = [
  [".openbuddy-plugin", "openbuddy"],
  [".codebuddy-plugin", "codebuddy"],
  [".claude-plugin", "claude"],
];

/** Which source format `root` is, or undefined when nothing recognisable is there. */
export function detectPluginSource(root: string): PluginSourceKind | undefined {
  for (const [dir, kind] of MANIFEST_DIRS) if (existsSync(join(root, dir, "plugin.json"))) return kind;
  const pkg = readJson(join(root, "package.json"));
  if (pkg && pkg.pi && typeof pkg.pi === "object") return "pi-package";
  if (readJson(join(root, "pack.json"))?.schemaVersion === 1) return "capability-pack";
  if (existsSync(join(root, "SKILL.md"))) return "skill";
  return undefined;
}

/** Read one plugin directory into the unified manifest. Throws `plugin_manifest_missing` when unrecognised. */
export function readPluginManifest(root: string): PluginManifest {
  const source = detectPluginSource(root);
  if (!source) throw Error("plugin_manifest_missing: 未找到插件清单（plugin.json / package.json#pi / pack.json / SKILL.md）");
  let meta: Record<string, unknown> = {};
  let skills = ["skills"], commands = ["commands"], agents = ["agents"], extensions: string[] = [], themes = ["themes"];
  let hooks: unknown = "hooks/hooks.json", mcp: unknown = ".mcp.json";
  if (source === "openbuddy" || source === "codebuddy" || source === "claude") {
    const dir = MANIFEST_DIRS.find(([, kind]) => kind === source)![0];
    meta = readJson(join(root, dir, "plugin.json")) ?? {};
    skills = strings(meta.skills, skills);
    commands = strings(meta.commands, commands);
    agents = strings(meta.agents, agents);
    if (meta.hooks !== undefined) hooks = meta.hooks;
    if (meta.mcpServers !== undefined) mcp = meta.mcpServers;
    if (source === "openbuddy") extensions = strings(meta.extensions, []);
    themes = strings(meta.themes, themes);
  } else if (source === "pi-package") {
    meta = readJson(join(root, "package.json")) ?? {};
    const pi = meta.pi as Record<string, unknown>;
    skills = strings(pi.skills, skills);
    commands = strings(pi.prompts, ["prompts"]);
    extensions = strings(pi.extensions, []);
    themes = strings(pi.themes, themes);
    agents = [];
  } else if (source === "capability-pack") {
    meta = readJson(join(root, "pack.json")) ?? {};
    commands = [];
    agents = [];
    themes = [];
  } else {
    meta = frontMatter(readText(join(root, "SKILL.md")));
    skills = ["."];
    commands = [];
    agents = [];
    themes = [];
  }
  const name = (typeof meta.name === "string" && meta.name.trim()) || basename(root);
  const found = safeRel(root, skills).flatMap((rel) => skillDirs(root, rel === "." ? "" : rel));
  const commandDirs = safeRel(root, commands).filter((rel) => isDir(resolve(root, rel)));
  const hookValue = typeof hooks === "string" ? (within(root, resolve(root, hooks)) ? readJson(resolve(root, hooks)) : undefined) : hooks;
  const hookGroups = hookGroupsOf(hookValue);
  return {
    id: pluginIdOf(name),
    name,
    version: typeof meta.version === "string" && meta.version.trim() ? meta.version.trim() : "0.0.0",
    ...(typeof meta.description === "string" && meta.description.trim() ? { description: meta.description.trim() } : {}),
    ...(authorOf(meta.author) ? { author: authorOf(meta.author) } : {}),
    ...(typeof meta.template === "string" && meta.template.trim() ? { template: meta.template.trim() } : {}),
    source,
    skills: found.map((skill) => skill.rel),
    skillNames: found.map((skill) => skill.name),
    commandDirs,
    commandNames: commandDirs.flatMap((rel) => markdownNames(resolve(root, rel))),
    agentNames: safeRel(root, agents).flatMap((rel) => markdownNames(resolve(root, rel))),
    hookCount: Object.values(hookGroups).reduce((n, groups) => n + groups.reduce((m, g) => m + g.hooks.length, 0), 0),
    hooks: hookGroups,
    mcpServers: mcpServersOf(root, mcp),
    extensions: safeRel(root, extensions).filter((rel) => existsSync(resolve(root, rel))),
    themes: safeRel(root, themes).filter((rel) => existsSync(resolve(root, rel))),
  };
}

/** Executable parts make a plugin untrusted on install (§7.1.2). */
export const hasExecutableParts = (manifest: PluginManifest) =>
  manifest.hookCount > 0 || manifest.extensions.length > 0 || Object.keys(manifest.mcpServers).length > 0;
