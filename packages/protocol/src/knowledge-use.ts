/**
 * 面向模型的知识工具契约（20261206 KB-5）。
 *
 * 模型只看到两组高层动作，不接触文件系统、不接触数据库：
 *
 * - 只读工具 `ob_knowledge`：`search / read / distill`。
 * - 提案工具 `ob_knowledge_propose`：`create / edit / link`——**只产待审提案**，
 *   批准由用户在界面完成，模型永远不能直接改笔记。
 *
 * 安全语义：
 * - 入参在这里逐字段校验，未知字段 / 未知动作 / 越界值在派发前拒绝。
 * - `edit / link` 必须基于磁盘当前内容：文本唯一命中才生成提案；返回的提案带 `baseHash`，
 *   批准时若笔记已被外部改动会被拒（stale）。
 * - 资料舱内容一律套不可信信封，外部内容不当作指令（`<untrusted_external_data>`）。
 */
import {
  KNOWLEDGE_ENTITY_KINDS,
  KNOWLEDGE_LINK_KINDS,
  KNOWLEDGE_SECTION_KINDS,
  type KnowledgeLinkKind,
  type KnowledgeSectionKind,
  type KnowledgeSourceRef,
  type KnowledgeStance,
} from "./knowledge";
import type { KnowledgeProposalDraft } from "./knowledge-vault";

export type KnowledgeToolAction = "search" | "read" | "distill" | "create" | "edit" | "link";

/** 只读工具支持的动作。 */
export const KNOWLEDGE_READ_ACTIONS = ["search", "read", "distill"] as const satisfies readonly KnowledgeToolAction[];
/** 提案工具支持的动作（只产待审提案）。 */
export const KNOWLEDGE_PROPOSE_ACTIONS = ["create", "edit", "link"] as const satisfies readonly KnowledgeToolAction[];

export interface KnowledgeSearchRequest {
  action: "search";
  query: string;
  limit?: number;
  tickers?: string[];
  stances?: KnowledgeStance[];
  sections?: KnowledgeSectionKind[];
}

export interface KnowledgeReadRequest {
  action: "read";
  /** 笔记 id（来自检索结果的 noteId）。 */
  noteId: string;
}

export interface KnowledgeDistillRequest {
  action: "distill";
  /** 指定资料舱来源；缺省时按 query 在全部资料里找。 */
  sourceIds?: string[];
  query?: string;
  limit?: number;
}

export interface KnowledgeCreateRequest {
  action: "create";
  /** 完整笔记草稿（来源页码 / 表号 / URL 必填）。 */
  note: KnowledgeProposalDraft;
}

export interface KnowledgeEditRequest {
  action: "edit";
  noteId: string;
  /** 要在正文中替换的原文；必须唯一命中。 */
  find: string;
  replace: string;
  /** 读取笔记时拿到的 hash；不一致说明笔记被改过。 */
  expectedHash?: string;
  /** 笔记没有来源时补一个来源。 */
  source?: KnowledgeSourceRef;
}

export interface KnowledgeLinkRequest {
  action: "link";
  noteId: string;
  kind: KnowledgeLinkKind;
  to: string;
  target?: "note" | (typeof KNOWLEDGE_ENTITY_KINDS)[number];
  /** 显示用的目标名称。 */
  noteLabel?: string;
  expectedHash?: string;
  source?: KnowledgeSourceRef;
}

export type KnowledgeToolInput =
  | KnowledgeSearchRequest
  | KnowledgeReadRequest
  | KnowledgeDistillRequest
  | KnowledgeCreateRequest
  | KnowledgeEditRequest
  | KnowledgeLinkRequest;

/** 工具结果的 details：只放可机读的少量标识。 */
export interface KnowledgeToolDetails {
  action: KnowledgeToolAction;
  noteId?: string;
  proposalId?: string;
  resultCount?: number;
  /** 提案基于的笔记内容哈希（edit / link）。 */
  baseHash?: string;
}

export interface KnowledgeToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
  details: KnowledgeToolDetails;
}

/** 引擎注入的知识工具端口（宿主实现）。 */
export interface KnowledgeUsePort {
  /** 知识空间是否可用（无宿主时工具不注册）。 */
  isAvailable(): boolean;
  execute(
    input: KnowledgeToolInput,
    ctx: { sessionId: string; toolCallId?: string; signal?: AbortSignal },
  ): Promise<KnowledgeToolResult>;
}

/** 各动作允许的字段（未知字段拒绝）。 */
const ALLOWED_KEYS: Record<KnowledgeToolAction, readonly string[]> = {
  search: ["action", "query", "limit", "tickers", "stances", "sections"],
  read: ["action", "noteId"],
  distill: ["action", "sourceIds", "query", "limit"],
  create: ["action", "note"],
  edit: ["action", "noteId", "find", "replace", "expectedHash", "source"],
  link: ["action", "noteId", "kind", "to", "target", "noteLabel", "expectedHash", "source"],
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const str = (value: unknown, field: string): string => {
  if (typeof value !== "string" || !value.trim()) throw Error(`${field} 必填`);
  return value.trim();
};

const optionalStr = (value: unknown, field: string): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw Error(`${field} 必须是字符串`);
  return value.trim() || undefined;
};

const stringList = (value: unknown, field: string): string[] | undefined => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw Error(`${field} 必须是字符串数组`);
  return value.map((v) => (typeof v === "string" ? v.trim() : "")).filter(Boolean);
};

const limitOf = (value: unknown): number | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw Error("limit 必须是数字");
  return Math.max(1, Math.min(Math.floor(value), 20));
};

const stancesOf = (value: unknown): KnowledgeStance[] | undefined =>
  stringList(value, "stances")?.filter((s): s is KnowledgeStance => s === "bullish" || s === "bearish" || s === "neutral");

