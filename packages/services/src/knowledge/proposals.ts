import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  KNOWLEDGE_ENTITY_KINDS,
  KNOWLEDGE_LINK_KINDS,
  type KnowledgeEntityKind,
  type KnowledgeEntityRef,
  type KnowledgeLink,
  type KnowledgeSourceRef,
  type KnowledgeStance,
} from "@openbuddy/protocol/knowledge";
import {
  KNOWLEDGE_PROPOSAL_STATUSES,
  proposalSourceComplete,
  type KnowledgeProposal,
  type KnowledgeProposalDraft,
  type KnowledgeProposalStatus,
} from "@openbuddy/protocol/knowledge-vault";
import { writeAtomic } from "../persistence/snapshots.js";
import type { Settings } from "../settings/settings.js";

/**
 * 编译提案（20261206 KB-4）：AI 只产**待审**提案，批准前绝不写 `.md`。
 *
 * 链路：资料舱来源 → LLM 摘要生成 draft 提案 → 业主 approve / reject → 通过后
 * 才由宿主调用 `KnowledgeSpace.write` 落盘 → 分块 → 索引。
 *
 * 本服务只管理提案状态，不持有笔记容器：`approve()` 不会写笔记，落盘由宿主在通过
 * 审批后显式执行（写成功才标记 approved），失败则保持 pending。
 *
 * 硬约束：`draft.source` 必须带页码 / 表号 / URL——没有来源的「结论」在创建阶段
 * 就被拒绝，避免把无源观点混进知识空间。
 */

const MAX_PROPOSALS = 5000;
const MAX_BODY_BYTES = 512 * 1024;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

