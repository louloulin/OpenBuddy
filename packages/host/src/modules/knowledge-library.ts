import { basename } from "node:path";
import { KnowledgeAccess } from "@openbuddy/services/knowledge/access";
import { KnowledgeLibrary } from "@openbuddy/services/knowledge/library";
import { KnowledgeSpace } from "@openbuddy/services/knowledge/space";
import { serializeNoteFile } from "@openbuddy/protocol/knowledge";
import type { HostContext, HostModule } from "../module.js";

/**
 * Obsidian 式知识库命令（20261206 KB-6）。
 *
 * 与 KB-1 的 `knowledge` 模块分开：真相源从「应用内隐藏笔记库」换成了
 * **用户自选目录**，命令面、访问闸门与生命周期都不一样，混在一个文件里两边都会失控。
 *
 * 访问控制沿用 KB-3：库根目录必须已挂载（选库时自动挂载为 owner 可读写），
 * 无痕会话零访问；手机端只开放读接口。
 */

/** 可选字符串（空 / 缺省 → undefined，不抛错）。 */
const opt = (value: unknown): string | undefined => {
  const text = typeof value === "string" ? value.trim() : "";
  return text ? text : undefined;
};

/** 正整数（版本号 / 数量；非法 → undefined）。 */
const positiveIntegerOf = (value: unknown): number | undefined => {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return Number.isInteger(value) ? value : undefined;
};

