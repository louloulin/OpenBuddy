import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  knowledgeStats,
  parseNoteFile,
  serializeNoteFile,
  type KnowledgeIndex,
  type KnowledgeLink,
  type KnowledgeNote,
  type KnowledgeNoteMeta,
  type KnowledgeSearchOptions,
  type KnowledgeSearchResult,
  type KnowledgeStats,
} from "@openbuddy/protocol/knowledge";
import { writeAtomic } from "../persistence/snapshots.js";
import type { Settings } from "../settings/settings.js";
import { normalizeVector, type KnowledgeEmbeddingProvider } from "./embedding.js";
import { buildSearchIndex, runSearch, type KnowledgeIndexBuildStats, type KnowledgeSearchIndexFile } from "./search.js";

/**
 * 知识空间 (20261206 KB-1)：与三层记忆、项目平级的知识容器。
 *
 * 真相源是真实的 `.md`（`notes/<id>.md`）：front matter 存五实体元数据，正文是 Markdown。
 * `index.json` 只是**可重建的缓存**——丢了、坏了、或磁盘被外部改过，都能从 `.md` 全量重建。
 *
 * 写笔记走「先写临时文件再 rename」的原子替换，并保留原有 `updatedAt` 之外的时间戳语义。
 */

const MAX_NOTES = 5000;
const MAX_BODY_BYTES = 512 * 1024;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

export interface KnowledgeSpaceOptions {
  /** 注入的「现在」，便于测试。 */
  now?: () => Date;
  /** 可选的 embedding provider（KB-2 向量通道）；不配则纯 BM25。 */
  embedding?: KnowledgeEmbeddingProvider;
}

export class KnowledgeSpace {
  readonly root: string;
  readonly notesDir: string;
  readonly indexPath: string;
  /** 检索索引（可重建缓存）。 */
  readonly searchIndexPath: string;
  private readonly now: () => Date;
  private readonly embedding?: KnowledgeEmbeddingProvider;

  constructor(settings: Settings, options: KnowledgeSpaceOptions = {}) {
    this.root = join(settings.dir, "knowledge");
    this.notesDir = join(this.root, "notes");
    this.indexPath = join(this.root, "index.json");
    this.searchIndexPath = join(this.root, "search-index.json");
    this.now = options.now ?? (() => new Date());
    this.embedding = options.embedding;
  }

  /** 建目录（幂等）。 */
  private ensureDirs(): void {
    if (!existsSync(this.notesDir)) mkdirSync(this.notesDir, { recursive: true });
  }

  /** 笔记 id 是否合法（同时挡住路径穿越）。 */
  static isValidId(id: string): boolean {
    return ID_RE.test(id) && !id.includes("..");
  }

  private notePath(id: string): string {
    if (!KnowledgeSpace.isValidId(id)) throw Error("knowledge_invalid_id: 笔记 id 非法");
    return join(this.notesDir, `${id}.md`);
  }

