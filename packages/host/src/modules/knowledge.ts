import { text } from "@openbuddy/services/settings/settings";
import { LibraryService } from "@openbuddy/services/library/library";
import { KnowledgeSpace } from "@openbuddy/services/knowledge/space";
import { KnowledgeSourceRegistry } from "@openbuddy/services/knowledge/sources";
import { createLocalKbProvider, isReadableFolder, nodeDirectoryReader } from "@openbuddy/services/knowledge/local-source";
import {
  KNOWLEDGE_ENTITY_KINDS,
  KNOWLEDGE_LINK_KINDS,
  type KnowledgeEntityKind,
  type KnowledgeLink,
  type KnowledgeNoteMeta,
  type KnowledgeSourceEntry,
  type KnowledgeSourceRef,
  type KnowledgeStance,
} from "@openbuddy/protocol/knowledge";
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

export function knowledgeModule(ctx: HostContext): HostModule {
  let space: KnowledgeSpace | undefined;
  let sources: KnowledgeSourceRegistry | undefined;
  const knowledge = () => (space ??= new KnowledgeSpace(ctx.settings));
  const registry = () => (sources ??= new KnowledgeSourceRegistry());
  const library = () => new LibraryService(ctx.settings);

  /** 把持久化的本地文件夹重新注册成知识源（启动时调用，幂等）。 */
  const restoreSources = () => {
    for (const source of library().list()) {
      if (!isReadableFolder(source.path)) continue;
      registry().register(createLocalKbProvider(source.path, nodeDirectoryReader));
    }
  };

  const commands: Record<string, Handler> = {
    // ---- 知识空间（真相源是 .md）----
    knowledge_notes_list: () => knowledge().list(),
    knowledge_note_read: (p) => knowledge().read(opt(p.id) ?? ""),
    knowledge_note_write: (p) =>
      knowledge().write({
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
      }),
    knowledge_note_remove: (p) => knowledge().remove(opt(p.id) ?? ""),
    knowledge_note_backlinks: (p) => knowledge().backlinksOf(opt(p.id) ?? ""),
    knowledge_stats: () => knowledge().stats(),
    knowledge_index_rebuild: () => {
      const index = knowledge().rebuildIndex();
      return { builtAt: index.builtAt, notes: index.notes.length, stats: index.stats };
    },
    knowledge_search: (p) => knowledge().search(opt(p.query) ?? ""),

    // ---- 知识源（provider 注册表，从渲染层搬到宿主）----
    knowledge_sources_list: async () => {
      restoreSources();
      return registry().listProvidersWithStats();
    },
    knowledge_sources_add: (p) => {
      const path = opt(p.path) ?? "";
      if (!isReadableFolder(path)) throw Error("knowledge_source_not_a_folder: 只能添加文件夹作为知识源");
      const source = library().addFolder(path);
      registry().register(createLocalKbProvider(source.path, nodeDirectoryReader));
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
      return removed;
    },
    knowledge_sources_rebuild: async () => {
      restoreSources();
      return registry().rebuildAll();
    },
    knowledge_sources_search: async (p) => {
      restoreSources();
      return registry().search(opt(p.query) ?? "");
    },
  };
  return { id: "knowledge", commands };
}
