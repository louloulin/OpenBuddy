/**
 * §11 长会话导航：对话区的滚动/定位入口。命令面板的「回到对话顶部」与右侧「大纲」
 * （§10.6，markdown-code）应复用这里的同一组函数，避免两套实现。
 *
 * 依赖 ChatView 既有的滚动容器 `.chatview__scroll` 与消息节点 `[data-msg-ids]`，
 * 因此不需要改动 ChatView 本身，也就不会与并行改动冲突。
 */
import { preferredScrollBehavior } from "@/shared/lib/reduced-motion";

const CHAT_SCROLL_SELECTOR = ".chatview__scroll";

function chatScrollEl(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  return document.querySelector<HTMLElement>(CHAT_SCROLL_SELECTOR);
}

function cssEscape(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return value.replace(/["\\]/g, "\\$&");
}

/** 回到对话顶部；返回是否找到了可滚动的对话区。减少动态效果时瞬时跳转。 */
export function scrollChatToTop(behavior: ScrollBehavior = preferredScrollBehavior()): boolean {
  const el = chatScrollEl();
  if (!el) return false;
  if (typeof el.scrollTo === "function") el.scrollTo({ top: 0, behavior });
  else el.scrollTop = 0;
  return true;
}

/** 滚动到某条消息（回合）所在位置；返回是否找到。减少动态效果时瞬时跳转。 */
export function scrollChatToMessage(messageId: string, behavior: ScrollBehavior = preferredScrollBehavior()): boolean {
  if (typeof document === "undefined" || !messageId) return false;
  const el = document.querySelector<HTMLElement>(`[data-msg-ids~="${cssEscape(messageId)}"]`);
  if (!el) return false;
  const container = chatScrollEl();
  const top = el.getBoundingClientRect().top;
  if (container) {
    const base = container.getBoundingClientRect().top;
    const offset = container.scrollTop + (top - base);
    if (typeof container.scrollTo === "function") container.scrollTo({ top: offset, behavior });
    else container.scrollTop = offset;
  } else if (typeof el.scrollIntoView === "function") {
    el.scrollIntoView({ behavior, block: "start" });
  }
  return true;
}
