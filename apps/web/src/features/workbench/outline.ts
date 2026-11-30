import type { ChatMessage } from "@openbuddy/chat-core/transcript";

/**
 * 大纲与回合摘要 (20261128-ui §10.6)。
 *
 * 右侧面板的大纲 tab 需要两样东西：用户提问列表（长对话导航）和活动组
 * （每轮的状态点 + 工具步骤数）。两者都从会话消息里派生，避免让 ChatView
 * 额外维护一份结构。chat-turn 仍在改 TurnView/ChatView，这里只读消息。
 */
export type OutlineStatus = "running" | "done" | "error";

export interface TurnSummary {
  /** Stable key: `turn:<用户消息 id>`。 */
  key: string;
  /** 用户提问的截断文本（无文字时为“第 N 轮”）。 */
  question: string;
  userMessageId?: string;
  assistantMessageId?: string;
  /** 本轮所有工具调用的 id（用于把产物归到回合）。 */
  toolCallIds: string[];
  toolCount: number;
  status: OutlineStatus;
}

export interface OutlineItem {
  id: string;
  kind: "question" | "turn";
  title: string;
  detail: string;
  status: OutlineStatus;
  /** 跳转目标：提问跳到用户消息，活动组跳到该轮首条助手消息。 */
  messageId: string;
}

export interface Outline {
  questions: OutlineItem[];
  turns: OutlineItem[];
}

function textOf(message: ChatMessage): string {
  return message.parts
    .filter((part): part is { kind: "text"; text: string } => part.kind === "text")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

function preview(text: string, max = 48): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  return collapsed.length > max ? `${collapsed.slice(0, max)}…` : collapsed;
}

function statusOf(message: ChatMessage): OutlineStatus {
  if (!message.complete) return "running";
  if (message.meta?.stopReason === "error" || message.meta?.errorMessage) return "error";
  return "done";
}

/** 把消息按用户提问切分成回合；没有用户消息的助手消息单独成一轮。 */
export function buildTurns(messages: ChatMessage[]): TurnSummary[] {
  const turns: TurnSummary[] = [];
  let current: TurnSummary | null = null;
  for (const message of messages) {
    if (message.role === "notice") continue;
    if (message.role === "user") {
      current = {
        key: `turn:${message.id}`,
        question: preview(textOf(message)),
        userMessageId: message.id,
        toolCallIds: [],
        toolCount: 0,
        status: "running",
      };
      turns.push(current);
      continue;
    }
    // assistant
    if (!current) {
      current = {
        key: `turn:${message.id}`,
        question: "",
        assistantMessageId: message.id,
        toolCallIds: [],
        toolCount: 0,
        status: "running",
      };
      turns.push(current);
    } else if (!current.assistantMessageId) {
      current.assistantMessageId = message.id;
    }
    for (const part of message.parts) {
      if (part.kind === "tool_call") {
        current.toolCallIds.push(part.toolCall.toolCallId);
        current.toolCount += 1;
      }
    }
    current.status = statusOf(message);
  }
  return turns;
}

/** 大纲：顶部提问导航 + 活动组列表。 */
export function buildOutline(messages: ChatMessage[]): Outline {
  const turns = buildTurns(messages);
  const questions: OutlineItem[] = turns.map((turn, index) => ({
    id: `q:${turn.key}`,
    kind: "question",
    title: turn.question || `第 ${index + 1} 轮`,
    detail: "",
    status: turn.status,
    messageId: turn.userMessageId ?? turn.assistantMessageId ?? turn.key,
  }));
  const groups: OutlineItem[] = turns.map((turn, index) => ({
    id: `t:${turn.key}`,
    kind: "turn",
    title: turn.question || `第 ${index + 1} 轮`,
    detail: turn.toolCount ? `${turn.toolCount} 个步骤` : "无工具调用",
    status: turn.status,
    messageId: turn.assistantMessageId ?? turn.userMessageId ?? turn.key,
  }));
  return { questions, turns: groups };
}
