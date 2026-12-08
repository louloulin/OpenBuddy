import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { EngineContext } from "../engine-context.js";
import { KNOWLEDGE_READ_TOOL } from "../builtin/knowledge-use.js";

/**
 * 知识页内对话（20261206 UI-3）。
 *
 * 用户在知识库里与当前笔记对话：这是一次**一次性、隐藏**的会话（和快速问答一样
 * `SessionManager.inMemory`，不落盘、不进侧栏、不发完成通知），但和快速问答不同的是：
 *
 * - **工具面收窄到知识相关**：只保留只读知识工具 `ob_knowledge`（检索 / 读取 / 资料舱证据）。
 *   其余内建、扩展、MCP 工具全部关掉——这个对话只为当前笔记服务，不会去动工作区。
 * - **不改写文件**：这里没有 `ob_knowledge_propose`（也不给任何写工具），模型只回答问题或给出
 *   完整的新正文；真正落盘由用户在界面点「应用」后经 `knowledge_library_write` 完成，
 *   带 `expectedHash` 冲突守卫，等价于用户手工编辑。模型没有绕过用户直接写 `.md` 的路径。
 *
 * 会话上下文（当前笔记内容 / 哈希 / 对话历史 / 改写输出协议）在 `buildKnowledgeAssistantPrompt`
 * 里拼装，纯函数，便于测试。
 */
export interface KnowledgeAssistantOptions {
  /** 用户这次说的话。 */
  prompt: string;
  /** 当前笔记相对库根的路径（没有打开笔记时缺省）。 */
  notePath?: string;
  /** 当前笔记正文（用户看到的草稿，可能含未保存编辑）。 */
  noteContent?: string;
  /** 笔记内容哈希：模型据此判断上下文，落盘时的冲突守卫由写命令负责。 */
  noteHash?: string;
  /** 到目前为止的对话历史（已格式化的纯文本，只作上下文，不落盘）。 */
  history?: string;
  cwd?: string;
  modelId?: string;
  providerId?: string;
}

/** 上下文里最多保留的历史字符数，避免把一次性会话撑爆。 */
const MAX_HISTORY_CHARS = 12_000;
/** 当前笔记正文注入上限。 */
const MAX_NOTE_CHARS = 120_000;

/**
 * 拼装知识助手的一次性会话提示词。
 *
 * 关键约定：让用户「改写 / 润色 / 补充」时，模型只输出**完整的新正文**，放在单个
 * ```` ```markdown ```` 代码块里，不附带解释——界面据此提取内容给「应用」按钮，避免把聊天的
 * 客套话写进笔记。
 */
export function buildKnowledgeAssistantPrompt(options: KnowledgeAssistantOptions): string {
  const lines: string[] = [
    "你是「知识库助手」，只服务用户当前打开的这篇知识笔记。",
    "",
    "规则：",
    "1. 只使用知识检索工具 ob_knowledge 查找 / 读取知识库里的笔记作为依据；不要臆造内容。",
    "2. 你**不能**直接修改文件，也不要声称已经改好。任何落盘都由用户在界面确认后完成。",
    "3. 当用户要求改写、润色、补充或重写这篇笔记时：输出**完整的新笔记正文**，放在单个 ```markdown 代码块中，不要写解释、不要只给片段。界面会据此给出「应用到当前笔记」。",
    "4. 当用户只是提问 / 讨论时：正常、简洁地回答，不必输出代码块。",
    "5. 引用知识库里的其它笔记时给出笔记路径。",
  ];

  if (options.notePath) {
    lines.push("", `当前笔记路径：${options.notePath}`);
    if (options.noteHash) lines.push(`当前笔记哈希：${options.noteHash}`);
    const body = (options.noteContent ?? "").slice(0, MAX_NOTE_CHARS);
    lines.push("", "当前笔记正文：", "<<<NOTE", body, "NOTE>>>");
  } else {
    lines.push("", "当前没有打开任何笔记；如果用户要改写，请说明需要先打开一篇笔记。");
  }

  const history = (options.history ?? "").trim();
  if (history) {
    lines.push("", "此前的对话（仅供参考）：", history.slice(-MAX_HISTORY_CHARS));
  }

  lines.push("", "用户这次说：", options.prompt.trim());
  return lines.join("\n");
}

/** 当前会话里「知识相关」的工具白名单：只读知识工具。 */
export const KNOWLEDGE_ASSISTANT_TOOLS = [KNOWLEDGE_READ_TOOL] as const;

/**
 * 打开一次性知识助手会话并把工具收窄到 `KNOWLEDGE_ASSISTANT_TOOLS`，然后发送。
 *
 * 返回 `sessionId`：渲染层像快速问答一样跟随 `agent://event` 读取这段回答。
 */
export async function knowledgeAssistant(
  engine: EngineContext,
  options: KnowledgeAssistantOptions,
): Promise<{ sessionId: string }> {
  const cwd = await engine.validCwd(options.cwd || engine.inbox);
  const slot = await engine.open(
    SessionManager.inMemory(cwd),
    options.modelId,
    options.providerId,
    undefined,
    undefined,
    // 一次性会话不是任务：不进侧栏，也不进「运行中」。
    true,
  );
  // 工具面收窄：只留当前会话里确实注册了的只读知识工具；其余全部关掉。
  const available = new Set(slot.session.getActiveToolNames());
  const narrowed = KNOWLEDGE_ASSISTANT_TOOLS.filter((name) => available.has(name));
  slot.session.setActiveToolsByName(narrowed);

  const text = buildKnowledgeAssistantPrompt(options);
  void engine.send(slot.id, text).catch((error) => {
    engine.emit("agent://error", { sessionId: slot.id, message: error instanceof Error ? error.message : String(error) });
  });
  return { sessionId: slot.id };
}