export function knowledgeLibraryModule(ctx: HostContext): HostModule {
  let library: KnowledgeLibrary | undefined;
  let access: KnowledgeAccess | undefined;
  const lib = () => (library ??= new KnowledgeLibrary(ctx.settings));
  const acc = () => (access ??= KnowledgeAccess.sharedFor(ctx.settings.dir));

  /** 库根目录对应的 KB-3 挂载 id（未选择库时为 undefined）。 */
  const mountId = (): string | undefined => {
    const root = lib().root();
    if (!root) return undefined;
    return acc().list().find((m) => m.kind === "folder" && m.path === root)?.id;
  };

  /**
   * 库内容访问闸门（KB-3）。
   *
   * 库根目录必须已被挂载（选库时自动挂载），否则拒绝；无痕会话零访问。
   */
  const requireLibraryAccess = (action: "read" | "write", p: Record<string, unknown>): void => {
    const sessionId = opt(p.sessionId) ?? ctx.engine?.currentSessionId;
    if (acc().isIncognito(sessionId)) {
      throw Error("knowledge_access_denied: incognito_session_has_no_knowledge_access");
    }
    const root = lib().root();
    if (!root) throw Error("knowledge_library_no_root: 尚未选择知识库目录");
    const decision = acc().authorize({ plane: "owner", action, target: root, sessionId });
    if (!decision.allowed) throw Error(`knowledge_access_denied: ${decision.reason}`);
  };

  const commands = {
    knowledge_library_status: () => ({ ...lib().status(), mounted: mountId() }),
    knowledge_library_set_root: (p: Record<string, unknown>) => {
      const path = opt(p.path);
      if (!path) throw Error("knowledge_library_root_required: 需要目录路径");
      const status = lib().setRoot(path);
      // 选中的目录立刻成为 owner 平面可读写的挂载（KB-3）；模型侧仍需显式授权。
      const root = lib().root();
      if (root) acc().mountFolder(root, status.name ?? "知识库");
      return { ...status, mounted: mountId() };
    },
    knowledge_library_clear_root: () => {
      const root = lib().root();
      const status = lib().clearRoot();
      if (root) {
        const mount = acc().list().find((m) => m.kind === "folder" && m.path === root);
        if (mount) acc().unmount(mount.id);
      }
      return { ...status, mounted: mountId() };
    },
    knowledge_library_tree: (p: Record<string, unknown>) => {
      requireLibraryAccess("read", p);
      return lib().tree();
    },
    knowledge_library_read: (p: Record<string, unknown>) => {
      requireLibraryAccess("read", p);
      const doc = lib().read(opt(p.path) ?? "");
      if (!doc) throw Error("knowledge_library_not_found: 笔记不存在");
      return doc;
    },
    knowledge_library_write: (p: Record<string, unknown>) => {
      requireLibraryAccess("write", p);
      const path = opt(p.path);
      if (!path) throw Error("knowledge_library_path_required: 需要笔记路径");
      const content = typeof p.content === "string" ? p.content : "";
      return lib().write(path, content, { expectedHash: opt(p.expectedHash) });
    },
    knowledge_library_create: (p: Record<string, unknown>) => {
      requireLibraryAccess("write", p);
      const path = opt(p.path);
      if (!path) throw Error("knowledge_library_path_required: 需要笔记路径");
      const content = typeof p.content === "string" ? p.content : `# ${basename(path).replace(/\.md$/i, "")}\n`;
      return lib().create(path, content);
    },
    knowledge_library_remove: (p: Record<string, unknown>) => {
      requireLibraryAccess("write", p);
      if (!lib().remove(opt(p.path) ?? "")) throw Error("knowledge_library_not_found: 笔记不存在");
      return true;
    },
    knowledge_library_move: (p: Record<string, unknown>) => {
      requireLibraryAccess("write", p);
      const from = opt(p.from);
      const to = opt(p.to);
      if (!from || !to) throw Error("knowledge_library_path_required: 需要源路径与目标路径");
      return lib().move(from, to);
    },
    knowledge_library_backlinks: (p: Record<string, unknown>) => {
      requireLibraryAccess("read", p);
      return lib().backlinks(opt(p.path) ?? "");
    },
    knowledge_library_outgoing: (p: Record<string, unknown>) => {
      requireLibraryAccess("read", p);
      return lib().outgoing(opt(p.path) ?? "");
    },
    knowledge_library_search: async (p: Record<string, unknown>) => {
      requireLibraryAccess("read", p);
      const query = typeof p.query === "string" ? p.query.trim() : "";
      if (!query) return [];
      return lib().search(query, positiveIntegerOf(p.limit) ?? 20);
    },
    knowledge_library_import_legacy: (p: Record<string, unknown>) => {
      requireLibraryAccess("write", p);
      const folder = opt(p.folder) ?? "OpenBuddy 导入";
      const legacy = new KnowledgeSpace(ctx.settings);
      const notes = legacy.list().map((meta) => {
        const full = legacy.read(meta.id);
        return {
          id: meta.id,
          title: meta.title,
          body: full?.body ?? "",
          content: full
            ? serializeNoteFile({
                id: full.id,
                title: full.title,
                kind: full.kind,
                entities: full.entities,
                links: full.links,
                ticker: full.ticker,
                stance: full.stance,
                asOf: full.asOf,
                source: full.source,
                tags: full.tags,
                body: full.body,
              })
            : "",
        };
      });
      return lib().importLegacy(notes, folder);
    },
    // 20261206 UI-3：知识页内对话——一次性会话回答当前笔记的问题，工具面收窄到只读知识工具，
    // 不写文件；落盘由用户在界面确认后走 knowledge_library_write（带 expectedHash 冲突守卫）。
    knowledge_assistant: async (p: Record<string, unknown>) => {
      requireLibraryAccess("read", p);
      const prompt = typeof p.prompt === "string" ? p.prompt.trim() : "";
      if (!prompt) throw Error("knowledge_assistant_prompt_required: 需要对话内容");
      const history = typeof p.history === "string" ? p.history : undefined;
      return ctx.engine.knowledgeAssistant({
        prompt,
        notePath: opt(p.notePath),
        noteContent: typeof p.noteContent === "string" ? p.noteContent : undefined,
        noteHash: opt(p.noteHash),
        history,
        cwd: opt(p.cwd),
        modelId: opt(p.modelId),
        providerId: opt(p.providerId),
      });
    },
  };

  return { id: "knowledge-library", commands };
}