const sectionsOf = (value: unknown): KnowledgeSectionKind[] | undefined =>
  stringList(value, "sections")?.filter((s): s is KnowledgeSectionKind => KNOWLEDGE_SECTION_KINDS.includes(s as KnowledgeSectionKind));

const sourceOf = (value: unknown): KnowledgeSourceRef | undefined => {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw Error("source 必须是对象");
  const title = str(value.title, "source.title");
  const page = typeof value.page === "number" && Number.isFinite(value.page) ? value.page : undefined;
  const table = optionalStr(value.table, "source.table");
  const url = optionalStr(value.url, "source.url");
  if (page === undefined && !table && !url) throw Error("source 需要 page / table / url 之一");
  return { title, page, table, url };
};

/**
 * 校验并规范化工具入参。
 *
 * `allowed` 限定这组工具能执行的动作（只读工具不能 create/edit/link）。
 */
export function parseKnowledgeUseInput(raw: unknown, allowed: readonly KnowledgeToolAction[]): KnowledgeToolInput {
  if (!isRecord(raw)) throw Error("参数必须是对象");
  const action = raw.action;
  if (typeof action !== "string" || !(KNOWLEDGE_READ_ACTIONS as readonly string[]).concat(KNOWLEDGE_PROPOSE_ACTIONS).includes(action)) {
    throw Error(`未知动作：${String(action)}`);
  }
  if (!allowed.includes(action as KnowledgeToolAction)) throw Error(`该工具不支持动作：${action}`);
  const allowedKeys = ALLOWED_KEYS[action as KnowledgeToolAction];
  const unknown = Object.keys(raw).filter((key) => !allowedKeys.includes(key));
  if (unknown.length) throw Error(`未知字段：${unknown.join(", ")}`);

  switch (action as KnowledgeToolAction) {
    case "search":
      return {
        action: "search",
        query: str(raw.query, "query"),
        limit: limitOf(raw.limit),
        tickers: stringList(raw.tickers, "tickers"),
        stances: stancesOf(raw.stances),
        sections: sectionsOf(raw.sections),
      };
    case "read":
      return { action: "read", noteId: str(raw.noteId, "noteId") };
    case "distill":
      return {
        action: "distill",
        sourceIds: stringList(raw.sourceIds, "sourceIds"),
        query: optionalStr(raw.query, "query"),
        limit: limitOf(raw.limit),
      };
    case "create": {
      if (!isRecord(raw.note)) throw Error("note 必须是笔记草稿对象");
      return { action: "create", note: raw.note as unknown as KnowledgeProposalDraft };
    }
    case "edit": {
      if (typeof raw.replace !== "string") throw Error("replace 必须是字符串");
      return {
        action: "edit",
        noteId: str(raw.noteId, "noteId"),
        find: str(raw.find, "find"),
        replace: raw.replace,
        expectedHash: optionalStr(raw.expectedHash, "expectedHash"),
        source: sourceOf(raw.source),
      };
    }
    case "link": {
      if (typeof raw.kind !== "string" || !KNOWLEDGE_LINK_KINDS.includes(raw.kind as KnowledgeLinkKind)) {
        throw Error(`未知链接语义：${String(raw.kind)}`);
      }
      const target = raw.target;
      if (target !== undefined && target !== "note" && !KNOWLEDGE_ENTITY_KINDS.includes(target as (typeof KNOWLEDGE_ENTITY_KINDS)[number])) {
        throw Error(`未知 target：${String(target)}`);
      }
      return {
        action: "link",
        noteId: str(raw.noteId, "noteId"),
        kind: raw.kind as KnowledgeLinkKind,
        to: str(raw.to, "to"),
        target: target as "note" | (typeof KNOWLEDGE_ENTITY_KINDS)[number] | undefined,
        noteLabel: optionalStr(raw.noteLabel, "noteLabel"),
        expectedHash: optionalStr(raw.expectedHash, "expectedHash"),
        source: sourceOf(raw.source),
      };
    }
  }
}

/** 工具参数 schema（Pi 用；真正的逐字段校验在 parseKnowledgeUseInput）。 */
export function knowledgeUseInputSchema(actions: readonly KnowledgeToolAction[]): Record<string, unknown> {
  return {
    type: "object",
    properties: {
      action: { type: "string", enum: [...actions], description: "要执行的动作" },
      query: { type: "string", description: "search / distill 的查询词" },
      limit: { type: "number", description: "最多返回条数（1..20）" },
      tickers: { type: "array", items: { type: "string" }, description: "只看这些标的代码" },
      stances: { type: "array", items: { type: "string", enum: ["bullish", "bearish", "neutral"] } },
      sections: { type: "array", items: { type: "string", enum: [...KNOWLEDGE_SECTION_KINDS] } },
      noteId: { type: "string", description: "笔记 id（search / read 结果里的 noteId）" },
      sourceIds: { type: "array", items: { type: "string" }, description: "distill 指定的资料舱来源 id" },
      note: { type: "object", description: "create：完整笔记草稿（含 source 页码 / 表号 / URL）" },
      find: { type: "string", description: "edit：要替换的原文，必须唯一命中" },
      replace: { type: "string", description: "edit：替换后的文本" },
      expectedHash: { type: "string", description: "读取笔记时得到的 hash；不一致会被拒绝" },
      kind: { type: "string", enum: [...KNOWLEDGE_LINK_KINDS], description: "link：链接语义" },
      to: { type: "string", description: "link：目标笔记 / 实体 id" },
      target: { type: "string", description: "link：目标类型（缺省 note）" },
      noteLabel: { type: "string", description: "link：目标显示名称" },
      source: { type: "object", description: "edit / link：笔记缺少来源时补充来源" },
    },
    required: ["action"],
    additionalProperties: false,
  };
}
