// 知识空间 (20261206 KB-1)：真实 `.md` 笔记 + 知识源（provider 注册表在宿主侧）。
import type {
  KnowledgeEntityKind,
  KnowledgeLink,
  KnowledgeNote,
  KnowledgeNoteMeta,
  KnowledgeSearchHit,
  KnowledgeSearchOptions,
  KnowledgeSearchResult,
  KnowledgeSectionKind,
  KnowledgeSourceEntry,
  KnowledgeSourceInfo,
  KnowledgeSourceRef,
  KnowledgeStats,
  KnowledgeStance,
} from "@openbuddy/protocol/knowledge";
import type { LibrarySource } from "@openbuddy/protocol/library";
import { invoke } from "../ipc";

export type {
  KnowledgeEntityKind,
  KnowledgeLink,
  KnowledgeNote,
  KnowledgeNoteMeta,
  KnowledgeSearchHit,
  KnowledgeSearchOptions,
  KnowledgeSearchResult,
  KnowledgeSectionKind,
  KnowledgeSourceEntry,
  KnowledgeSourceInfo,
  KnowledgeSourceRef,
  KnowledgeStats,
  KnowledgeStance,
};

/** 笔记列表（元数据）。 */
export async function knowledgeNotesList(): Promise<KnowledgeNoteMeta[]> {
  return invoke<KnowledgeNoteMeta[]>("knowledge_notes_list");
}

/** 读一条笔记（front matter + 正文）。不存在返回 null。 */
export async function knowledgeNoteRead(id: string): Promise<KnowledgeNote | null> {
  return invoke<KnowledgeNote | null>("knowledge_note_read", { id });
}

/** 写一条笔记（原子替换；写后索引自动重建）。 */
export async function knowledgeNoteWrite(note: {
  id: string;
  title: string;
  kind?: KnowledgeEntityKind;
  body: string;
  entities?: KnowledgeNoteMeta["entities"];
  links?: KnowledgeLink[];
  ticker?: string;
  stance?: KnowledgeStance;
  asOf?: string;
  source?: KnowledgeSourceRef;
  tags?: string[];
}): Promise<KnowledgeNoteMeta> {
  return invoke<KnowledgeNoteMeta>("knowledge_note_write", { ...note, kind: note.kind ?? "view" });
}

/** 删除一条笔记。 */
export async function knowledgeNoteRemove(id: string): Promise<boolean> {
  return invoke<boolean>("knowledge_note_remove", { id });
}

/** 指向某条笔记 / 实体的笔记 id（反向链接）。 */
export async function knowledgeNoteBacklinks(id: string): Promise<string[]> {
  return invoke<string[]>("knowledge_note_backlinks", { id });
}

/** 知识空间统计：笔记数 / 实体分布 / 链接数 / 无来源结论比例。 */
export async function knowledgeStats(): Promise<KnowledgeStats> {
  return invoke<KnowledgeStats>("knowledge_stats");
}

/** 全量重建索引（真相源是 .md，索引只是缓存）。 */
export async function knowledgeIndexRebuild(): Promise<{
  builtAt: string;
  notes: number;
  stats: KnowledgeStats;
  search?: { chunks: number; reusedChunks: number; rechunkedNotes: number; droppedNotes: number };
}> {
  return invoke("knowledge_index_rebuild");
}

/**
 * 检索知识空间（KB-2：BM25 倒排 + 可选向量融合 + RRF + MMR + 时间衰减 + 过滤）。
 *
 * 返回的是**块级命中**：每条命中带标题面包屑、语义章节、起止行号与来源页码，
 * 便于在 UI 里直接跳回原文对应段落。
 */
export async function knowledgeSearch(
  query: string,
  options: KnowledgeSearchOptions = {},
): Promise<KnowledgeSearchResult> {
  return invoke<KnowledgeSearchResult>("knowledge_search", { query, ...options });
}

/** 已注册的知识源 + 索引状态。 */
export async function knowledgeSourcesList(): Promise<KnowledgeSourceInfo[]> {
  return invoke<KnowledgeSourceInfo[]>("knowledge_sources_list");
}

/** 添加本地文件夹知识源（同时登记进 library.json，重启后仍在）。 */
export async function knowledgeSourcesAdd(path: string): Promise<LibrarySource> {
  return invoke<LibrarySource>("knowledge_sources_add", { path });
}

/** 移除一个知识源。 */
export async function knowledgeSourcesRemove(id: string): Promise<boolean> {
  return invoke<boolean>("knowledge_sources_remove", { id });
}

/** 重建所有知识源的索引。 */
export async function knowledgeSourcesRebuild(): Promise<Array<{ id: string; count?: number }>> {
  return invoke<Array<{ id: string; count?: number }>>("knowledge_sources_rebuild");
}

/** 跨知识源搜索。 */
export async function knowledgeSourcesSearch(query: string): Promise<KnowledgeSourceEntry[]> {
  return invoke<KnowledgeSourceEntry[]>("knowledge_sources_search", { query });
}
