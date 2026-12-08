import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import { text } from "@openbuddy/services/settings/settings";
import { LibraryService } from "@openbuddy/services/library/library";
import { KnowledgeAccess } from "@openbuddy/services/knowledge/access";
import { KnowledgeLibrary } from "@openbuddy/services/knowledge/library";
import { KnowledgeProposalStore, normalizeProposalDraft } from "@openbuddy/services/knowledge/proposals";
import { KnowledgeSpace } from "@openbuddy/services/knowledge/space";
import { KnowledgeSourceRegistry } from "@openbuddy/services/knowledge/sources";
import { KnowledgeVault } from "@openbuddy/services/knowledge/vault";
import {
  createLocalKbProvider,
  extractOfficeText,
  isReadableFolder,
  isOfficeFile,
  isKnowledgeFile,
  nodeDirectoryReader,
} from "@openbuddy/services/knowledge/local-source";
import {
  KNOWLEDGE_ENTITY_KINDS,
  KNOWLEDGE_LINK_KINDS,
  KNOWLEDGE_SECTION_KINDS,
  serializeNoteFile,
  type KnowledgeAccessAction,
  type KnowledgeAccessDecision,
  type KnowledgeEntityKind,
  type KnowledgeLink,
  type KnowledgeNoteMeta,
  type KnowledgePlane,
  type KnowledgeSearchOptions,
  type KnowledgeSectionKind,
  type KnowledgeSourceEntry,
  type KnowledgeSourceRef,
  type KnowledgeStance,
} from "@openbuddy/protocol/knowledge";
import {
  KNOWLEDGE_PROPOSAL_STATUSES,
  type KnowledgeProposalDraft,
  type KnowledgeProposalStatus,
} from "@openbuddy/protocol/knowledge-vault";
import type { Handler, HostContext, HostModule } from "../module.js";

/**
 * `knowledge` module (20261206 KB-1): 知识空间——与三层记忆、项目平级。
 *
 * 真相源是真实的 `.md`（`knowledge/notes/<id>.md`），索引是可重建的缓存；
 * 知识源（本地文件夹等）也从渲染层搬到了服务层，命令层对外暴露，引擎与手机端都能用。
 *
 * 读接口（notes_list / note_read / stats / search / sources_*）对手机端开放；
 * 写接口（note_write / note_remove / sources_add / sources_remove）只在桌面端。
 */

/** 可选字符串（空 / 缺省 → undefined，不抛错）。 */
const opt = (value: unknown): string | undefined => {
  const text = typeof value === "string" ? value.trim() : "";
  return text ? text : undefined;
};

const kindOf = (value: unknown): KnowledgeEntityKind =>
  KNOWLEDGE_ENTITY_KINDS.includes(value as KnowledgeEntityKind) ? (value as KnowledgeEntityKind) : "view";

const stanceOf = (value: unknown): KnowledgeStance | undefined =>
  value === "bullish" || value === "bearish" || value === "neutral" ? value : undefined;

const linkKindOf = (value: unknown): KnowledgeLink["kind"] =>
  KNOWLEDGE_LINK_KINDS.includes(value as KnowledgeLink["kind"]) ? (value as KnowledgeLink["kind"]) : "mentions";

const entitiesOf = (value: unknown): KnowledgeNoteMeta["entities"] =>
  Array.isArray(value)
    ? value
        .filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
        .map((e) => ({ kind: kindOf(e.kind), id: opt(e.id) ?? "", label: opt(e.label) }))
        .filter((e) => e.id)
    : [];

const linksOf = (value: unknown): KnowledgeNoteMeta["links"] =>
  Array.isArray(value)
    ? value
        .filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
        .map((e) => ({
          kind: linkKindOf(e.kind),
          to: opt(e.to) ?? "",
          target: e.target === "note" ? ("note" as const) : undefined,
          note: opt(e.note),
        }))
        .filter((e) => e.to)
    : [];

const sourceOf = (value: unknown): KnowledgeSourceRef | undefined => {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const title = opt(raw.title) ?? "";
  if (!title) return undefined;
  return {
    title,
    page: typeof raw.page === "number" && Number.isFinite(raw.page) ? raw.page : undefined,
    table: opt(raw.table),
    url: opt(raw.url),
  };
};

const tagsOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.map((t) => opt(t)).filter((t): t is string => !!t)
    : (opt(value) ?? "").split(/[,，]/).map((t) => t.trim()).filter(Boolean);

