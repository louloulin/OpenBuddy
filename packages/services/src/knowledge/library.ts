import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import type { LibrarySearchHit } from "./library-search.js";
import type {
  KnowledgeBacklink,
  KnowledgeConflict,
  KnowledgeDocument,
  KnowledgeHeading,
  KnowledgeLibraryStatus,
  KnowledgeTreeNode,
  KnowledgeWikiLink,
  KnowledgeWriteResult,
} from "@openbuddy/protocol/knowledge-library";
import { writeAtomic } from "../persistence/snapshots.js";
import type { Settings } from "../settings/settings.js";
import {
  composeMarkdown,
  extractHeadings,
  extractTags,
  extractWikiLinks,
  frontMatterAliases,
  frontMatterTags,
  parseMarkdown,
  resolveTitle,
} from "./markdown.js";
import {
  buildLibraryIndex,
  clearLibraryIndexes,
  libraryIndexPath,
  runLibrarySearch,
  toSearchNotes,
} from "./library-search.js";

/**
 * Obsidian 式知识库（20261206 KB-6）：**用户自己选的文件夹就是唯一真相源**。
 *
 * 与 KB-1 的差别是根本性的：
 * - 笔记住在用户能看见、能用 Finder / Obsidian 打开的目录里，应用不再藏起来；
 * - 笔记身份 = **相对库根的路径**（支持子目录、中文文件名），不是扁平 id；
 * - 正文里的 `[[wikilink]]` 才是链接，反链由解析结果推导；
 * - front matter 可选，未识别的键原样保留——不破坏用户的 Obsidian 习惯。
 *
 * 应用侧只在 `knowledge/library.json` 存「库根路径」这一条配置；
 * 检索索引仍是可重建缓存，放在应用数据目录，**绝不写进用户库**。
 */

/** 库根配置。 */
interface LibraryConfig {
  version: 1;
  /** 库根绝对路径。 */
  root?: string;
  /** 配置更新时间（ms）。 */
  updatedAt: number;
}

/** 忽略的目录（Obsidian 的 `.obsidian` 与各种隐藏目录不进索引）。 */
const IGNORED_DIRS = new Set([".obsidian", ".git", ".trash", "node_modules", ".DS_Store", ".svn", ".hg"]);

/** 单个库最多扫描的笔记数。 */
const MAX_NOTES = 20_000;
/** 单目录最多扫描的条目数。 */
const MAX_ENTRIES = 200_000;

/** 相对路径是否合法（不含绝对路径、`..`、NUL，且必须是 `.md`）。 */
export function isValidNotePath(relPath: string): boolean {
  if (!relPath || relPath.length > 400) return false;
  if (relPath.includes("\0") || relPath.includes("\\")) return false;
  if (isAbsolute(relPath)) return false;
  const parts = relPath.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) return false;
  if (parts.some((p) => p.startsWith("."))) return false;
  return extname(relPath).toLowerCase() === ".md";
}

/** 路径 → 笔记 id（去掉 `.md`）。 */
export const noteIdOf = (relPath: string): string => relPath.replace(/\.md$/i, "");

/** 笔记 id → 相对路径。 */
export const notePathOf = (noteId: string): string => (noteId.endsWith(".md") ? noteId : `${noteId}.md`);

export interface KnowledgeLibraryOptions {
  now?: () => Date;
}

export class KnowledgeLibrary {
  private readonly configPath: string;
  private readonly now: () => Date;

  constructor(
    private readonly settings: Settings,
    options: KnowledgeLibraryOptions = {},
  ) {
    this.configPath = join(settings.dir, "knowledge", "library.json");
    this.now = options.now ?? (() => new Date());
  }

  // ---- 配置 ----

  private readConfig(): LibraryConfig {
    if (!existsSync(this.configPath)) return { version: 1, updatedAt: 0 };
    try {
      const raw = JSON.parse(readFileSync(this.configPath, "utf8")) as LibraryConfig;
      if (!raw || raw.version !== 1) return { version: 1, updatedAt: 0 };
      return raw;
    } catch {
      return { version: 1, updatedAt: 0 };
    }
  }

