// 知识空间 (20261206 KB-1)：真实 `.md` 笔记 + 知识源（provider 注册表在宿主侧）。
import type {
  KnowledgeAccessDecision,
  KnowledgeEntityKind,
  KnowledgeLink,
  KnowledgeMountInfo,
  KnowledgeNote,
  KnowledgeNoteMeta,
  KnowledgePlane,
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
import type {
  KnowledgeProposal,
  KnowledgeProposalDraft,
  KnowledgeProposalPreview,
  KnowledgeProposalStatus,
  KnowledgeVaultImportResult,
  KnowledgeVaultSource,
  KnowledgeVaultSourceDetail,
  KnowledgeVaultStats,
} from "@openbuddy/protocol/knowledge-vault";
import type { LibrarySource } from "@openbuddy/protocol/library";
import { invoke } from "../ipc";

export type {
  KnowledgeAccessDecision,
  KnowledgeEntityKind,
  KnowledgeLink,
  KnowledgeMountInfo,
  KnowledgeNote,
  KnowledgeNoteMeta,
  KnowledgePlane,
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
export type {
  KnowledgeProposal,
  KnowledgeProposalDraft,
  KnowledgeProposalPreview,
  KnowledgeProposalStatus,
  KnowledgeVaultImportResult,
  KnowledgeVaultSource,
  KnowledgeVaultSourceDetail,
  KnowledgeVaultStats,
} from "@openbuddy/protocol/knowledge-vault";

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

// ---- 访问控制（KB-3）----

/** 挂载列表（谁被显式挂载、各平面的读写授权）。 */
export async function knowledgeMountsList(): Promise<KnowledgeMountInfo[]> {
  return invoke<KnowledgeMountInfo[]>("knowledge_mounts_list");
}

/** 调整授权（只动被点名的维度；写蕴含读）。 */
export async function knowledgeMountGrant(
  id: string,
  plane: KnowledgePlane,
  grants: { read?: boolean; write?: boolean },
): Promise<KnowledgeMountInfo> {
  return invoke<KnowledgeMountInfo>("knowledge_mount_grant", { id, plane, ...grants });
}

/** 撤销挂载（授权立即失效）。 */
export async function knowledgeMountRevoke(id: string): Promise<boolean> {
  return invoke<boolean>("knowledge_mount_revoke", { id });
}

/** 单个挂载项在两个平面上的读写判定（访问诊断视图）。 */
export interface KnowledgeMountAccessStatus {
  id: string;
  kind: KnowledgeMountInfo["kind"];
  label: string;
  path: string;
  owner: Record<"read" | "write", KnowledgeAccessDecision>;
  tool: Record<"read" | "write", KnowledgeAccessDecision>;
}

/** 访问诊断：当前会话在每个平面上能做什么。 */
export interface KnowledgeAccessStatus {
  sessionId: string | null;
  incognito: boolean;
  planes: KnowledgePlane[];
  actions: Array<"read" | "write">;
  mounts: KnowledgeMountAccessStatus[];
}

export async function knowledgeAccessStatus(sessionId?: string): Promise<KnowledgeAccessStatus> {
  return invoke<KnowledgeAccessStatus>("knowledge_access_status", sessionId ? { sessionId } : {});
}

/** 标记 / 取消标记无痕会话（无痕 = 对知识零访问）。 */
export async function knowledgeSessionPrivacy(sessionId: string, incognito: boolean): Promise<{ sessionId: string; incognito: boolean }> {
  return invoke("knowledge_session_privacy", { sessionId, incognito });
}

// ---- 资料舱（KB-4）：原始资料与笔记隔离 + 版本化快照 ----

/** 资料列表（最近更新在前）。 */
export async function knowledgeVaultList(): Promise<KnowledgeVaultSource[]> {
  return invoke<KnowledgeVaultSource[]>("knowledge_vault_list");
}

/** 资料详情（含版本历史）。 */
export async function knowledgeVaultGet(id: string): Promise<KnowledgeVaultSourceDetail> {
  return invoke<KnowledgeVaultSourceDetail>("knowledge_vault_get", { id });
}

/** 读取某个版本的原文（外部内容，`untrusted` 恒为 true）。 */
export async function knowledgeVaultRead(id: string, version?: number): Promise<{ id: string; version: number; content: string; untrusted: true }> {
  return invoke("knowledge_vault_read", version ? { id, version } : { id });
}

/** 版本 diff（缺省比较最新两版）。 */
export async function knowledgeVaultDiff(id: string, from?: number, to?: number): Promise<{ id: string; diff: string }> {
  return invoke("knowledge_vault_diff", { id, ...(from ? { from } : {}), ...(to ? { to } : {}) });
}

/** 资料舱统计 + 知识质量指标。 */
export async function knowledgeVaultStats(): Promise<KnowledgeVaultStats> {
  return invoke<KnowledgeVaultStats>("knowledge_vault_stats");
}

/** 导入本地文件（文本 / DOCX / PPTX / XLSX；Office 走文本提取）。 */
export async function knowledgeVaultImportFile(path: string, title?: string): Promise<KnowledgeVaultImportResult> {
  return invoke<KnowledgeVaultImportResult>("knowledge_vault_import", title ? { path, title } : { path });
}

/** 导入粘贴的文本。传 `sourceId` 表示给同一份资料追加版本。 */
export async function knowledgeVaultImportText(
  title: string,
  content: string,
  opts?: { sourceId?: string; note?: string },
): Promise<KnowledgeVaultImportResult> {
  return invoke<KnowledgeVaultImportResult>("knowledge_vault_import", { title, content, ...opts });
}

/** 按原始文件刷新资料（产生新版本；内容没变则复用）。 */
export async function knowledgeVaultRefresh(id: string): Promise<KnowledgeVaultImportResult> {
  return invoke<KnowledgeVaultImportResult>("knowledge_vault_refresh", { id });
}

/** 删除一份资料（含所有版本）。 */
export async function knowledgeVaultRemove(id: string): Promise<boolean> {
  return invoke<boolean>("knowledge_vault_remove", { id });
}

// ---- 编译提案（KB-4）：AI 只产待审提案，批准前不写 .md ----

/** 提案列表（可按状态过滤）。 */
export async function knowledgeProposalsList(status?: KnowledgeProposalStatus): Promise<KnowledgeProposal[]> {
  return invoke<KnowledgeProposal[]>("knowledge_proposals_list", status ? { status } : {});
}

/** 单条提案。 */
export async function knowledgeProposalGet(id: string): Promise<KnowledgeProposal> {
  return invoke<KnowledgeProposal>("knowledge_proposal_get", { id });
}

/** 预览：将写入的完整笔记内容、是否覆盖已有笔记、来源片段。 */
export async function knowledgeProposalPreview(id: string): Promise<KnowledgeProposalPreview> {
  return invoke<KnowledgeProposalPreview>("knowledge_proposal_preview", { id });
}

/** 创建待审提案（**不写笔记**；来源页码 / 表号 / URL 必填）。 */
export async function knowledgeProposalCreate(input: {
  draft: KnowledgeProposalDraft;
  sourceId?: string;
  sourceVersion?: number;
  producedBy?: "model" | "user";
}): Promise<KnowledgeProposal> {
  return invoke<KnowledgeProposal>("knowledge_proposal_create", input);
}

/** 批准并落盘为笔记；`overwrite` 用于显式覆盖已存在的同名笔记。 */
export async function knowledgeProposalApprove(id: string, opts?: { overwrite?: boolean; note?: string }): Promise<KnowledgeProposal> {
  return invoke<KnowledgeProposal>("knowledge_proposal_approve", { id, ...opts });
}

/** 拒绝提案（不写笔记）。 */
export async function knowledgeProposalReject(id: string, note?: string): Promise<KnowledgeProposal> {
  return invoke<KnowledgeProposal>("knowledge_proposal_reject", note ? { id, note } : { id });
}