/** 字符串数组参数（去重、去空）。 */
const stringListOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.map((v) => opt(v)).filter((v): v is string => !!v))]
    : opt(value)
      ? [opt(value)!]
      : [];

/** 有限正数（非法 → undefined）。 */
const positiveNumberOf = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;

/** 正整数（版本号；非法 → undefined）。 */
const positiveIntegerOf = (value: unknown): number | undefined => {
  const n = positiveNumberOf(value);
  return n !== undefined && Number.isInteger(n) ? n : undefined;
};

/** 检索过滤与调参（KB-2）。 */
const searchOptionsOf = (p: Record<string, unknown>): KnowledgeSearchOptions => {
  const stances = stringListOf(p.stances).filter((s): s is KnowledgeStance =>
    s === "bullish" || s === "bearish" || s === "neutral",
  );
  const kinds = stringListOf(p.kinds).filter((k): k is KnowledgeEntityKind =>
    KNOWLEDGE_ENTITY_KINDS.includes(k as KnowledgeEntityKind),
  );
  const sections = stringListOf(p.sections).filter((s): s is KnowledgeSectionKind =>
    KNOWLEDGE_SECTION_KINDS.includes(s as KnowledgeSectionKind),
  );
  return {
    limit: positiveNumberOf(p.limit),
    tickers: stringListOf(p.tickers),
    stances,
    kinds,
    sections,
    halfLifeDays: positiveNumberOf(p.halfLifeDays),
    textWeight: positiveNumberOf(p.textWeight),
    vectorWeight: positiveNumberOf(p.vectorWeight),
    rrfK: positiveNumberOf(p.rrfK),
    mmrLambda: typeof p.mmrLambda === "number" && Number.isFinite(p.mmrLambda) ? Math.min(1, Math.max(0, p.mmrLambda)) : undefined,
  };
};

