// Obsidian 式知识库 (20261206 KB-6)：用户自选目录是唯一真相源，路径即笔记身份。
import type {
  KnowledgeBacklink,
  KnowledgeConflict,
  KnowledgeDocument,
  KnowledgeLibraryStatus,
  KnowledgeTreeNode,
  KnowledgeWriteResult,
} from "@openbuddy/protocol/knowledge-library";
import { invoke } from "../ipc";

export type {
  KnowledgeBacklink,
  KnowledgeConflict,
  KnowledgeDocument,
  KnowledgeLibraryStatus,
  KnowledgeTreeNode,
  KnowledgeWriteResult,
};

/** 库状态 + 挂载 id。 */
export interface KnowledgeLibraryState extends KnowledgeLibraryStatus {
  /** 库根目录在 KB-3 里的挂载 id（未挂载为 undefined）。 */
  mounted?: string;
}

/** 库状态。 */
export async function knowledgeLibraryStatus(): Promise<KnowledgeLibraryState> {
  return invoke<KnowledgeLibraryState>("knowledge_library_status");
}

/** 选择 / 切换库根目录（用户自选文件夹）。 */
export async function knowledgeLibrarySetRoot(path: string): Promise<KnowledgeLibraryState> {
  return invoke<KnowledgeLibraryState>("knowledge_library_set_root", { path });
}

/** 取消选择（不删除用户文件）。 */
export async function knowledgeLibraryClearRoot(): Promise<KnowledgeLibraryState> {
  return invoke<KnowledgeLibraryState>("knowledge_library_clear_root");
}

/** 文件树（目录 + 笔记）。 */
export async function knowledgeLibraryTree(): Promise<KnowledgeTreeNode[]> {
  return invoke<KnowledgeTreeNode[]>("knowledge_library_tree");
}

/** 读一篇笔记（含 front matter / 链接 / 大纲）。 */
export async function knowledgeLibraryRead(path: string): Promise<KnowledgeDocument> {
  return invoke<KnowledgeDocument>("knowledge_library_read", { path });
}

/**
 * 写一篇笔记。
 *
 * `expectedHash` 是编辑时读到的哈希：磁盘内容变了会返回 `conflict` 而不是覆盖。
 */
export async function knowledgeLibraryWrite(
  path: string,
  content: string,
  expectedHash?: string,
): Promise<KnowledgeWriteResult> {
  return invoke<KnowledgeWriteResult>("knowledge_library_write", { path, content, expectedHash });
}

/** 新建笔记。 */
export async function knowledgeLibraryCreate(path: string, content?: string): Promise<KnowledgeWriteResult> {
  return invoke<KnowledgeWriteResult>("knowledge_library_create", { path, content });
}

/** 删除笔记。 */
export async function knowledgeLibraryRemove(path: string): Promise<boolean> {
  return invoke<boolean>("knowledge_library_remove", { path });
}

/** 重命名 / 移动笔记。 */
export async function knowledgeLibraryMove(from: string, to: string): Promise<KnowledgeWriteResult> {
  return invoke<KnowledgeWriteResult>("knowledge_library_move", { from, to });
}

/** 反向链接。 */
export async function knowledgeLibraryBacklinks(path: string): Promise<KnowledgeBacklink[]> {
  return invoke<KnowledgeBacklink[]>("knowledge_library_backlinks", { path });
}

/** 出链（含解析结果）。 */
export async function knowledgeLibraryOutgoing(
  path: string,
): Promise<Array<{ target: string; raw: string; line: number; resolved?: string }>> {
  return invoke<Array<{ target: string; raw: string; line: number; resolved?: string }>>(
    "knowledge_library_outgoing",
    { path },
  );
}

/** 库内搜索。 */
export async function knowledgeLibrarySearch(
  query: string,
  limit?: number,
): Promise<Array<{ path: string; title: string; snippet: string; score: number; headingPath?: string; tags?: string[] }>> {
  return invoke("knowledge_library_search", { query, limit });
}

/** 把旧的应用内隐藏笔记库导入当前库。 */
export async function knowledgeLibraryImportLegacy(folder?: string): Promise<{
  imported: string[];
  skipped: string[];
  folder: string;
}> {
  return invoke("knowledge_library_import_legacy", folder ? { folder } : {});
}

/** 知识页内对话 (UI-3)：一次性会话回答当前笔记的问题，工具面收窄到只读知识工具。 */
export async function knowledgeAssistant(options: {
  prompt: string;
  notePath?: string;
  noteContent?: string;
  noteHash?: string;
  /** 已格式化的历史对话纯文本。 */
  history?: string;
  cwd?: string;
  modelId?: string;
  providerId?: string;
}): Promise<{ sessionId: string }> {
  return invoke<{ sessionId: string }>("knowledge_assistant", {
    prompt: options.prompt,
    ...(options.notePath ? { notePath: options.notePath } : {}),
    ...(options.noteContent ? { noteContent: options.noteContent } : {}),
    ...(options.noteHash ? { noteHash: options.noteHash } : {}),
    ...(options.history ? { history: options.history } : {}),
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(options.modelId ? { modelId: options.modelId } : {}),
    ...(options.providerId ? { providerId: options.providerId } : {}),
  });
}
