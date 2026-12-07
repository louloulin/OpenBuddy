/**
 * 知识空间数据模型（20261206 KB-1）。
 *
 * 投研场景的知识不是「wiki 笔记 + 双链」，而是五实体：`标的 / 研报 / 事件 / 观点 / 指标`；
 * 笔记之间是带语义的链接（支持 / 反驳 / 提及 / 取代），每条结论强制绑定来源页码。
 *
 * 笔记是真实的 `.md`：front matter 存元数据，正文是 Markdown。本文件只放纯类型与纯函数
 * （front matter 的解析 / 序列化），容器在 `packages/services/src/knowledge/`。
 */

/** 五类知识实体。 */
export type KnowledgeEntityKind = "instrument" | "report" | "event" | "view" | "metric";

export const KNOWLEDGE_ENTITY_KINDS: readonly KnowledgeEntityKind[] = [
  "instrument",
  "report",
  "event",
  "view",
  "metric",
];

/** 链接语义：支持 / 反驳 / 提及 / 取代。 */
export type KnowledgeLinkKind = "supports" | "refutes" | "mentions" | "supersedes";

export const KNOWLEDGE_LINK_KINDS: readonly KnowledgeLinkKind[] = [
  "supports",
  "refutes",
  "mentions",
  "supersedes",
];

/** 多空方向（检索过滤用；§3.8）。 */
export type KnowledgeStance = "bullish" | "bearish" | "neutral";

/** 笔记里引用的一个实体。标的用代码（如 `600519.SH`），其余用稳定 id。 */
export interface KnowledgeEntityRef {
  kind: KnowledgeEntityKind;
  id: string;
  label?: string;
}

/** 一条语义链接：从本笔记指向另一条笔记或一个实体。 */
export interface KnowledgeLink {
  kind: KnowledgeLinkKind;
  /** 目标 id（笔记 id 或实体 id）。 */
  to: string;
  /** 目标类型；缺省是笔记。 */
  target?: "note" | KnowledgeEntityKind;
  note?: string;
}

/** 结论的来源绑定：强制带来源（页码 / 表号），没有来源的结论计入质量指标。 */
export interface KnowledgeSourceRef {
  title: string;
  /** 页码（研报）或段落序号。 */
  page?: number;
  /** 表号（如「表 3」）。 */
  table?: string;
  url?: string;
}

/** 一条笔记的元数据（front matter）。 */
export interface KnowledgeNoteMeta {
  /** 稳定 id：文件名（不含扩展名）。 */
  id: string;
  title: string;
  /** 这条笔记是哪一类实体。 */
  kind: KnowledgeEntityKind;
  /** 涉及的实体。 */
  entities: KnowledgeEntityRef[];
  /** 出链。 */
  links: KnowledgeLink[];
  /** 标的代码（`instrument` / `view` 常用）。 */
  ticker?: string;
  /** 多空方向。 */
  stance?: KnowledgeStance;
  /** 数据截至（ISO 字符串）。 */
  asOf?: string;
  /** 来源绑定。 */
  source?: KnowledgeSourceRef;
  tags: string[];
  /** 相对知识空间根的路径（如 `notes/view-600519.md`）。 */
  path: string;
  /** 文件最后修改时间（ISO）。 */
  updatedAt: string;
  /** 正文字节数。 */
  bytes: number;
  /** 内容哈希（sha256，短）：外部改动检测与增量重建的凭据。 */
  hash?: string;
}

/** 一条知识源条目（文件 / 文档 / 页面）。 */
export interface KnowledgeSourceEntry {
  id: string;
  title: string;
  /** 摘要 / 预览文本。 */
  snippet?: string;
  /** 来源标识（provider id；provider 也可自带）。 */
  source?: string;
  /** 可选 URL / 路径（打开用）。 */
  url?: string;
}

/** 知识源的索引状态：已索引文件数 + 最近重建时间。 */
export interface KnowledgeSourceStats {
  /** 已索引文件数（未知为 undefined）。 */
  fileCount?: number;
  /** 最近重建 / 首次扫描的时间戳（ms）。 */
  lastRebuiltAt?: number;
}

/** 一个知识源（provider）的对外信息。 */
export interface KnowledgeSourceInfo {
  id: string;
  label: string;
  stats: KnowledgeSourceStats;
}

/** 一条笔记 = 元数据 + 正文。 */
export interface KnowledgeNote extends KnowledgeNoteMeta {
  /** 正文 Markdown（不含 front matter）。 */
  body: string;
}

/** 索引统计（§3.8 的质量指标）。 */
export interface KnowledgeStats {
  /** 笔记总数。 */
  notes: number;
  /** 各类实体计数。 */
  byKind: Record<KnowledgeEntityKind, number>;
  /** 语义链接总数。 */
  links: number;
  /** 无来源结论比例（0..1）：没有 `source` 的笔记占比。 */
  unsourcedRatio: number;
}

