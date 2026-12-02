import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { MAX_DRAFT_FILE_BYTES, MAX_DRAFT_TOTAL_BYTES, PluginCreator, type DraftValidation } from "./creator.js";
import { isPluginId, readPluginManifest } from "./manifest.js";
import type { PluginTemplate } from "./templates.js";

/**
 * 插件工作室 (20261130-buddy §7.2 入口 C，B2-6) 的文件后端：只读写 `<plugins>/drafts/<id>/`。
 *
 * - 草稿名必须是插件 id（小写短横线），不接受路径；草稿目录本身不能是符号链接。
 * - 文件相对路径：拒绝绝对路径、`..` 段、反斜杠、NUL；路径上任何已存在的一段是符号链接都拒绝，
 *   写入目标本身是符号链接也拒绝（不跟随）。
 * - 文件树不进入符号链接，只把它列成 `symlink`，界面上不可打开。
 * - 校验直接复用 Plugin Creator 的 `validate`，与对话里的 `ob_plugin_validate` 同一份规则。
 */
export interface StudioFileEntry {
  path: string;
  kind: "file" | "dir" | "symlink";
  size?: number;
}

export interface StudioDraftSummary {
  id: string;
  name: string;
  version?: string;
  description?: string;
  path: string;
  updatedAt: string;
  fileCount: number;
}

export interface StudioDraft extends StudioDraftSummary {
  files: StudioFileEntry[];
}

const MAX_TREE_ENTRIES = 1000;
const TEXT_EXT = /\.(?:md|markdown|txt|json|jsonc|ya?ml|toml|js|mjs|cjs|ts|tsx|jsx|css|html?|sh|py|csv|svg|env\.example|gitignore)$/i;

const fail = (code: string, message: string): never => {
  throw Error(`${code}: ${message}`);
};

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Validate a relative file path inside a draft; returns normalised `a/b/c` segments. */
export function draftRelPath(rel: unknown): string {
  if (typeof rel !== "string" || !rel.trim()) return fail("plugin_path_invalid", "缺少文件路径");
  const raw = rel.trim();
  if (raw.includes("\0") || raw.includes("\\") || raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) return fail("plugin_path_outside_drafts", `文件路径不合法：${raw}`);
  const parts = raw.split("/").filter((part) => part && part !== ".");
  if (!parts.length) return fail("plugin_path_invalid", "缺少文件路径");
  if (parts.some((part) => part === "..")) return fail("plugin_path_outside_drafts", `文件路径不能包含 ..：${raw}`);
  if (parts.length > 16 || raw.length > 512) return fail("plugin_path_invalid", `文件路径过长：${raw}`);
  return parts.join("/");
}

export class PluginStudio {
  readonly creator: PluginCreator;

  constructor(creator: PluginCreator) {
    this.creator = creator;
  }

  get draftsRoot(): string {
    return this.creator.draftsRoot;
  }

  /** `<drafts>/<id>`; the id must be a plugin id and the directory may not be a symlink. */
  draftDir(id: unknown, { mustExist = true } = {}): string {
    const name = this.idOf(id);
    const dir = join(this.draftsRoot, name);
    if (isSymlink(dir)) return fail("plugin_path_outside_drafts", `草稿目录不能是符号链接：${id}`);
    if (mustExist && (!existsSync(dir) || !statSync(dir).isDirectory())) return fail("plugin_not_found", `找不到草稿：${name}`);
    // Same guard as Plugin Creator: after resolving links the draft must stay under drafts.
    return this.creator.draftDir(dir);
  }

  /**
   * A draft id, or the absolute draft path the draft card carries (`ob_plugin_validate` result):
   * the path must be a direct child of drafts, compared lexically before any link is followed.
   */
  idOf(id: unknown): string {
    const raw = typeof id === "string" ? id.trim() : "";
    const name = raw.startsWith("/") || /^[A-Za-z]:[\\/]/.test(raw) ? (resolve(dirname(raw)) === resolve(this.draftsRoot) ? raw.split(/[\\/]/).pop() ?? "" : "") : raw;
    if (!isPluginId(name)) return fail("plugin_path_outside_drafts", `草稿名不合法：${raw}`);
    return name;
  }

  /** Resolve `<draft>/<rel>` refusing `..` and any symlinked segment (existing ones only). */
  filePath(id: unknown, rel: unknown): { dir: string; rel: string; target: string } {
    const dir = this.draftDir(id);
    const clean = draftRelPath(rel);
    let current = dir;
    for (const part of clean.split("/")) {
      current = join(current, part);
      if (isSymlink(current)) return fail("plugin_path_outside_drafts", `不能经过符号链接：${clean}`);
    }
    const target = resolve(dir, clean);
    const realDir = realpathSync(dir);
    const realParent = (() => {
      let parent = dirname(target);
      while (!existsSync(parent)) parent = dirname(parent);
      return realpathSync(parent);
    })();
    if (realParent !== realDir && !realParent.startsWith(realDir + sep)) return fail("plugin_path_outside_drafts", `文件路径越出草稿目录：${clean}`);
    return { dir, rel: clean, target };
  }