/** 提案里的笔记 id：库模式允许相对路径（`研报/茅台`），但不许越界与非法字符。 */
const isValidDraftId = (id: string): boolean =>
  !!id &&
  id.length <= 240 &&
  !id.includes("..") &&
  !id.startsWith("/") &&
  !id.includes("\0") &&
  !id.includes("\\") &&
  !/[<>:"|?*]/.test(id);

interface ProposalFile {
  version: 1;
  proposals: KnowledgeProposal[];
}

export interface ProposalCreateInput {
  draft: KnowledgeProposalDraft;
  sourceId?: string;
  sourceVersion?: number;
  producedBy?: "model" | "user";
  /** 提案类型（新建 / 改写 / 加链接）。 */
  proposalKind?: "create" | "edit" | "link";
  /** 编辑 / 链接提案基于的笔记内容哈希（批准时比对磁盘）。 */
  baseHash?: string;
  /** 测试 / 重放时指定 id。 */
  id?: string;
  now?: Date;
}

const asString = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const kindOf = (value: unknown): KnowledgeEntityKind =>
  KNOWLEDGE_ENTITY_KINDS.includes(value as KnowledgeEntityKind) ? (value as KnowledgeEntityKind) : "view";

const stanceOf = (value: unknown): KnowledgeStance | undefined =>
  value === "bullish" || value === "bearish" || value === "neutral" ? value : undefined;

/** 把外部传入的草稿规范化（非法字段丢弃；缺关键字段后续校验拒绝）。 */
export function normalizeProposalDraft(raw: unknown): KnowledgeProposalDraft {
  const input = isRecord(raw) ? raw : {};
  const entities: KnowledgeEntityRef[] = Array.isArray(input.entities)
    ? input.entities
        .filter(isRecord)
        .map((e): KnowledgeEntityRef => ({ kind: kindOf(e.kind), id: asString(e.id), label: asString(e.label) || undefined }))
        .filter((e) => !!e.id)
    : [];
  const links = Array.isArray(input.links)
    ? input.links
        .filter(isRecord)
        .map((l) => ({
          kind: KNOWLEDGE_LINK_KINDS.includes(l.kind as KnowledgeLink["kind"]) ? (l.kind as KnowledgeLink["kind"]) : "mentions",
          to: asString(l.to),
          target: l.target === "note" || KNOWLEDGE_ENTITY_KINDS.includes(l.target as KnowledgeEntityKind) ? (l.target as "note" | KnowledgeEntityKind) : undefined,
          note: asString(l.note) || undefined,
        }))
        .filter((l) => !!l.to)
    : [];
  const tags = Array.isArray(input.tags) ? input.tags.map(asString).filter(Boolean) : [];
  const frontMatterRaw = isRecord(input.frontMatter) ? input.frontMatter : undefined;
  const frontMatter = frontMatterRaw
    ? Object.fromEntries(Object.entries(frontMatterRaw).map(([k, v]) => [k, v]))
    : undefined;
  const sourceRaw = isRecord(input.source) ? input.source : {};
  const source: KnowledgeSourceRef = {
    title: asString(sourceRaw.title),
    page: typeof sourceRaw.page === "number" && Number.isFinite(sourceRaw.page) ? sourceRaw.page : undefined,
    table: asString(sourceRaw.table) || undefined,
    url: asString(sourceRaw.url) || undefined,
  };
  return {
    id: asString(input.id),
    title: asString(input.title),
    kind: kindOf(input.kind),
    body: typeof input.body === "string" ? input.body : "",
    ticker: asString(input.ticker) || undefined,
    stance: stanceOf(input.stance),
    asOf: asString(input.asOf) || undefined,
    tags,
    entities,
    links,
    source,
    frontMatter,
  };
}

export class KnowledgeProposalStore {
  readonly path: string;

  constructor(settings: Settings) {
    this.path = join(settings.dir, "knowledge", "proposals", "proposals.json");
  }

  private load(): ProposalFile {
    if (!existsSync(this.path)) return { version: 1, proposals: [] };
    try {
      const raw = JSON.parse(readFileSync(this.path, "utf8")) as ProposalFile;
      if (!raw || raw.version !== 1 || !Array.isArray(raw.proposals)) return { version: 1, proposals: [] };
      return { version: 1, proposals: raw.proposals };
    } catch {
      // 坏掉按空重来；提案丢了比把应用卡死好（笔记真相源不受影响）。
      return { version: 1, proposals: [] };
    }
  }

  private save(file: ProposalFile): void {
    const dir = join(this.path, "..");
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeAtomic(this.path, JSON.stringify(file, null, 2));
  }

  /** 列表（按创建时间倒序；可按状态过滤）。 */
  list(status?: KnowledgeProposalStatus): KnowledgeProposal[] {
    const all = this.load().proposals;
    const filtered = status ? all.filter((p) => p.status === status) : all;
    return [...filtered].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  }

  /** 单条提案。 */
  get(id: string): KnowledgeProposal | null {
    return this.load().proposals.find((p) => p.id === id) ?? null;
  }

  /**
   * 创建待审提案（不写笔记）。
   *
   * 校验：笔记 id 合法、标题与正文非空、来源完整、正文不超限。
   */
  create(input: ProposalCreateInput): KnowledgeProposal {
    const draft = normalizeProposalDraft(input.draft);
    // KB-6：库模式下笔记 id 是**相对路径**（含子目录），因此这里只挡路径穿越与非法字符；
    // 写进旧隐藏库时由 KnowledgeSpace 再做一次扁平 id 校验。
    if (!isValidDraftId(draft.id)) throw Error("knowledge_proposal_invalid_id: 笔记 id 非法");
    if (!draft.title) throw Error("knowledge_proposal_invalid: 标题不能为空");
    if (!draft.body.trim()) throw Error("knowledge_proposal_invalid: 正文不能为空");
    if (Buffer.byteLength(draft.body, "utf8") > MAX_BODY_BYTES) throw Error("knowledge_proposal_too_large: 正文超过 512 KB");
    if (!proposalSourceComplete(draft.source)) {
      throw Error("knowledge_proposal_missing_source: 结论必须绑定来源页码 / 表号 / URL");
    }
    const file = this.load();
    if (file.proposals.length >= MAX_PROPOSALS) throw Error("knowledge_proposal_limit: 提案数量已达上限");
    const now = input.now ?? new Date();
    const id = input.id && ID_RE.test(input.id)
      ? input.id
      : `prop-${createHash("sha256").update(`${draft.id}:${input.sourceId ?? ""}:${draft.body}:${now.toISOString()}`).digest("hex").slice(0, 16)}`;
    if (file.proposals.some((p) => p.id === id)) throw Error("knowledge_proposal_exists: 提案 id 已存在");
    const proposal: KnowledgeProposal = {
      id,
      sourceId: input.sourceId,
      sourceVersion: input.sourceVersion,
      draft,
      status: "pending",
      createdAt: now.toISOString(),
      producedBy: input.producedBy ?? "model",
      proposalKind: input.proposalKind,
      baseHash: input.baseHash,
    };
    file.proposals.push(proposal);
    this.save(file);
    return proposal;
  }

  /**
   * 标记批准（**只改状态**）。
   *
   * 调用方必须先成功写入笔记，再调用这里；写失败就不该标记，提案保持 pending。
   */
  approve(id: string, opts: { noteId: string; note?: string; now?: Date }): KnowledgeProposal {
    const file = this.load();
    const proposal = file.proposals.find((p) => p.id === id);
    if (!proposal) throw Error("knowledge_proposal_not_found: 提案不存在");
    if (proposal.status !== "pending") throw Error("knowledge_proposal_not_pending: 提案已处理");
    proposal.status = "approved";
    proposal.noteId = opts.noteId;
    proposal.decisionNote = opts.note;
    proposal.decidedAt = (opts.now ?? new Date()).toISOString();
    this.save(file);
    return proposal;
  }

  /** 拒绝提案（不写笔记）。 */
  reject(id: string, note?: string, now = new Date()): KnowledgeProposal {
    const file = this.load();
    const proposal = file.proposals.find((p) => p.id === id);
    if (!proposal) throw Error("knowledge_proposal_not_found: 提案不存在");
    if (proposal.status !== "pending") throw Error("knowledge_proposal_not_pending: 提案已处理");
    proposal.status = "rejected";
    proposal.decisionNote = note;
    proposal.decidedAt = now.toISOString();
    this.save(file);
    return proposal;
  }

  /** 按状态计数。 */
  counts(): Record<KnowledgeProposalStatus, number> {
    const counts: Record<KnowledgeProposalStatus, number> = { pending: 0, approved: 0, rejected: 0 };
    for (const proposal of this.load().proposals) {
      if (KNOWLEDGE_PROPOSAL_STATUSES.includes(proposal.status)) counts[proposal.status] += 1;
    }
    return counts;
  }
}