/** 索引快照：可随时从磁盘全量重建（§4.5「真相源是 .md，索引只是缓存」）。 */
export interface KnowledgeIndex {
  version: 1;
  builtAt: string;
  notes: KnowledgeNoteMeta[];
  /** 实体 id → 引用它的笔记 id。 */
  entities: Record<string, string[]>;
  /** 笔记 id → 出链。 */
  links: Record<string, KnowledgeLink[]>;
  /** 目标 id → 指向它的笔记 id（反向链接）。 */
  backlinks: Record<string, string[]>;
  stats: KnowledgeStats;
}

/**
 * 研报语义章节（§3.8：投研场景不能照抄通用标题切分）。
 *
 * 通用 wiki 切的是「背景 / 详情」；投研要的是业绩、指引、风险、管理层、渠道、竞争——
 * 检索时能按语义章节过滤，命中也能说清「这是风险段还是业绩段」。
 */
export type KnowledgeSectionKind =
  | "overview"
  | "performance"
  | "guidance"
  | "risk"
  | "management"
  | "channel"
  | "competition"
  | "general";

export const KNOWLEDGE_SECTION_KINDS: readonly KnowledgeSectionKind[] = [
  "overview",
  "performance",
  "guidance",
  "risk",
  "management",
  "channel",
  "competition",
  "general",
];

/**
 * 一个检索块（chunk）。
 *
 * 块是「检索的最小单位」：一条笔记按语义章节切成若干块，块带标题面包屑、起止行号与
 * 来源页码——命中后能直接说清「命中了哪一段、哪一页」，也能跳回原文。
 */
export interface KnowledgeChunk {
  /** 稳定 id：`${noteId}#${序号}`。 */
  id: string;
  noteId: string;
  /** 标题面包屑（如 `2025 年报 > 渠道库存`）。 */
  headingPath: string;
  /** 该块所属的语义章节。 */
  section: KnowledgeSectionKind;
  /** 章节标题（面包屑最后一段；无标题时为空）。 */
  heading: string;
  /** 正文起始行（1 基，笔记正文内相对行号；配合 `note.path` 可跳回原文）。 */
  startLine: number;
  /** 正文结束行（含）。 */
  endLine: number;
  /** 块文本（含标题，便于标题词参与检索）。 */
  text: string;
  /** 内容哈希（增量重建凭据）。 */
  hash: string;
  /** 来源页码（继承自笔记的 `source.page`）。 */
  page?: number;
  /** 来源表号。 */
  table?: string;
}

/** 一条检索命中。 */
export interface KnowledgeSearchHit {
  chunkId: string;
  noteId: string;
  noteTitle: string;
  noteKind: KnowledgeEntityKind;
  ticker?: string;
  stance?: KnowledgeStance;
  headingPath: string;
  section: KnowledgeSectionKind;
  /** 命中片段（含上下文窗口）。 */
  snippet: string;
  /** 最终得分（已含时间衰减）。 */
  score: number;
  /** 相关度（0..1，融合与去冗余前）。 */
  relevance: number;
  startLine: number;
  endLine: number;
  page?: number;
  table?: string;
  /** 来源标题（检索结果直接给模型引用用）。 */
  sourceTitle?: string;
  asOf?: string;
  updatedAt: string;
  /** 笔记内容哈希（KB-5：模型拿它做 edit / link 的 expectedHash）。 */
  noteHash?: string;
}

/** 检索模式：`fts` = 纯 BM25；`fts+vector` = 含向量通道融合。 */
export type KnowledgeSearchMode = "fts" | "fts+vector";

/** 检索结果。 */
export interface KnowledgeSearchResult {
  hits: KnowledgeSearchHit[];
  mode: KnowledgeSearchMode;
  /** 参与融合的候选块数（截断前）。 */
  candidates: number;
  /** 耗时（ms）。 */
  tookMs: number;
}

/** 检索过滤与调参（§3.8：时间衰减 + 标的 / 多空方向过滤）。 */
export interface KnowledgeSearchOptions {
  /** 返回条数（默认 20）。 */
  limit?: number;
  /** 只看这些标的（`note.ticker`）。 */
  tickers?: string[];
  /** 只看这些多空方向。 */
  stances?: KnowledgeStance[];
  /** 只看这几类实体。 */
  kinds?: KnowledgeEntityKind[];
  /** 只看这些语义章节。 */
  sections?: KnowledgeSectionKind[];
  /** 时间衰减半衰期（天，默认 180）。 */
  halfLifeDays?: number;
  /** BM25 通道权重（默认 1）。 */
  textWeight?: number;
  /** 向量通道权重（默认 0.7；未配置向量 provider 时忽略）。 */
  vectorWeight?: number;
  /** RRF 常数 k（默认 60）。 */
  rrfK?: number;
  /** MMR 的 λ：1 = 只看相关度，0 = 只看多样性（默认 0.7）。 */
  mmrLambda?: number;
}