  list(): StudioDraftSummary[] {
    if (!existsSync(this.draftsRoot)) return [];
    const out: StudioDraftSummary[] = [];
    for (const entry of readdirSync(this.draftsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || !isPluginId(entry.name)) continue;
      try {
        out.push(this.summary(entry.name));
      } catch {
        /* unreadable draft: skip */
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /**
   * 开发者面板：从模板脚手架一个新的草稿（`plugin_draft_create`）。
   * 复用 `PluginCreator.scaffold`，只写 `<plugins>/drafts/<id>/`，沿用其 id 校验与路径/大小防护。
   */
  create(input: { template: PluginTemplate; name: string; description?: string; overwrite?: boolean }): StudioDraftSummary {
    const { path } = this.creator.scaffold({
      template: input.template,
      name: input.name,
      ...(input.description ? { description: input.description } : {}),
      overwrite: input.overwrite === true,
    });
    return this.summary(basename(path));
  }

  private summary(id: string, files?: StudioFileEntry[]): StudioDraftSummary {
    const dir = this.draftDir(id);
    const tree = files ?? this.tree(dir);
    let manifest: ReturnType<typeof readPluginManifest> | undefined;
    try {
      manifest = readPluginManifest(dir);
    } catch {
      manifest = undefined;
    }
    let latest = statSync(dir).mtimeMs;
    for (const file of tree) {
      if (file.kind !== "file") continue;
      try {
        latest = Math.max(latest, statSync(join(dir, file.path)).mtimeMs);
      } catch {
        /* raced with a delete */
      }
    }
    return {
      id,
      name: manifest?.name ?? id,
      ...(manifest?.version ? { version: manifest.version } : {}),
      ...(manifest?.description ? { description: manifest.description } : {}),
      path: dir,
      updatedAt: new Date(latest).toISOString(),
      fileCount: tree.filter((file) => file.kind === "file").length,
    };
  }

  /** Walk the draft without following symlinks. */
  private tree(dir: string): StudioFileEntry[] {
    const out: StudioFileEntry[] = [];
    const walk = (abs: string, rel: string) => {
      const entries = readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (out.length >= MAX_TREE_ENTRIES) return;
        if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".DS_Store") continue;
        const path = rel ? `${rel}/${entry.name}` : entry.name;
        const full = join(abs, entry.name);
        if (entry.isSymbolicLink()) out.push({ path, kind: "symlink" });
        else if (entry.isDirectory()) {
          out.push({ path, kind: "dir" });
          walk(full, path);
        } else if (entry.isFile()) out.push({ path, kind: "file", size: statSync(full).size });
      }
    };
    walk(dir, "");
    return out;
  }

  get(id: unknown): StudioDraft {
    const dir = this.draftDir(id);
    const files = this.tree(dir);
    return { ...this.summary(this.idOf(id), files), files };
  }

  read(id: unknown, rel: unknown): { path: string; content: string; size: number; binary: boolean } {
    const { rel: clean, target } = this.filePath(id, rel);
    if (!existsSync(target) || !lstatSync(target).isFile()) return fail("plugin_not_found", `找不到文件：${clean}`);
    const size = statSync(target).size;
    if (size > MAX_DRAFT_FILE_BYTES) return fail("plugin_file_too_large", `${clean} 超过 ${MAX_DRAFT_FILE_BYTES / 1024} KB`);
    const bytes = readFileSync(target);
    const binary = !TEXT_EXT.test(clean) && bytes.includes(0);
    return { path: clean, content: binary ? "" : bytes.toString("utf8"), size, binary };
  }

  write(id: unknown, rel: unknown, content: unknown): { path: string; size: number; draft: StudioDraftSummary } {
    if (typeof content !== "string") return fail("plugin_path_invalid", "文件内容必须是文本");
    const { dir, rel: clean, target } = this.filePath(id, rel);
    const size = Buffer.byteLength(content);
    if (size > MAX_DRAFT_FILE_BYTES) return fail("plugin_file_too_large", `${clean} 超过 ${MAX_DRAFT_FILE_BYTES / 1024} KB`);
    if (existsSync(target) && !lstatSync(target).isFile()) return fail("plugin_path_invalid", `不是文件：${clean}`);
    const before = existsSync(target) ? statSync(target).size : 0;
    const total = this.tree(dir).reduce((sum, file) => sum + (file.size ?? 0), 0) - before + size;
    if (total > MAX_DRAFT_TOTAL_BYTES) return fail("plugin_file_too_large", `草稿总大小超过 ${MAX_DRAFT_TOTAL_BYTES / 1024 / 1024} MB`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
    return { path: clean, size, draft: this.summary(this.idOf(id)) };
  }

  validate(id: unknown): DraftValidation {
    return this.creator.validate(this.draftDir(id));
  }
}
