/**
 * 资料舱与编译提案数据模型（20261206 KB-4）。
 *
 * 从 `knowledge.ts` 拆出：原始资料与笔记隔离、版本化快照、待审提案与预览。
 * 这里是外部资料进入模型的唯一缓冲区——`untrusted` 恒为 true，KB-5 注入时必须套信封。
 */
import type {
  KnowledgeEntityKind,
  KnowledgeEntityRef,
  KnowledgeLink,
  KnowledgeSourceRef,
  KnowledgeStance,
} from "./knowledge";

/** 资料的来源类型（文本粘贴 / 本地文件）。 */
export type KnowledgeVaultOriginKind = "text" | "file";

/** 资料的来源（文本粘贴 / 本地文件）。 */
export interface KnowledgeVaultOrigin {
  kind: KnowledgeVaultOriginKind;
  /** 来源说明：文件路径；文本导入为空。 */
  ref?: string;
}

/** 资料舱里的一份资料（最新版本视图）。 */
export interface KnowledgeVaultSource {
  id: string;
  title: string;
  origin: KnowledgeVaultOrigin;
  createdAt: string;
  updatedAt: string;
  /** 最新版本号（从 1 开始）。 */
  latestVersion: number;
  versionCount: number;
  /** 最新版本内容哈希（sha256 短）。 */
  hash: string;
  /** 最新版本字节数。 */
  bytes: number;
  /** 外部内容恒不可信（KB-5 注入时套信封）。 */
  untrusted: true;
}

/** 资料的一个版本。 */
export interface KnowledgeVaultVersion {
  version: number;
  createdAt: string;
  hash: string;
  bytes: number;
  /** 版本备注（文件导入记路径，刷新记触发方式）。 */
  note?: string;
}

/** 资料详情（带版本历史）。 */
export interface KnowledgeVaultSourceDetail extends KnowledgeVaultSource {
  versions: KnowledgeVaultVersion[];
}

/** 导入结果：内容相同则复用最新版本（`created: false`）。 */
export interface KnowledgeVaultImportResult {
  source: KnowledgeVaultSource;
  created: boolean;
  version: number;
}

/** 资料舱统计 + 知识质量指标。 */
export interface KnowledgeVaultStats {
  sources: number;
  versions: number;
  pendingProposals: number;
  approvedProposals: number;
  rejectedProposals: number;
  /** 无来源结论比例（0..1），来自笔记索引。 */
  unsourcedRatio: number;
}

/** 编译提案状态：AI 只产 pending，批准后才落盘成笔记。 */
export type KnowledgeProposalStatus = "pending" | "approved" | "rejected";

export const KNOWLEDGE_PROPOSAL_STATUSES: readonly KnowledgeProposalStatus[] = [
  "pending",
  "approved",
  "rejected",
];

/**
 * 一条待审编译提案的笔记草稿。
 *
 * `source` 是强制的：结论必须能回到原始资料的页码 / 表号 / URL，
 * 没有来源的提案在创建阶段就被拒绝（§3.8「无来源结论比例」的质量底线）。
 */
export interface KnowledgeProposalDraft {
  /** 批准后要写入的笔记 id。 */
  id: string;
  title: string;
  kind: KnowledgeEntityKind;
  body: string;
  ticker?: string;
  stance?: KnowledgeStance;
  asOf?: string;
  tags: string[];
  entities: KnowledgeEntityRef[];
  links: KnowledgeLink[];
  source: KnowledgeSourceRef;
  /**
   * 目标笔记的 front matter（KB-6 库模式）。
   *
   * 库模式下笔记的元数据是**自由键值**（Obsidian 语义）：批准时整体写回，
   * 未识别的键原样保留——模型不该把用户自己的字段吃掉。
   */
  frontMatter?: Record<string, unknown>;
}

/** 一条编译提案。 */
export interface KnowledgeProposal {
  id: string;
  /** 关联资料舱来源（可空：从文本直接起草）。 */
  sourceId?: string;
  sourceVersion?: number;
  draft: KnowledgeProposalDraft;
  status: KnowledgeProposalStatus;
  createdAt: string;
  decidedAt?: string;
  /** 批准备注 / 拒绝原因。 */
  decisionNote?: string;
  producedBy: "model" | "user";
  /** 提案类型：新建 / 改写 / 加链接（审计与界面展示用）。 */
  proposalKind?: "create" | "edit" | "link";
  /** 批准后写入的笔记 id。 */
  noteId?: string;
  /**
   * 提案基于的笔记内容哈希（编辑 / 链接提案）。
   *
   * 批准时重新读磁盘；hash 不一致说明笔记在提案后已被改动，批准被拒（stale），
   * 防止用旧视图覆盖新内容。
   */
  baseHash?: string;
}

/** 提案预览：批准前能看到「将写入什么」以及是否会覆盖已有笔记。 */
export interface KnowledgeProposalPreview {
  proposal: KnowledgeProposal;
  noteId: string;
  /** 目标笔记已存在（批准默认拒绝，需显式 overwrite）。 */
  exists: boolean;
  /** 将要写入的完整笔记文件内容（front matter + 正文）。 */
  content: string;
  /** 已存在笔记的正文（覆盖前对比用）。 */
  existingBody?: string;
  /** 关联资料的版本片段（外部内容，不可信）。 */
  sourceExcerpt?: string;
  /** 提案基于的笔记已被改动（批准会被拒，需要重新生成提案）。 */
  stale?: boolean;
}

/** 来源是否完整（标题 + 页码 / 表号 / URL 至少一个）。 */
export function proposalSourceComplete(source: KnowledgeSourceRef | undefined): boolean {
  if (!source || !String(source.title ?? "").trim()) return false;
  if (typeof source.page === "number" && Number.isFinite(source.page) && source.page > 0) return true;
  if (source.table && source.table.trim()) return true;
  if (source.url && source.url.trim()) return true;
  return false;
}
