import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { KnowledgeNote } from "@openbuddy/protocol/knowledge";
import { writeAtomic } from "../persistence/snapshots.js";
import type { Settings } from "../settings/settings.js";
import { buildSearchIndex, runSearch, type KnowledgeSearchIndexFile } from "./search.js";

/**
 * 库内检索（20261206 KB-6）。
 *
 * 与 KB-2 的笔记检索共用同一条管线（BM25 → MMR → 片段），但**索引按库根分文件**：
 * 换库后旧索引直接失效，不会把两个库的内容混在一起。
 *
 * 索引是**可重建缓存**，写在应用数据目录——用户的库目录里只放 `.md`。
 */

/** 一条库内命中。 */
export interface LibrarySearchHit {
  path: string;
  title: string;
  snippet: string;
  score: number;
  headingPath?: string;
  tags?: string[];
}

/** 索引文件路径（按库根哈希分目录）。 */
export function libraryIndexPath(settings: Settings, root: string): string {
  const key = createHash("sha256").update(root).digest("hex").slice(0, 12);
  return join(settings.dir, "knowledge", `library-index-${key}.json`);
}

/** 清掉所有库索引缓存（换库时调用）。 */
export function clearLibraryIndexes(settings: Settings): void {
  const dir = join(settings.dir, "knowledge");
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (!name.startsWith("library-index-") || !name.endsWith(".json")) continue;
    try {
      rmSync(join(dir, name));
    } catch {
      /* 忽略 */
    }
  }
}

/** 库文档 → 检索管线用的笔记（投研字段从 front matter 取，缺省不影响检索）。 */
export function toSearchNotes(
  docs: Array<{ path: string; title: string; body: string; hash: string; bytes: number; updatedAt: string; tags: string[]; meta: Record<string, unknown> }>,
): KnowledgeNote[] {
  return docs.map((doc) => {
    const meta = doc.meta ?? {};
    const source = (meta.source && typeof meta.source === "object" ? meta.source : undefined) as
      | { title?: string; page?: number; table?: string }
      | undefined;
    return {
      id: doc.path,
      title: doc.title,
      kind: "view",
      entities: [],
      links: [],
      tags: doc.tags,
      path: `${doc.path}.md`,
      updatedAt: doc.updatedAt,
      bytes: doc.bytes,
      hash: doc.hash,
      body: doc.body,
      ticker: typeof meta.ticker === "string" ? meta.ticker : undefined,
      stance: meta.stance === "bullish" || meta.stance === "bearish" || meta.stance === "neutral" ? meta.stance : undefined,
      asOf: typeof meta.asOf === "string" ? meta.asOf : undefined,
      source: source?.title
        ? { title: source.title, page: source.page, table: source.table }
        : undefined,
    };
  });
}

/** 读取已有索引（坏掉返回 undefined）。 */
export function readLibraryIndex(path: string | undefined): KnowledgeSearchIndexFile | undefined {
  if (!path || !existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as KnowledgeSearchIndexFile;
  } catch {
    return undefined;
  }
}

/** 增量重建索引并落盘。 */
export async function buildLibraryIndex(
  notes: KnowledgeNote[],
  settings: Settings,
  root: string,
  now: () => Date,
): Promise<KnowledgeSearchIndexFile> {
  const path = libraryIndexPath(settings, root);
  const built = await buildSearchIndex(notes, { previous: readLibraryIndex(path), now });
  writeAtomic(path, JSON.stringify(built.index));
  return built.index;
}

/** 在索引上跑一次检索。 */
export function runLibrarySearch(
  index: KnowledgeSearchIndexFile,
  notes: KnowledgeNote[],
  query: string,
  limit: number,
  now: number,
): LibrarySearchHit[] {
  const metas = new Map(notes.map((n) => [n.id, n]));
  const { hits } = runSearch(index, query, {
    limit,
    now,
    noteMeta: (id) => metas.get(id),
  });
  return hits.map((hit) => ({
    path: hit.noteId,
    title: hit.noteTitle,
    snippet: hit.snippet,
    score: hit.score,
    headingPath: hit.headingPath,
    tags: metas.get(hit.noteId)?.tags,
  }));
}