export function knowledgeModule(ctx: HostContext): HostModule {
  let space: KnowledgeSpace | undefined;
  let sources: KnowledgeSourceRegistry | undefined;
  let accessService: KnowledgeAccess | undefined;
  let vaultService: KnowledgeVault | undefined;
  let proposalService: KnowledgeProposalStore | undefined;
  let knowledgeLibraryService: KnowledgeLibrary | undefined;
  const knowledge = () => (space ??= new KnowledgeSpace(ctx.settings));
  const registry = () => (sources ??= new KnowledgeSourceRegistry());
  const library = () => new LibraryService(ctx.settings);
  const access = () => (accessService ??= KnowledgeAccess.sharedFor(ctx.settings.dir));
  const vault = () => (vaultService ??= new KnowledgeVault(ctx.settings));
  const proposals = () => (proposalService ??= new KnowledgeProposalStore(ctx.settings));
  // KB-6：用户自选目录的知识库（唯一真相源）。
  const knowledgeLibrary = () => (knowledgeLibraryService ??= new KnowledgeLibrary(ctx.settings));

  /**
   * 访问控制闸门（KB-3）。
   *
   * 默认拒绝 + 读写分级 + 无痕会话零访问。渲染层发起的命令是 owner 平面；
   * tool 平面（模型 / 工具）在 KB-5 由引擎侧端口传入，不走这条命令通道。
   *
   * 只用于**读知识内容**的命令。管理类命令（挂载 / 授权 / 撤销 / 无痕开关 / 诊断 /
   * 知识源增删）不经过这里——它们改的是访问规则本身，不读内容；否则无痕会话会把自己
   * 锁死（连关都关不掉），撤销授权后也无法在 UI 里重新授权。
   */
  const requireAccess = (
    action: KnowledgeAccessAction,
    p: Record<string, unknown>,
    target?: string,
    plane: KnowledgePlane = "owner",
  ) => {
    const sessionId = opt(p.sessionId) ?? ctx.engine?.currentSessionId;
    const decision = access().authorize({ plane, action, target, sessionId });
    if (!decision.allowed) throw Error(`knowledge_access_denied: ${decision.reason}`);
  };

  /**
   * 知识源检索 / 重建的访问范围。
   *
   * 按源过滤而不是「一票否决」：撤销一个文件夹不应该让其它已授权文件夹也搜不了。
   * 但一个源都没授权（或会话无痕）时整条命令拒绝，避免静默空结果掩盖越权。
   */
  const sourceScope = (action: KnowledgeAccessAction, p: Record<string, unknown>, plane: KnowledgePlane = "owner") => {
    const sessionId = opt(p.sessionId) ?? ctx.engine?.currentSessionId;
    if (access().isIncognito(sessionId)) {
      throw Error("knowledge_access_denied: incognito_session_has_no_knowledge_access");
    }
    const allowed = access().allowedFolderPaths(plane, action, sessionId);
    const sources = library().list();
    if (sources.length > 0 && !sources.some((s) => allowed.has(s.path))) {
      throw Error(`knowledge_access_denied: ${action === "write" ? "knowledge_write_not_granted" : "knowledge_read_not_granted"}`);
    }
    return (id: string) => allowed.has(id);
  };

  /** 把持久化的本地文件夹重新注册成知识源（启动时调用，幂等）。 */
  const restoreSources = () => {
    for (const source of library().list()) {
      if (!isReadableFolder(source.path)) continue;
      registry().register(createLocalKbProvider(source.path, nodeDirectoryReader));
      // 已登记的知识源在访问控制里也是挂载项（owner 可读写；tool 平面仍需显式授权）。
      // auto: 被用户撤销过的文件夹不复活。
      access().mountFolder(source.path, source.label, { auto: true });
    }
  };

  /**
   * 读取本地文件作为资料舱内容：纯文本直接读，DOCX / PPTX / XLSX 提取纯文本。
   *
   * 只接受受支持的格式（`knowledge_vault_unsupported_file`），二进制原样入库没有意义——
   * 资料舱的用途是给模型读、给提案做证据。
   */
  const readVaultFile = (path: string): { content: string; title: string; ref: string; note: string } => {
    if (!KnowledgeVault.isFile(path)) throw Error("knowledge_vault_not_a_file: 只能导入文件");
    const stat = statSync(path);
    if (stat.size > 2 * 1024 * 1024) throw Error("knowledge_vault_too_large: 资料超过 2 MB");
    const ref = realpathSync(path);
    const name = basename(ref);
    const ext = extname(name);
    if (isKnowledgeFile(name)) {
      return { content: readFileSync(ref, "utf8"), title: name, ref, note: `导入文件 ${ref}` };
    }
    if (isOfficeFile(name)) {
      const extracted = extractOfficeText(new Uint8Array(readFileSync(ref)), ext);
      if (!extracted) throw Error("knowledge_vault_unsupported_file: 无法从该文件提取文本");
      return { content: extracted, title: name, ref, note: `导入文件 ${ref}（Office 文本提取）` };
    }
    throw Error("knowledge_vault_unsupported_file: 只支持文本 / DOCX / PPTX / XLSX");
  };

  const commands: Record<string, Handler> = {
    // ---- 知识空间（真相源是 .md）----
    knowledge_notes_list: (p) => {
      requireAccess("read", p);
      return knowledge().list();
    },
    knowledge_note_read: (p) => {
      requireAccess("read", p);
      return knowledge().read(opt(p.id) ?? "");
    },
    knowledge_note_write: (p) => {
      requireAccess("write", p);
      return knowledge().write({
        id: text(p.id),
        title: opt(p.title) ?? text(p.id),
        kind: kindOf(p.kind),
        body: typeof p.body === "string" ? p.body : "",
        entities: entitiesOf(p.entities),
        links: linksOf(p.links),
        ticker: opt(p.ticker),
        stance: stanceOf(p.stance),
        asOf: opt(p.asOf),
        source: sourceOf(p.source),
        tags: tagsOf(p.tags),
      });
    },
    knowledge_note_remove: (p) => {
      requireAccess("write", p);
      return knowledge().remove(opt(p.id) ?? "");
    },
    knowledge_note_backlinks: (p) => {
      requireAccess("read", p);
      return knowledge().backlinksOf(opt(p.id) ?? "");
    },
    knowledge_stats: (p) => {
      requireAccess("read", p);
      return knowledge().stats();
    },
    knowledge_index_rebuild: async (p) => {
      requireAccess("write", p);
      const index = knowledge().rebuildIndex();
      const search = await knowledge().rebuildSearchIndex();
      return {
        builtAt: index.builtAt,
        notes: index.notes.length,
        stats: index.stats,
        search: {
          chunks: search.stats.chunks,
          reusedChunks: search.stats.reusedChunks,
          rechunkedNotes: search.stats.rechunkedNotes,
          droppedNotes: search.stats.droppedNotes,
        },
      };
    },
    knowledge_search: (p) => {
      requireAccess("read", p);
      return knowledge().search(opt(p.query) ?? "", searchOptionsOf(p));
    },

    // ---- 知识源（provider 注册表，从渲染层搬到宿主）----
    // 列表 / 增删是**管理类**命令：不读内容，不能在撤销或隐私模式下失联，
    // 否则用户无法在 UI 里重新授权。
    knowledge_sources_list: async () => {
      restoreSources();
      return registry().listProvidersWithStats();
    },
    knowledge_sources_add: (p) => {
      const path = opt(p.path) ?? "";
      if (!isReadableFolder(path)) throw Error("knowledge_source_not_a_folder: 只能添加文件夹作为知识源");
      const source = library().addFolder(path);
      registry().register(createLocalKbProvider(source.path, nodeDirectoryReader));
      // 挂载 = 显式授权：owner 可读写；tool 平面仍默认无权。显式添加会清除撤销记录。
      access().mountFolder(source.path, source.label);
      return source;
    },
    knowledge_sources_remove: (p) => {
      const id = opt(p.id) ?? "";
      const removed = registry().unregister(id);
      try {
        library().remove(id);
      } catch {
        /* 未登记过：忽略 */
      }
      // 撤销挂载：授权立刻失效（下次访问即拒），且启动恢复不会复活。
      access().unmount(`folder:${id}`);
      return removed;
    },
    knowledge_sources_rebuild: async (p) => {
      const allow = sourceScope("read", p);
      restoreSources();
      return registry().rebuildAll(allow);
    },
    knowledge_sources_search: async (p) => {
      const allow = sourceScope("read", p);
      restoreSources();
      return registry().search(opt(p.query) ?? "", allow);
    },

    // ---- 访问控制（KB-3）：控制平面，不被内容闸门拦截 ----
    knowledge_mounts_list: () => access().list(),
    knowledge_mount_grant: (p) => {
      const id = opt(p.id) ?? "";
      const plane = opt(p.plane) === "tool" ? "tool" : "owner";
      const grants: { read?: boolean; write?: boolean } = {};
      if (typeof p.read === "boolean") grants.read = p.read;
      if (typeof p.write === "boolean") grants.write = p.write;
      const updated = access().grant(id, plane, grants);
      if (!updated) throw Error("knowledge_mount_not_found: 挂载项不存在");
      return updated;
    },
    knowledge_mount_revoke: (p) => {
      const id = opt(p.id) ?? "";
      if (access().isProtected(id)) throw Error("knowledge_mount_protected: 内置笔记空间不可撤销");
      if (!access().unmount(id)) throw Error("knowledge_mount_not_found: 挂载项不存在");
      return true;
    },
    knowledge_access_status: (p) => {
      const sessionId = opt(p.sessionId) ?? ctx.engine?.currentSessionId;
      const mounts = access().list();
      const planes: KnowledgePlane[] = ["owner", "tool"];
      const actions: KnowledgeAccessAction[] = ["read", "write"];
      const decisions = mounts.map((mount) => ({
        id: mount.id,
        kind: mount.kind,
        label: mount.label,
        path: mount.path,
        owner: Object.fromEntries(actions.map((a) => [a, access().authorize({ plane: "owner", action: a, target: mount.id, sessionId })])) as Record<string, KnowledgeAccessDecision>,
        tool: Object.fromEntries(actions.map((a) => [a, access().authorize({ plane: "tool", action: a, target: mount.id, sessionId })])) as Record<string, KnowledgeAccessDecision>,
      }));
      return {
        sessionId: sessionId ?? null,
        incognito: access().isIncognito(sessionId),
        planes,
        actions,
        mounts: decisions,
      };
    },
    knowledge_session_privacy: (p) => {
      const sessionId = opt(p.sessionId) ?? ctx.engine?.currentSessionId ?? "";
      if (!sessionId) throw Error("knowledge_session_required: 需要会话 id");
      const incognito = p.incognito === true;
      access().setSessionIncognito(sessionId, incognito);
      return { sessionId, incognito };
    },

    // ---- 资料舱（KB-4）：原始资料与笔记隔离 + 版本化快照 ----
    knowledge_vault_list: (p) => {
      requireAccess("read", p);
      return vault().list();
    },
    knowledge_vault_get: (p) => {
      requireAccess("read", p);
      const detail = vault().get(opt(p.id) ?? "");
      if (!detail) throw Error("knowledge_vault_not_found: 资料不存在");
      return detail;
    },
    knowledge_vault_read: (p) => {
      requireAccess("read", p);
      const id = opt(p.id) ?? "";
      const version = positiveIntegerOf(p.version);
      const content = vault().readContent(id, version);
      if (content === null) throw Error("knowledge_vault_version_not_found: 资料或版本不存在");
      return { id, version: version ?? vault().get(id)?.latestVersion ?? 0, content, untrusted: true as const };
    },
    knowledge_vault_diff: (p) => {
      requireAccess("read", p);
      return { id: opt(p.id) ?? "", diff: vault().diff(opt(p.id) ?? "", positiveIntegerOf(p.from), positiveIntegerOf(p.to)) };
    },
    knowledge_vault_stats: (p) => {
      requireAccess("read", p);
      const counts = proposals().counts();
      // 质量指标统计**用户库**里的笔记（库才是真相源）；没选库时才回落到旧空间。
      const library = knowledgeLibrary();
      const unsourcedRatio = library.root() ? library.unsourcedRatio() : knowledge().stats().unsourcedRatio;
      return {
        ...vault().stats(),
        pendingProposals: counts.pending,
        approvedProposals: counts.approved,
        rejectedProposals: counts.rejected,
        unsourcedRatio,
      };
    },
    knowledge_vault_import: (p) => {
      requireAccess("write", p);
      const path = opt(p.path);
      const sourceId = opt(p.sourceId);
      if (path) {
        const file = readVaultFile(path);
        return vault().import({
          title: opt(p.title) ?? file.title,
          content: file.content,
          origin: { kind: "file", ref: file.ref },
          note: file.note,
          sourceId,
        });
      }
      const content = typeof p.content === "string" ? p.content : typeof p.text === "string" ? p.text : "";
      if (!content.trim()) throw Error("knowledge_vault_empty: 资料内容不能为空");
      return vault().import({
        title: opt(p.title),
        content,
        origin: { kind: "text" },
        note: opt(p.note),
        sourceId,
      });
    },
    knowledge_vault_refresh: (p) => {
      requireAccess("write", p);
      const id = opt(p.id) ?? "";
      const detail = vault().get(id);
      if (!detail) throw Error("knowledge_vault_not_found: 资料不存在");
      if (detail.origin.kind !== "file" || !detail.origin.ref) {
        throw Error("knowledge_vault_refresh_unsupported: 只有文件来源支持刷新");
      }
      const file = readVaultFile(detail.origin.ref);
      return vault().import({
        title: detail.title,
        content: file.content,
        origin: { kind: "file", ref: file.ref },
        note: `刷新文件 ${file.ref}`,
        sourceId: id,
      });
    },
    knowledge_vault_remove: (p) => {
      requireAccess("write", p);
      if (!vault().remove(opt(p.id) ?? "")) throw Error("knowledge_vault_not_found: 资料不存在");
      return true;
    },

    // ---- 编译提案（KB-4）：AI 只产待审提案，批准前不写 .md ----
    knowledge_proposals_list: (p) => {
      requireAccess("read", p);
      const status = opt(p.status);
      return proposals().list(KNOWLEDGE_PROPOSAL_STATUSES.includes(status as KnowledgeProposalStatus) ? (status as KnowledgeProposalStatus) : undefined);
    },
    knowledge_proposal_get: (p) => {
      requireAccess("read", p);
      const proposal = proposals().get(opt(p.id) ?? "");
      if (!proposal) throw Error("knowledge_proposal_not_found: 提案不存在");
      return proposal;
    },
    knowledge_proposal_preview: (p) => {
      requireAccess("read", p);
      const proposal = proposals().get(opt(p.id) ?? "");
      if (!proposal) throw Error("knowledge_proposal_not_found: 提案不存在");
      const noteId = proposal.draft.id;
      const existing = knowledge().read(noteId);
      const content = serializeNoteFile({
        id: noteId,
        title: proposal.draft.title,
        kind: proposal.draft.kind,
        entities: proposal.draft.entities,
        links: proposal.draft.links,
        ticker: proposal.draft.ticker,
        stance: proposal.draft.stance,
        asOf: proposal.draft.asOf,
        source: proposal.draft.source,
        tags: proposal.draft.tags,
        body: proposal.draft.body,
      });
      const sourceExcerpt = proposal.sourceId
        ? vault().readContent(proposal.sourceId, proposal.sourceVersion)?.slice(0, 1200)
        : undefined;
      // KB-5：编辑 / 链接提案基于的笔记若已被改动，预览直接标 stale（批准会被拒）。
      const stale = !!proposal.baseHash && existing?.hash !== proposal.baseHash;
      return { proposal, noteId, exists: !!existing, stale, content, existingBody: existing?.body, sourceExcerpt };
    },
    knowledge_proposal_create: (p) => {
      requireAccess("write", p);
      const draft = normalizeProposalDraft(p.draft ?? p);
      const sourceId = opt(p.sourceId);
      let sourceVersion = positiveIntegerOf(p.sourceVersion);
      if (sourceId) {
        const source = vault().get(sourceId);
        if (!source) throw Error("knowledge_vault_not_found: 关联资料不存在");
        if (sourceVersion !== undefined && !source.versions.some((v) => v.version === sourceVersion)) {
          throw Error("knowledge_vault_version_not_found: 资料版本不存在");
        }
        sourceVersion ??= source.latestVersion;
        // 从资料起草时，标题与来源标题可以继承（页码 / 表号仍必须显式给出）。
        if (!draft.title) draft.title = source.title;
        if (!draft.source.title) draft.source.title = source.title;
      }
      return proposals().create({
        draft: draft as KnowledgeProposalDraft,
        sourceId,
        sourceVersion,
        producedBy: p.producedBy === "user" ? "user" : "model",
      });
    },
    knowledge_proposal_approve: (p) => {
      requireAccess("write", p);
      const id = opt(p.id) ?? "";
      const proposal = proposals().get(id);
      if (!proposal) throw Error("knowledge_proposal_not_found: 提案不存在");
      if (proposal.status !== "pending") throw Error("knowledge_proposal_not_pending: 提案已处理");
      const noteId = proposal.draft.id;
      // 批准前再校验一次来源：提案文件可能被外部改过。
      if (!proposal.draft.source.title || (!proposal.draft.source.page && !proposal.draft.source.table && !proposal.draft.source.url)) {
        throw Error("knowledge_proposal_missing_source: 结论必须绑定来源页码 / 表号 / URL");
      }
      // KB-6：选了库就落到用户自己的库（唯一真相源），否则回落旧应用内空间。
      const library = knowledgeLibrary();
      const inLibrary = !!library.root();
      if (inLibrary) {
        // KB-7：落库前按库目录的挂载重新判定 owner 写权限；撤销挂载后必须拒绝。
        const sessionId = opt(p.sessionId) ?? ctx.engine?.currentSessionId;
        const decision = access().authorize({ plane: "owner", action: "write", target: library.root(), sessionId });
        if (!decision.allowed) throw Error(`knowledge_access_denied: ${decision.reason}`);
      }
      const existing = inLibrary ? library.read(noteId) : knowledge().read(noteId);
      const existingHash = inLibrary ? existing?.hash : (existing as { hash?: string } | null)?.hash;
      // KB-5：写入前比对磁盘当前内容——提案基于的笔记被改过就不批准，避免覆盖新内容。
      if (proposal.baseHash && existingHash !== proposal.baseHash) {
        throw Error("knowledge_proposal_stale: 笔记在提案后已被修改，请重新发起提案");
      }
      // 创建提案（无 baseHash）撞上同名笔记才需要显式覆盖；编辑 / 链接提案本来就应更新已有笔记。
      if (existing && !proposal.baseHash && p.overwrite !== true) {
        throw Error("knowledge_proposal_note_exists: 同名笔记已存在，批准需要显式覆盖");
      }
      // 先写笔记，成功后才标记 approved；失败则提案保持 pending。
      if (inLibrary) {
        const draft = proposal.draft;
        library.writeDocument(noteId, {
          frontMatter: {
            ...(draft.frontMatter ?? {}),
            title: draft.title,
            tags: draft.tags,
            source: draft.source,
            // 语义链接（支持 / 反驳 / 提及 / 取代）在库里存成 front matter 的 relations。
            ...(draft.links.length ? { relations: draft.links } : {}),
          },
          body: draft.body,
        });
      } else {
        knowledge().write({
          id: noteId,
          title: proposal.draft.title,
          kind: proposal.draft.kind,
          body: proposal.draft.body,
          entities: proposal.draft.entities,
          links: proposal.draft.links,
          ticker: proposal.draft.ticker,
          stance: proposal.draft.stance,
          asOf: proposal.draft.asOf,
          source: proposal.draft.source,
          tags: proposal.draft.tags,
        });
      }
      return proposals().approve(id, { noteId, note: opt(p.note) });
    },
    knowledge_proposal_reject: (p) => {
      requireAccess("write", p);
      return proposals().reject(opt(p.id) ?? "", opt(p.note));
    },

  };
  return { id: "knowledge", commands };
}
