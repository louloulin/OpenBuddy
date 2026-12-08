import { useEffect, useMemo, useRef, useState } from "react";
import { knowledgeAssistant } from "@openbuddy/client/agent-client";
import { Markdown } from "@openbuddy/markdown";
import { useTheme } from "@openbuddy/ui/ThemeProvider";
import { friendlyError } from "@openbuddy/chat-core/error-format";
import { Check, MessageSquareText, Send, Sparkles } from "@/shared/icons/lucide";
// 跨 feature 引用走 chat 的公开出口（§5.2 feature boundary）。
import { useSessionStore, useQuickQaStore } from "@/features/chat";

/**
 * 知识页内对话（20261206 UI-3）。
 *
 * 右侧栏的对话标签：与当前笔记对话。回答来自一次性的隐藏会话（工具面收窄到只读知识工具
 * `ob_knowledge`），因此它只能检索 / 读取知识库，**不能写文件**——改写要用户在下面点
 * 「应用到当前笔记」，由 `KnowledgeWorkspace` 走带 `expectedHash` 的写命令落盘。
 *
 * 约定：让模型改写时，它会把**完整的新正文**放进单个 ```markdown 代码块；本组件据此提取内容，
 * 不会把聊天的客套话写进笔记。
 */
export interface KnowledgeChatPanelProps {
  /** 当前笔记相对库根的路径（没有打开笔记时为 null）。 */
  notePath: string | null;
  /** 编辑器里当前的正文（可能含未保存编辑）。 */
  noteContent: string;
  /** 当前笔记的内容哈希（冲突守卫用）。 */
  noteHash?: string;
  modelId?: string;
  /** 用户点「应用到当前笔记」：由父组件做确认 + 带哈希写回。 */
  onApply: (content: string) => void;
  onToast?: (message: string) => void;
}

interface Message {
  role: "user" | "assistant";
  text: string;
}

/** 快捷指令：点一下就把这句发给助手。 */
const QUICK_PROMPTS = ["总结这篇笔记的要点", "润色改写这篇笔记", "补充还缺哪些关键信息", "找出相关的其它笔记"];

/** 从回答里取最后一个 ```markdown 代码块作为可应用的改写；没有就返回 null。 */
export function extractRewrite(text: string): string | null {
  const blocks = [...text.matchAll(/```(?:markdown|md)?\s*\n([\s\S]*?)```/gi)];
  if (!blocks.length) return null;
  const body = blocks[blocks.length - 1][1].trim();
  return body || null;
}

/** 把历史消息拼成一段纯文本，随请求带给一次性会话（不落盘）。 */
function formatHistory(messages: Message[]): string {
  return messages
    .slice(-8)
    .map((m) => `${m.role === "user" ? "用户" : "助手"}：${m.text.trim()}`)
    .join("\n");
}