  /** 磁盘上的笔记文件（按 id 排序）。 */
  private noteFiles(): Array<{ id: string; path: string; mtimeMs: number }> {
    if (!existsSync(this.notesDir)) return [];
    const out: Array<{ id: string; path: string; mtimeMs: number }> = [];
    for (const name of readdirSync(this.notesDir)) {
      if (!name.endsWith(".md")) continue;
      const id = name.slice(0, -3);
      if (!KnowledgeSpace.isValidId(id)) continue;
      const path = join(this.notesDir, name);
      try {
        const stat = statSync(path);
        if (!stat.isFile()) continue;
        out.push({ id, path, mtimeMs: stat.mtimeMs });
      } catch {
        /* 文件刚好被删掉：跳过 */
      }
      if (out.length >= MAX_NOTES) break;
    }
    return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /** 读一个笔记文件（front matter + 正文）。不存在返回 null。 */
  read(id: string): KnowledgeNote | null {
    let path: string;
    try {
      path = this.notePath(id);
    } catch {
      return null;
    }
    if (!existsSync(path)) return null;
    try {
      const content = readFileSync(path, "utf8");
      const stat = statSync(path);
      return {
        ...parseNoteFile(content, {
          id,
          path: `notes/${id}.md`,
          // 毫秒取整：文件系统 mtime 可能带小数，而 ISO 字符串只有毫秒精度。
          updatedAt: new Date(Math.floor(stat.mtimeMs)).toISOString(),
          bytes: Buffer.byteLength(content, "utf8"),
        }),
        hash: createHash("sha256").update(content).digest("hex").slice(0, 16),
      };
    } catch {
      return null;
    }
  }

  /** 写一个笔记（原子替换）。写完重建索引。 */
  write(note: {
    id: string;
    title: string;
    kind: KnowledgeNote["kind"];
    body: string;
    entities?: KnowledgeNote["entities"];
    links?: KnowledgeNote["links"];
    ticker?: string;
    stance?: KnowledgeNote["stance"];
    asOf?: string;
    source?: KnowledgeNote["source"];
    tags?: string[];
  }): KnowledgeNoteMeta {
    const id = note.id.trim();
    if (!KnowledgeSpace.isValidId(id)) throw Error("knowledge_invalid_id: 笔记 id 非法");
    const body = String(note.body ?? "");
    if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) throw Error("knowledge_note_too_large: 笔记正文过大");
    this.ensureDirs();
    const content = serializeNoteFile({
      id,
      title: note.title?.trim() || id,
      kind: note.kind,
      entities: note.entities ?? [],
      links: note.links ?? [],
      ticker: note.ticker,
      stance: note.stance,
      asOf: note.asOf,
      source: note.source,
      tags: note.tags ?? [],
      body,
    });
    writeAtomic(this.notePath(id), content);
    this.rebuildIndex();
    const meta = this.read(id);
    if (!meta) throw Error("knowledge_write_failed: 笔记写入后读不回来");
    return meta;
  }

  /** 删除一个笔记。返回是否真的删掉了。 */
  remove(id: string): boolean {
    let path: string;
    try {
      path = this.notePath(id);
    } catch {
      return false;
    }
    if (!existsSync(path)) return false;
    rmSync(path);
    this.rebuildIndex();
    return true;
  }

  /** 索引快照（读缓存；坏掉返回 null）。 */
  private readIndex(): KnowledgeIndex | null {
    if (!existsSync(this.indexPath)) return null;
    try {
      const raw = JSON.parse(readFileSync(this.indexPath, "utf8")) as KnowledgeIndex;
      if (!raw || raw.version !== 1 || !Array.isArray(raw.notes)) return null;
      return raw;
    } catch {
      return null;
    }
  }

  /**
   * 缓存是否还与磁盘一致。
   *
   * 判据是**内容哈希**而不是 mtime：同一毫秒内的外部改动（编辑器保存、脚本重写）用 mtime
   * 看不出来，会让索引悄悄过期。哈希要对每个文件读一遍字节——比重新解析 front matter 便宜，
   * KB-2 换成增量索引后这一步就没有了。
   */
  private isFresh(index: KnowledgeIndex): boolean {
    const files = this.noteFiles();
    if (files.length !== index.notes.length) return false;
    const byId = new Map(index.notes.map((note) => [note.id, note]));
    for (const file of files) {
      const note = byId.get(file.id);
      if (!note?.hash) return false;
      let content: string;
      try {
        content = readFileSync(file.path, "utf8");
      } catch {
        return false;
      }
      const hash = createHash("sha256").update(content).digest("hex").slice(0, 16);
      if (hash !== note.hash) return false;
    }
    return true;
  }

  /** 全量重建索引（从 `.md` 重建）。真相源永远是 `.md`。 */
  rebuildIndex(): KnowledgeIndex {
    this.ensureDirs();
    const notes: KnowledgeNoteMeta[] = [];
    const entities: Record<string, string[]> = {};
    const links: Record<string, KnowledgeLink[]> = {};
    const backlinks: Record<string, string[]> = {};
    for (const file of this.noteFiles()) {
      const note = this.read(file.id);
      if (!note) continue;
      notes.push(note);
      for (const entity of note.entities) {
        const key = `${entity.kind}:${entity.id}`;
        (entities[key] ??= []).push(note.id);
      }
      links[note.id] = note.links;
      for (const link of note.links) {
        (backlinks[link.to] ??= []).push(note.id);
      }
    }
    const index: KnowledgeIndex = {
      version: 1,
      builtAt: this.now().toISOString(),
      notes,
      entities,
      links,
      backlinks,
      stats: knowledgeStats(notes),
    };
    writeAtomic(this.indexPath, JSON.stringify(index, null, 2));
    return index;
  }