  private writeConfig(config: LibraryConfig): void {
    const dir = dirname(this.configPath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeAtomic(this.configPath, JSON.stringify(config, null, 2));
  }

  /** 当前库根目录（未选择为 undefined）。 */
  root(): string | undefined {
    return this.readConfig().root;
  }

  /** 库根是否可用（存在且是目录）。 */
  rootExists(): boolean {
    const root = this.root();
    if (!root) return false;
    try {
      return statSync(root).isDirectory();
    } catch {
      return false;
    }
  }

  /** 选择 / 切换库根目录。 */
  setRoot(path: string): KnowledgeLibraryStatus {
    const target = resolve(path);
    if (!existsSync(target)) throw Error("knowledge_library_root_missing: 目录不存在");
    if (!statSync(target).isDirectory()) throw Error("knowledge_library_root_not_dir: 需要一个文件夹");
    // 存 realpath：与 KB-3 的挂载路径规范化保持一致（macOS 的 /tmp → /private/tmp）。
    let normalized = target;
    try {
      normalized = realpathSync(target);
    } catch {
      /* 保留原路径 */
    }
    this.writeConfig({ version: 1, root: normalized, updatedAt: this.now().getTime() });
    // 换库后索引缓存失效：索引按库根路径分文件，这里直接清掉旧的。
    clearLibraryIndexes(this.settings);
    return this.status();
  }

  /** 取消选择（不删除用户文件）。 */
  clearRoot(): KnowledgeLibraryStatus {
    this.writeConfig({ version: 1, updatedAt: this.now().getTime() });
    clearLibraryIndexes(this.settings);
    return this.status();
  }

  /** 库状态。 */
  status(): KnowledgeLibraryStatus {
    const root = this.root();
    if (!root) return { exists: false, notes: 0, dirs: 0, unresolvedLinks: 0 };
    const exists = this.rootExists();
    if (!exists) return { root, exists: false, name: basename(root), notes: 0, dirs: 0, unresolvedLinks: 0 };
    const files = this.scan();
    const docs = this.documents();
    const unresolved = docs.reduce(
      (sum, doc) => sum + doc.links.filter((link) => !this.resolveLink(link.target, doc.path)).length,
      0,
    );
    const dirs = new Set(files.map((f) => dirname(f.relPath)).filter((d) => d && d !== ".")).size;
    return {
      root,
      exists: true,
      name: basename(root),
      notes: files.length,
      dirs,
      updatedAt: this.now().getTime(),
      unresolvedLinks: unresolved,
    };
  }

  // ---- 扫描 ----

  /** 扫描库内所有 `.md`（相对路径 + 绝对路径 + mtime）。 */
  scan(): Array<{ relPath: string; absPath: string; mtimeMs: number; bytes: number }> {
    const root = this.root();
    if (!root || !this.rootExists()) return [];
    const out: Array<{ relPath: string; absPath: string; mtimeMs: number; bytes: number }> = [];
    const walk = (dir: string, prefix: string): void => {
      if (out.length >= MAX_NOTES) return;
      let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (out.length >= MAX_NOTES) return;
        const name = entry.name;
        if (name.startsWith(".")) continue;
        const abs = join(dir, name);
        const rel = prefix ? `${prefix}/${name}` : name;
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(name)) continue;
          walk(abs, rel);
          continue;
        }
        if (!entry.isFile()) continue;
        if (extname(name).toLowerCase() !== ".md") continue;
        try {
          const stat = statSync(abs);
          out.push({ relPath: rel, absPath: abs, mtimeMs: stat.mtimeMs, bytes: stat.size });
        } catch {
          /* 文件刚好被删掉 */
        }
      }
    };
    walk(root, "");
    out.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
    return out;
  }

  /** 目录树。 */
  tree(): KnowledgeTreeNode[] {
    const root = this.root();
    if (!root || !this.rootExists()) return [];
    const files = this.scan();
    const docs = new Map<string, KnowledgeDocument>();
    for (const file of files) {
      const doc = this.read(file.relPath);
      if (doc) docs.set(file.relPath, doc);
    }
    const rootNode: KnowledgeTreeNode = { type: "dir", name: basename(root), path: "", children: [] };
    const dirIndex = new Map<string, KnowledgeTreeNode>([["", rootNode]]);
    const ensureDir = (relDir: string): KnowledgeTreeNode => {
      const existing = dirIndex.get(relDir);
      if (existing) return existing;
      const parentPath = dirname(relDir);
      const parent = parentPath === "." ? rootNode : ensureDir(parentPath);
      const node: KnowledgeTreeNode = { type: "dir", name: basename(relDir), path: relDir, children: [] };
      parent.children!.push(node);
      dirIndex.set(relDir, node);
      return node;
    };
    for (const file of files) {
      const doc = docs.get(file.relPath);
      const node: KnowledgeTreeNode = {
        type: "note",
        name: basename(file.relPath),
        path: noteIdOf(file.relPath),
        title: doc?.title ?? basename(file.relPath, ".md"),
        tags: doc?.tags ?? [],
        bytes: file.bytes,
        updatedAt: doc?.updatedAt,
      };
      const dir = dirname(file.relPath);
      const parent = dir === "." ? rootNode : ensureDir(dir);
      parent.children!.push(node);
    }
    const sortTree = (node: KnowledgeTreeNode): void => {
      if (!node.children) return;
      node.children.sort((a, b) => {
        if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
        return a.name.localeCompare(b.name, "zh-Hans-CN");
      });
      for (const child of node.children) sortTree(child);
    };
    sortTree(rootNode);
    return rootNode.children ?? [];
  }

  // ---- 读写 ----

  private absolute(relPath: string): string {
    const root = this.root();
    if (!root) throw Error("knowledge_library_no_root: 尚未选择知识库目录");
    // 笔记 id 不带扩展名（`研报/茅台`），文件路径带（`研报/茅台.md`）——两种都接受。
    const normalized = relPath.toLowerCase().endsWith(".md") ? relPath : `${relPath}.md`;
    if (!isValidNotePath(normalized)) throw Error("knowledge_library_invalid_path: 笔记路径非法");
    const abs = resolve(root, normalized);
    const rel = relative(root, abs);
    if (rel.startsWith("..") || isAbsolute(rel)) throw Error("knowledge_library_path_escape: 路径越界");
    return abs;
  }

  /** 读一篇文档（不存在返回 null）。 */
  read(relPath: string): KnowledgeDocument | null {
    let abs: string;
    try {
      abs = this.absolute(relPath);
    } catch {
      return null;
    }
    if (!existsSync(abs)) return null;
    try {
      const content = readFileSync(abs, "utf8");
      const stat = statSync(abs);
      return this.toDocument(abs, content, stat.mtimeMs, stat.size);
    } catch {
      return null;
    }
  }

  private toDocument(absPath: string, content: string, mtimeMs: number, bytes: number): KnowledgeDocument {
    const parsed = parseMarkdown(content);
    const fileName = basename(absPath);
    const relPath = relative(this.root() ?? absPath, absPath);
    const links: KnowledgeWikiLink[] = extractWikiLinks(parsed.body).map((link) => ({
      target: link.target,
      alias: link.alias,
      heading: link.heading,
      embed: link.embed,
      line: link.line,
    }));
    const headings: KnowledgeHeading[] = extractHeadings(parsed.body);
    const tags = [...new Set([...frontMatterTags(parsed.meta), ...extractTags(parsed.body)])];
    return {
      path: noteIdOf(relPath),
      fileName,
      title: resolveTitle(parsed.meta, parsed.body, fileName),
      content,
      body: parsed.body,
      frontMatter: parsed.frontMatter,
      meta: parsed.meta,
      tags,
      links,
      headings,
      aliases: frontMatterAliases(parsed.meta),
      hash: createHash("sha256").update(content).digest("hex").slice(0, 16),
      bytes,
      updatedAt: new Date(Math.floor(mtimeMs)).toISOString(),
    };
  }

  /**
   * 写一篇文档。
   *
   * `expectedHash` 是客户端编辑时读到的哈希：磁盘当前内容与之不符说明**文件在外部被改过**，
   * 此时不写并返回冲突（让用户决定覆盖 / 合并），避免静默丢内容。
   */
  write(relPath: string, content: string, options: { expectedHash?: string } = {}): KnowledgeWriteResult {
    const abs = this.absolute(relPath);
    const exists = existsSync(abs);
    if (exists) {
      const current = readFileSync(abs, "utf8");
      const currentHash = createHash("sha256").update(current).digest("hex").slice(0, 16);
      if (options.expectedHash && options.expectedHash !== currentHash) {
        const conflict: KnowledgeConflict = {
          path: noteIdOf(relPath),
          expectedHash: options.expectedHash,
          actualHash: currentHash,
          currentContent: current,
        };
        return { path: noteIdOf(relPath), hash: currentHash, updatedAt: new Date().toISOString(), conflict };
      }
    } else {
      const dir = dirname(abs);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    }
    writeAtomic(abs, content);
    const stat = statSync(abs);
    return {
      path: noteIdOf(relPath),
      hash: createHash("sha256").update(content).digest("hex").slice(0, 16),
      updatedAt: new Date(Math.floor(stat.mtimeMs)).toISOString(),
    };
  }

  /** 新建一篇文档（同 id 已存在则拒绝）。 */
  create(relPath: string, content: string): KnowledgeWriteResult {
    const abs = this.absolute(relPath);
    if (existsSync(abs)) throw Error("knowledge_library_exists: 同名笔记已存在");
    return this.write(relPath, content);
  }

  /** 删除一篇文档。 */
  remove(relPath: string): boolean {
    const abs = this.absolute(relPath);
    if (!existsSync(abs)) return false;
    rmSync(abs);
    return true;
  }

  /** 重命名 / 移动一篇文档（目标已存在则拒绝）。 */
  move(fromPath: string, toPath: string): KnowledgeWriteResult {
    const from = this.absolute(fromPath);
    const to = this.absolute(toPath);
    if (!existsSync(from)) throw Error("knowledge_library_not_found: 笔记不存在");
    if (existsSync(to)) throw Error("knowledge_library_exists: 目标已存在");
    const dir = dirname(to);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    renameSync(from, to);
    const content = readFileSync(to, "utf8");
    return {
      path: noteIdOf(toPath),
      hash: createHash("sha256").update(content).digest("hex").slice(0, 16),
      updatedAt: new Date().toISOString(),
    };
  }

  /** 更新 front matter 的指定键（不动正文）。 */
  updateMeta(relPath: string, patch: Record<string, unknown>): KnowledgeWriteResult {
    const doc = this.read(relPath);
    if (!doc) throw Error("knowledge_library_not_found: 笔记不存在");
    const parsed = parseMarkdown(doc.content);
    const merged = { ...parsed.meta };
    for (const [key, value] of Object.entries(patch)) {
      if (value === null || value === undefined) delete merged[key];
      else merged[key] = value;
    }
    const content = composeMarkdown(merged, parsed.body, parsed);
    return this.write(relPath, content, {});
  }

  /**
   * 写一篇文档（front matter + 正文）。
   *
   * `frontMatter` 里未识别的键会**原样保留**（Obsidian 兼容）：
   * 已经有笔记时以磁盘上的 front matter 为底，只覆盖传进来的键。
   */
  writeDocument(
    relPath: string,
    input: { frontMatter?: Record<string, unknown>; body: string; expectedHash?: string },
  ): KnowledgeWriteResult {
    const existing = this.read(relPath);
    const base = existing ? parseMarkdown(existing.content) : undefined;
    const merged = { ...(base?.meta ?? {}), ...(input.frontMatter ?? {}) };
    const content = composeMarkdown(merged, input.body, base);
    return this.write(relPath, content, { expectedHash: input.expectedHash });
  }

  // ---- 全部文档 / 链接 ----

  /** 库里所有文档（解析失败的文件跳过）。 */
  documents(): KnowledgeDocument[] {
    const out: KnowledgeDocument[] = [];
    for (const file of this.scan()) {
      const doc = this.read(file.relPath);
      if (doc) out.push(doc);
    }
    return out;
  }

  /**
   * 解析 wikilink 目标 → 实际笔记路径。
   *
   * 顺序与 Obsidian 一致：**精确路径 → 带 `.md` 的路径 → 文件名 → 别名**；
   * 多个候选时返回 undefined（歧义，交给 UI 提示消歧）。
   */
  resolveLink(target: string, fromPath?: string): string | undefined {
    return this.resolver().resolve(target, fromPath);
  }

  /**
   * 链接解析器（一次扫描，多次解析）。
   *
   * 反链要逐条链接解析，若每次都重新扫盘 + 重新解析 front matter 会是 O(链接数 × 文件数)；
   * 这里把文件表与别名表建一次，解析本身是纯内存查表。
   */
  private resolver(): { resolve: (target: string, fromPath?: string) => string | undefined; files: string[] } {
    const files = this.scan().map((f) => f.relPath);
    const fileSet = new Set(files);
    const byName = new Map<string, string[]>();
    for (const file of files) {
      const name = basename(file, ".md");
      const list = byName.get(name) ?? [];
      list.push(file);
      byName.set(name, list);
    }
    const aliasMap = new Map<string, string[]>();
    for (const doc of this.documents()) {
      for (const alias of doc.aliases) {
        const list = aliasMap.get(alias) ?? [];
        list.push(doc.path);
        aliasMap.set(alias, list);
      }
    }
    const resolve = (target: string, fromPath?: string): string | undefined => {
      const clean = target.trim().replace(/^\.\//, "");
      if (!clean) return undefined;
      if (clean.includes("/")) {
        const candidate = clean.endsWith(".md") ? clean : `${clean}.md`;
        if (fileSet.has(candidate)) return noteIdOf(candidate);
        return undefined;
      }
      // 同目录优先（Obsidian 的「最短路径」行为）。
      const dir = fromPath ? dirname(fromPath) : "";
      if (dir && dir !== ".") {
        const sibling = `${dir}/${clean}.md`;
        if (fileSet.has(sibling)) return noteIdOf(sibling);
      }
      if (fileSet.has(`${clean}.md`)) return noteIdOf(`${clean}.md`);
      const named = byName.get(clean);
      if (named && named.length === 1) return noteIdOf(named[0]);
      const aliased = aliasMap.get(clean);
      if (aliased && aliased.length === 1) return aliased[0];
      return undefined;
    };
    return { resolve, files };
  }

  /** 指向某篇笔记的反向链接。 */
  backlinks(targetPath: string): KnowledgeBacklink[] {
    const target = noteIdOf(targetPath);
    const out: KnowledgeBacklink[] = [];
    const { resolve } = this.resolver();
    for (const doc of this.documents()) {
      if (doc.path === target) continue;
      for (const link of doc.links) {
        if (resolve(link.target, doc.path) !== target) continue;
        const line = doc.body.split("\n")[link.line - 1] ?? "";
        out.push({
          from: doc.path,
          title: doc.title,
          line: link.line,
          context: line.trim().slice(0, 160),
        });
      }
    }
    return out;
  }

  /** 某篇笔记的出链（解析后的目标路径）。 */
  outgoing(targetPath: string): Array<{ target: string; raw: string; line: number; resolved?: string }> {
    const doc = this.read(targetPath);
    if (!doc) return [];
    const { resolve } = this.resolver();
    return doc.links.map((link) => ({
      target: link.target,
      raw: `[[${link.target}${link.alias ? `|${link.alias}` : ""}]]`,
      line: link.line,
      resolved: resolve(link.target, doc.path),
    }));
  }

  /** 库内搜索（BM25；索引按内容哈希增量重建，按库根分文件）。 */
  async search(query: string, limit = 20): Promise<LibrarySearchHit[]> {
    const root = this.root();
    if (!root) return [];
    const notes = toSearchNotes(this.documents());
    if (!notes.length) return [];
    const index = await buildLibraryIndex(notes, this.settings, root, this.now);
    return runLibrarySearch(index, notes, query, limit, this.now().getTime());
  }

  /** 无来源结论比例（0..1）：front matter 里没有 `source` 的笔记占比（统计用户库，库才是真相源）。 */
  unsourcedRatio(): number {
    const docs = this.documents();
    if (!docs.length) return 0;
    const unsourced = docs.filter((doc) => {
      const source = doc.meta.source;
      if (!source || typeof source !== "object") return true;
      const title = (source as { title?: unknown }).title;
      return typeof title !== "string" || !title.trim();
    }).length;
    return unsourced / docs.length;
  }

  /** 索引缓存路径（测试与诊断用）。 */
  indexFile(): string | undefined {
    const root = this.root();
    return root ? libraryIndexPath(this.settings, root) : undefined;
  }

  // ---- 旧隐藏库导入 ----

  /**
   * 把旧的应用内隐藏笔记库导入到当前库（一次性迁移）。
   *
   * 导入到 `<folder>/` 下（默认 `OpenBuddy 导入`），**不删除旧库**——用户确认后再自行清理。
   */
  importLegacy(notes: Array<{ id: string; title: string; body: string; content: string }>, folder = "OpenBuddy 导入"): { imported: string[]; skipped: string[]; folder: string } {
    const imported: string[] = [];
    const skipped: string[] = [];
    for (const note of notes) {
      const relPath = `${folder}/${note.id}.md`;
      try {
        this.create(relPath, note.content);
        imported.push(noteIdOf(relPath));
      } catch {
        skipped.push(noteIdOf(relPath));
      }
    }
    return { imported, skipped, folder };
  }
}