/**
 * 访问平面（KB-3）。
 *
 * - `owner`：用户本人在应用里的操作（UI、命令层）。
 * - `tool`：模型 / 工具发起的访问——受限于显式挂载与读写分级。
 */
export type KnowledgePlane = "owner" | "tool";

/** 访问动作（读 / 写分级）。 */
export type KnowledgeAccessAction = "read" | "write";

/** 一个挂载项的授权。 */
export interface KnowledgeMountGrant {
  read: boolean;
  write: boolean;
}

/** 挂载项：把一个知识空间或知识源文件夹显式挂到某个平面上。 */
export interface KnowledgeMount {
  id: string;
  /** `space` = 内置笔记空间；`folder` = 本地文件夹知识源。 */
  kind: "space" | "folder";
  label: string;
  path: string;
  /** owner 平面授权（用户本人）。 */
  owner: KnowledgeMountGrant;
  /** tool 平面授权（模型 / 工具）——默认全 false，必须显式提升。 */
  tool: KnowledgeMountGrant;
}

/** 挂载项的对外视图。 */
export type KnowledgeMountInfo = KnowledgeMount;

/** 授权判定结果。 */
export interface KnowledgeAccessDecision {
  allowed: boolean;
  /** 拒绝原因（机器可读）：未挂载 / 未授权 / 无痕会话。 */
  reason:
    | "granted"
    | "knowledge_not_mounted"
    | "knowledge_read_not_granted"
    | "knowledge_write_not_granted"
    | "incognito_session_has_no_knowledge_access";
  /** 命中的挂载 id（放行时）。 */
  mountId?: string;
}

const MAX_TITLE = 200;
const MAX_ID = 120;
const MAX_TAGS = 32;
const MAX_ENTITIES = 64;
const MAX_LINKS = 64;

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : fallback;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * 解析 front matter 的值：结构化字段用 JSON，字符串去引号。
 * 只支持「一行一个键」，避免引入 YAML 依赖；结构化值写成 JSON 数组/对象即可。
 */
export function parseFrontmatterValue(raw: string): unknown {
  const text = raw.trim();
  if (!text) return "";
  if (text.startsWith("[") || text.startsWith("{")) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    try {
      return JSON.parse(text);
    } catch {
      return text.slice(1, -1);
    }
  }
  return text;
}

/** 解析 front matter 区块（不含 `---` 分隔线）。返回键值表。 */
export function parseFrontmatter(lines: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const key = trimmed.slice(0, colon).trim();
    if (!key) continue;
    out[key] = parseFrontmatterValue(trimmed.slice(colon + 1));
  }
  return out;
}

const entityKindOf = (value: unknown): KnowledgeEntityKind =>
  KNOWLEDGE_ENTITY_KINDS.includes(value as KnowledgeEntityKind) ? (value as KnowledgeEntityKind) : "view";

const linkKindOf = (value: unknown): KnowledgeLinkKind =>
  KNOWLEDGE_LINK_KINDS.includes(value as KnowledgeLinkKind) ? (value as KnowledgeLinkKind) : "mentions";

const stanceOf = (value: unknown): KnowledgeStance | undefined =>
  value === "bullish" || value === "bearish" || value === "neutral" ? value : undefined;