export function KnowledgeChatPanel({ notePath, noteContent, noteHash, modelId, onApply, onToast }: KnowledgeChatPanelProps) {
  const { theme } = useTheme();
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [pendingSession, setPendingSession] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const committed = useRef<Set<string>>(new Set());

  const transcript = useSessionStore((state) => (pendingSession ? state.transcripts[pendingSession] : undefined));
  const liveText = useMemo(() => {
    const parts = transcript?.messages ?? [];
    return parts
      .filter((message) => message.role === "assistant")
      .flatMap((message) => message.parts)
      .map((part) => (part.kind === "text" ? part.text : ""))
      .join("\n\n")
      .trim();
  }, [transcript]);
  const busy = sending || pendingSession !== null || (transcript?.busy ?? false);

  // 会话空闲且已有正文时，把这段回答固化进消息列表，释放一次性会话。
  useEffect(() => {
    if (!pendingSession || transcript?.busy || !liveText) return;
    if (committed.current.has(pendingSession)) return;
    committed.current.add(pendingSession);
    setMessages((prev) => [...prev, { role: "assistant", text: liveText }]);
    setPendingSession(null);
  }, [pendingSession, transcript?.busy, liveText]);

  // 切到另一篇笔记时清空对话（每篇笔记一个干净的上下文）。
  useEffect(() => {
    setMessages([]);
    setPendingSession(null);
    setError("");
    committed.current.clear();
  }, [notePath]);

  const ask = async (promptText: string) => {
    const text = promptText.trim();
    if (!text || busy) return;
    if (!notePath) {
      onToast?.("先打开一篇笔记再对话");
      return;
    }
    setSending(true);
    setError("");
    const history = formatHistory(messages);
    setMessages((prev) => [...prev, { role: "user", text }]);
    setInput("");
    try {
      const result = await knowledgeAssistant({
        prompt: text,
        notePath,
        noteContent,
        ...(noteHash ? { noteHash } : {}),
        ...(history ? { history } : {}),
        ...(modelId ? { modelId } : {}),
      });
      // 一次性会话不是任务：渲染层据此忽略它的侧栏 / 完成事件。
      useQuickQaStore.getState().mark(result.sessionId);
      setPendingSession(result.sessionId);
    } catch (e) {
      setError(friendlyError(e));
      onToast?.(`知识助手不可用：${friendlyError(e)}`);
    } finally {
      setSending(false);
    }
  };

  // 可应用的改写：取最近一条完成的助手回答里的代码块。
  const latestAnswer = liveText || [...messages].reverse().find((m) => m.role === "assistant")?.text || "";
  const rewrite = !busy ? extractRewrite(latestAnswer) : null;

  if (!notePath) {
    return (
      <div className="kbw-chat kbw-chat--empty" role="region" aria-label="知识助手">
        <div className="kbw-chat__empty-icon" aria-hidden="true">
          <MessageSquareText size={20} strokeWidth={1.6} />
        </div>
        <div className="kbw-chat__empty-title">打开一篇笔记后可与助手对话</div>
        <div className="kbw-chat__empty-desc">
          助手只使用知识检索工具，能查库、读笔记；改写要你确认后才会写回当前笔记。
        </div>
      </div>
    );
  }

  return (
    <div className="kbw-chat" role="region" aria-label="知识助手">
      <header className="kbw-chat__head">
        <span className="kbw-chat__title">
          <Sparkles size={13} strokeWidth={1.8} aria-hidden="true" />
          知识助手
        </span>
        <span className="kbw-chat__badge" title="此对话的工具面只有只读知识工具 ob_knowledge">
          仅知识检索
        </span>
      </header>

      <div className="kbw-chat__body">
        {messages.length === 0 && !pendingSession && !error ? (
          <div className="kbw-chat__intro">
            <p className="kbw-chat__intro-text">关于这篇笔记问点什么，或让助手改写它。</p>
            <div className="kbw-chat__chips">
              {QUICK_PROMPTS.map((prompt) => (
                <button key={prompt} type="button" className="kbw-chat__chip" onClick={() => void ask(prompt)}>
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <ul className="kbw-chat__messages">
            {messages.map((message, index) =>
              message.role === "user" ? (
                <li key={index} className="kbw-chat__msg kbw-chat__msg--user">
                  <div className="kbw-chat__bubble kbw-chat__bubble--user">{message.text}</div>
                </li>
              ) : (
                <li key={index} className="kbw-chat__msg kbw-chat__msg--assistant">
                  <div className="kbw-chat__bubble kbw-chat__bubble--assistant">
                    <Markdown complete theme={theme}>
                      {message.text}
                    </Markdown>
                  </div>
                </li>
              ),
            )}
            {pendingSession && (
              <li className="kbw-chat__msg kbw-chat__msg--assistant">
                <div className="kbw-chat__bubble kbw-chat__bubble--assistant">
                  {liveText ? (
                    <Markdown complete theme={theme}>
                      {liveText}
                    </Markdown>
                  ) : (
                    <span className="kbw-chat__status" role="status">
                      正在查阅笔记…
                    </span>
                  )}
                </div>
              </li>
            )}
          </ul>
        )}
        {error && (
          <p className="kbw-chat__error" role="alert">
            {error}
          </p>
        )}
      </div>

      {rewrite && (
        <div className="kbw-chat__apply">
          <span className="kbw-chat__apply-text">
            <Check size={13} strokeWidth={2} aria-hidden="true" />
            助手给出了改写后的正文
          </span>
          <button type="button" className="kbw-chat__apply-btn" onClick={() => onApply(rewrite)}>
            应用到当前笔记
          </button>
        </div>
      )}

      <div className="kbw-chat__composer">
        <textarea
          ref={inputRef}
          className="kbw-chat__input"
          value={input}
          rows={2}
          placeholder="问这篇笔记，或让助手改写…"
          aria-label="对知识助手提问"
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void ask(input);
            }
          }}
        />
        <button
          type="button"
          className="kbw-chat__send"
          onClick={() => void ask(input)}
          disabled={busy || !input.trim()}
          aria-label="发送"
        >
          <Send size={15} strokeWidth={1.9} />
        </button>
      </div>
      <p className="kbw-chat__hint">改写只在你点「应用」后写入；对话本身不会改动文件。</p>
    </div>
  );
}
