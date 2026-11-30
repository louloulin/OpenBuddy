import { formatDuration } from "@openbuddy/chat-core/tool-summary";
import { detectToolRenderer } from "@openbuddy/chat-core/tool-renderers";
import "./streaming-status.css";

/** §7.2 流式阶段（动词表 ≤ 12 条）。 */
export type StreamingPhase =
  | "preparing"
  | "thinking"
  | "reading"
  | "editing"
  | "command"
  | "searching"
  | "delegating"
  | "answering"
  | "awaiting"
  | "retrying"
  | "compacting"
  | "working";

const VERBS: Record<StreamingPhase, string> = {
  preparing: "准备",
  thinking: "思考",
  reading: "读取文件",
  editing: "编辑文件",
  command: "运行命令",
  searching: "搜索",
  delegating: "委派子任务",
  answering: "回答",
  awaiting: "等待你确认",
  retrying: "重试",
  compacting: "压缩上下文",
  working: "处理",
};

/** 阶段 → 动词；未知阶段回退到「处理」。 */
export function streamingVerb(phase: StreamingPhase): string {
  return VERBS[phase] ?? VERBS.working;
}

/** 工具 kind → 阶段（复用 tool-renderers 的分类，未知回退「处理」）。 */
export function phaseForTool(kind: string): StreamingPhase {
  switch (detectToolRenderer(kind)) {
    case "read": return "reading";
    case "edit": return "editing";
    case "command": return "command";
    case "search": return "searching";
    case "task": return "delegating";
    default: return "working";
  }
}

export interface StreamingStatusProps {
  phase: StreamingPhase;
  elapsedMs?: number;
  /** Tokens produced so far; hidden when absent or zero. */
  tokens?: number;
  /** Shimmer the verb while the model is actively producing output. */
  shining?: boolean;
}

/** 「正在{动词} · {已用时} · {tokens}」；缺 tokens 时只显示时间。 */
export function StreamingStatus({ phase, elapsedMs, tokens, shining = true }: StreamingStatusProps) {
  const time = elapsedMs !== undefined && elapsedMs >= 1000 ? formatDuration(elapsedMs) : "";
  const tokenText = tokens !== undefined && tokens > 0 ? `${tokens} tokens` : "";
  return (
    <span className="streaming-status" role="status" data-phase={phase} aria-live="polite" aria-atomic="true">
      <span className={"streaming-status__text" + (shining ? " ob-shining-text" : "")}>正在{streamingVerb(phase)}</span>
      {time && <span className="streaming-status__extra"> · {time}</span>}
      {tokenText && <span className="streaming-status__extra streaming-status__tokens"> · {tokenText}</span>}
    </span>
  );
}