/** 把 front matter 键值表规范化成笔记元数据（非法字段丢弃，不抛错）。 */
export function metaFromFrontmatter(raw: Record<string, unknown>, fallback: { id: string; path: string; updatedAt: string; bytes: number }): KnowledgeNoteMeta {
  const entities: KnowledgeEntityRef[] = Array.isArray(raw.entities)
    ? raw.entities
        .filter(isRecord)
        .map((e) => ({ kind: entityKindOf(e.kind), id: str(e.id).slice(0, MAX_ID), label: str(e.label).slice(0, MAX_TITLE) || undefined }))
        .filter((e) => e.id)
        .slice(0, MAX_ENTITIES)
    : [];
  const links: KnowledgeLink[] = Array.isArray(raw.links)
    ? raw.links
        .filter(isRecord)
        .map((l) => ({
          kind: linkKindOf(l.kind),
          to: str(l.to).slice(0, MAX_ID),
          target: l.target === "note" || KNOWLEDGE_ENTITY_KINDS.includes(l.target as KnowledgeEntityKind) ? (l.target as "note" | KnowledgeEntityKind) : undefined,
          note: str(l.note).slice(0, MAX_TITLE) || undefined,
        }))
        .filter((l) => l.to)
        .slice(0, MAX_LINKS)
    : [];
  const sourceRaw = isRecord(raw.source) ? raw.source : undefined;
  const source: KnowledgeSourceRef | undefined = sourceRaw && str(sourceRaw.title)
    ? {
        title: str(sourceRaw.title).slice(0, MAX_TITLE),
        page: typeof sourceRaw.page === "number" && Number.isFinite(sourceRaw.page) ? sourceRaw.page : undefined,
        table: str(sourceRaw.table).slice(0, MAX_TITLE) || undefined,
        url: str(sourceRaw.url).slice(0, 500) || undefined,
      }
    : undefined;
  const tags = Array.isArray(raw.tags)
    ? raw.tags.map((t) => str(t)).filter(Boolean).slice(0, MAX_TAGS)
    : str(raw.tags)
      ? str(raw.tags).split(/[,，]/).map((t) => t.trim()).filter(Boolean).slice(0, MAX_TAGS)
      : [];
  return {
    id: str(raw.id, fallback.id).slice(0, MAX_ID) || fallback.id,
    title: str(raw.title, fallback.id).slice(0, MAX_TITLE) || fallback.id,
    kind: entityKindOf(raw.kind),
    entities,
    links,
    ticker: str(raw.ticker).slice(0, MAX_ID) || undefined,
    stance: stanceOf(raw.stance),
    asOf: str(raw.asOf).slice(0, 40) || undefined,
    source,
    tags,
    path: fallback.path,
    updatedAt: fallback.updatedAt,
    bytes: fallback.bytes,
  };
}

/** 序列化成 front matter 的键值行（值用 JSON，字符串加引号）。 */
export function frontmatterLines(meta: KnowledgeNoteMeta): string[] {
  const lines: string[] = [];
  const push = (key: string, value: unknown) => {
    if (value === undefined || value === null || value === "") return;
    lines.push(`${key}: ${typeof value === "string" ? JSON.stringify(value) : JSON.stringify(value)}`);
  };
  push("id", meta.id);
  push("title", meta.title);
  push("kind", meta.kind);
  if (meta.ticker) push("ticker", meta.ticker);
  if (meta.stance) push("stance", meta.stance);
  if (meta.asOf) push("asOf", meta.asOf);
  if (meta.tags.length) push("tags", meta.tags);
  if (meta.entities.length) push("entities", meta.entities);
  if (meta.links.length) push("links", meta.links);
  if (meta.source) push("source", meta.source);
  return lines;
}

/** 解析一个笔记文件（front matter + 正文）。 */
export function parseNoteFile(content: string, fallback: { id: string; path: string; updatedAt: string; bytes: number }): KnowledgeNote {
  const normalized = content.replace(/\r\n/g, "\n");
  let body = normalized;
  let raw: Record<string, unknown> = {};
  if (normalized.startsWith("---\n")) {
    const end = normalized.indexOf("\n---", 4);
    if (end > 0) {
      raw = parseFrontmatter(normalized.slice(4, end).split("\n"));
      body = normalized.slice(end + 4).replace(/^\n/, "");
    }
  }
  const parsed = metaFromFrontmatter(raw, fallback);
  return { ...parsed, body };
}

/** 序列化一个笔记文件（front matter + 正文）。 */
export function serializeNoteFile(note: Pick<KnowledgeNote, "id" | "title" | "kind" | "entities" | "links" | "ticker" | "stance" | "asOf" | "source" | "tags"> & { body: string }): string {
  const lines = frontmatterLines({
    id: note.id,
    title: note.title,
    kind: note.kind,
    entities: note.entities,
    links: note.links,
    ticker: note.ticker,
    stance: note.stance,
    asOf: note.asOf,
    source: note.source,
    tags: note.tags,
    path: "",
    updatedAt: "",
    bytes: 0,
  });
  return `---\n${lines.join("\n")}\n---\n\n${note.body.replace(/\s+$/, "")}\n`;
}

/** 索引统计：笔记数、各类实体计数、链接数、无来源结论比例。 */
export function knowledgeStats(notes: readonly KnowledgeNoteMeta[]): KnowledgeStats {
  const byKind = Object.fromEntries(KNOWLEDGE_ENTITY_KINDS.map((k) => [k, 0])) as Record<KnowledgeEntityKind, number>;
  let links = 0;
  let unsourced = 0;
  for (const note of notes) {
    byKind[note.kind] = (byKind[note.kind] ?? 0) + 1;
    links += note.links.length;
    if (!note.source) unsourced += 1;
  }
  return {
    notes: notes.length,
    byKind,
    links,
    unsourcedRatio: notes.length ? unsourced / notes.length : 0,
  };
}