  /** 笔记列表（索引过期或缺失时自动重建）。 */
  list(): KnowledgeNoteMeta[] {
    this.ensureDirs();
    const index = this.readIndex();
    if (index && this.isFresh(index)) return index.notes;
    return this.rebuildIndex().notes;
  }

  /** 统计（笔记数 / 实体分布 / 链接数 / 无来源结论比例）。 */
  stats(): KnowledgeStats {
    return knowledgeStats(this.list());
  }

  /** 某条笔记的出链。 */
  linksOf(id: string): KnowledgeNoteMeta["links"] {
    const note = this.list().find((n) => n.id === id);
    return note ? note.links : [];
  }

  /** 指向某条笔记 / 实体的笔记 id（反向链接）。 */
  backlinksOf(id: string): string[] {
    const index = this.readIndex();
    const map = index && this.isFresh(index) ? index.backlinks : this.rebuildIndex().backlinks;
    return map[id] ?? [];
  }

  /**
   * 检索（KB-2）：BM25 倒排 + 可选向量融合 + RRF + MMR + 时间衰减 + 过滤。
   *
   * 索引是**可重建缓存**（`search-index.json`）：笔记内容哈希变了就增量重建，
   * 没变的笔记直接复用上一版的块（不重新解析 Markdown、不重新嵌入）。
   */
  async search(query: string, options: KnowledgeSearchOptions = {}): Promise<KnowledgeSearchResult> {
    const started = Date.now();
    const q = query.trim();
    if (!q) return { hits: [], mode: "fts", candidates: 0, tookMs: 0 };
    let index = this.readSearchIndex() ?? undefined;
    if (!index || !this.isSearchIndexFresh(index)) {
      index = (await this.rebuildSearchIndex()).index;
    }
    const metas = new Map(this.list().map((m) => [m.id, m]));
    let queryVector: number[] | undefined;
    if (this.embedding && index.vectors) {
      const embedded = await this.embedding.embed([q]);
      const vec = embedded[0];
      if (Array.isArray(vec) && vec.length > 0) queryVector = normalizeVector(vec);
    }
    const { hits, candidates, mode } = runSearch(index, q, {
      ...options,
      now: this.now().getTime(),
      noteMeta: (noteId) => metas.get(noteId),
      queryVector,
    });
    return { hits, candidates, mode, tookMs: Date.now() - started };
  }

  /** 读检索索引缓存（坏掉返回 null）。 */
  private readSearchIndex(): KnowledgeSearchIndexFile | null {
    if (!existsSync(this.searchIndexPath)) return null;
    try {
      const raw = JSON.parse(readFileSync(this.searchIndexPath, "utf8")) as KnowledgeSearchIndexFile;
      if (!raw || raw.version !== 1 || !Array.isArray(raw.chunks)) return null;
      return raw;
    } catch {
      return null;
    }
  }

  /** 检索索引是否仍与磁盘上的笔记一致（按内容哈希）。 */
  private isSearchIndexFresh(index: KnowledgeSearchIndexFile): boolean {
    const metas = this.list();
    const hashes = index.noteHashes ?? {};
    if (Object.keys(hashes).length !== metas.length) return false;
    for (const meta of metas) {
      if (!meta.hash) return false;
      if (hashes[meta.id] !== meta.hash) return false;
    }
    return true;
  }

  /** 重建（增量）检索索引。 */
  async rebuildSearchIndex(): Promise<{ index: KnowledgeSearchIndexFile; stats: KnowledgeIndexBuildStats }> {
    const notes: KnowledgeNote[] = [];
    for (const meta of this.list()) {
      const note = this.read(meta.id);
      if (note) notes.push(note);
    }
    const previous = this.readSearchIndex() ?? undefined;
    const built = await buildSearchIndex(notes, {
      previous,
      now: this.now,
      embedding: this.embedding,
    });
    writeAtomic(this.searchIndexPath, JSON.stringify(built.index));
    return built;
  }
}
