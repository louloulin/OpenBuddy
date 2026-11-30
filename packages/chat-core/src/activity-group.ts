/**
 * §7.1 活动组模型 —— 把一个助手回合里、两段正文之间连续出现的
 * 思考 / 工具调用 / 子 agent 调用合并成一个「活动组」。
 *
 * 纯函数，便于单测；UI 由 `features/chat/activity/ActivityLine` 渲染。
 */
import type { MessagePart, ToolCallView } from "./transcript";
import { detectToolRenderer, type ToolRenderer } from "./tool-renderers";
import { formatDuration } from "./tool-summary";

/** 活动组的输入：一个回合的有序 part，key 用于 React 列表。 */
export interface ActivityInput {
  part: MessagePart;
  key: string;
}

/** 组内的一步：思考或工具调用。 */
export type ActivityStep =
  | { kind: "thought"; key: string; text: string; durationMs?: number }
  | { kind: "tool"; key: string; toolCall: ToolCallView; durationMs?: number };

/** 摘要里的动作分类。 */
export type ActivityAction = "thought" | "read" | "edit" | "command" | "search" | "task" | "other";

export interface SummaryItem {
  action: ActivityAction;
  count: number;
  /** 可直接展示的短语，如「读取 3 个文件」。 */
  text: string;
}

export interface ActivityGroup {
  kind: "activity";
  key: string;
  steps: ActivityStep[];
  status: "running" | "done" | "error";
  /** 组内步骤耗时之和（毫秒）。 */
  durationMs: number;
  summary: SummaryItem[];
  /** 失败步骤数（工具 status = failed）。 */
  failedCount: number;
}

export interface TextSegment {
  kind: "text";
  key: string;
  text: string;
}

export type ActivitySegment = TextSegment | ActivityGroup;

const RENDERER_ACTION: Record<ToolRenderer, ActivityAction> = {
  command: "command",
  edit: "edit",
  read: "read",
  search: "search",
  task: "task",
  "defer-execute": "other",
  "send-message": "other",
  "image-gen": "other",
  visualizer: "other",
  "team-create": "other",
  "team-delete": "other",
  "team-status": "other",
  "agent-mail": "other",
  specialist: "other",
  default: "other",
  unknown: "other",
};

function actionOfStep(step: ActivityStep): ActivityAction {
  return step.kind === "thought" ? "thought" : RENDERER_ACTION[detectToolRenderer(step.toolCall.kind)];
}

function summaryText(action: ActivityAction, count: number, thoughtMs: number): string {
  switch (action) {
    case "thought":
      return thoughtMs >= 1000 ? `思考 ${formatDuration(thoughtMs)}` : `思考 ${count} 次`;
    case "read":
      return `读取 ${count} 个文件`;
    case "edit":
      return `编辑 ${count} 个文件`;
    case "command":
      return `运行 ${count} 条命令`;
    case "search":
      return `搜索 ${count} 次`;
    case "task":
      return `委派 ${count} 个子任务`;
    default:
      return `调用 ${count} 个工具`;
  }
}

function summarize(steps: ActivityStep[]): SummaryItem[] {
  const order: ActivityAction[] = [];
  const counts = new Map<ActivityAction, number>();
  let thoughtMs = 0;
  for (const step of steps) {
    const action = actionOfStep(step);
    if (!counts.has(action)) {
      counts.set(action, 0);
      order.push(action);
    }
    counts.set(action, (counts.get(action) ?? 0) + 1);
    if (step.kind === "thought") thoughtMs += step.durationMs ?? 0;
  }
  return order.map((action) => {
    const count = counts.get(action) ?? 0;
    return { action, count, text: summaryText(action, count, thoughtMs) };
  });
}

/** 摘要拼成一行：「思考 12s · 读取 3 个文件 · 运行 1 条命令」。 */
export function formatSummary(summary: SummaryItem[]): string {
  return summary.map((item) => item.text).join(" · ");
}

function buildGroup(steps: ActivityStep[], key: string): ActivityGroup {
  let durationMs = 0;
  let failedCount = 0;
  let running = false;
  for (const step of steps) {
    durationMs += step.durationMs ?? 0;
    if (step.kind === "tool") {
      if (step.toolCall.status === "failed") failedCount += 1;
      else if (step.toolCall.status === "in_progress") running = true;
    }
  }
  const status: ActivityGroup["status"] = failedCount > 0 ? "error" : running ? "running" : "done";
  return { kind: "activity", key, steps, status, durationMs, summary: summarize(steps), failedCount };
}

/**
 * 把一个回合的有序 parts 切成正文段与活动组。
 * 正文（text）永远打断分组；决策卡 / AI2UI 卡 / 产物卡不是 MessagePart，
 * 由调用方单独成块，因此天然不会进入活动组。
 */
export function groupActivity(items: ActivityInput[]): ActivitySegment[] {
  const out: ActivitySegment[] = [];
  let steps: ActivityStep[] = [];

  const flush = () => {
    if (steps.length === 0) return;
    out.push(buildGroup(steps, `g:${steps[0].key}`));
    steps = [];
  };

  for (const { part, key } of items) {
    if (part.kind === "text") {
      flush();
      out.push({ kind: "text", key, text: part.text });
    } else if (part.kind === "thought") {
      steps.push({ kind: "thought", key, text: part.text });
    } else if (part.kind === "tool_call") {
      steps.push({ kind: "tool", key, toolCall: part.toolCall, durationMs: part.toolCall.durationMs });
    } else {
      // AI2UI actions only appear on user messages; keep them out of activity steps.
      flush();
      out.push({ kind: "text", key, text: part.text });
    }
  }
  flush();
  return out;
}

/** 便捷入口：直接按数组下标生成 key。 */
export function groupParts(parts: MessagePart[]): ActivitySegment[] {
  return groupActivity(parts.map((part, index) => ({ part, key: `p${part.contentIndex ?? index}` })));
}
