import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { MarkdownConfig } from "@openbuddy/markdown";
import { CheckIcon } from "@openbuddy/ui/icon/icons/index";
import { formatDuration } from "@openbuddy/chat-core/tool-summary";
import { formatSummary, type ActivityAction, type ActivityGroup } from "@openbuddy/chat-core/activity-group";
import { detectToolRenderer } from "@openbuddy/chat-core/tool-renderers";
import type { ToolCallView } from "@/features/chat/state/session-store";
import { ChevronGlyph } from "../../../shared/agent-ui/icons";
import type { RevertToolChange } from "../../../shared/agent-ui/ToolCallCard";
import { ActivityStepList } from "./ActivityStepList";
import "./activity.css";

const RUNNING_VERB: Record<ActivityAction, string> = {
  thought: "正在思考",
  read: "正在读取文件",
  edit: "正在编辑文件",
  command: "正在运行命令",
  search: "正在搜索",
  task: "正在委派子任务",
  other: "正在处理",
};

function actionOfLastStep(group: ActivityGroup): ActivityAction {
  const last = group.steps.at(-1);
  if (!last) return "other";
  if (last.kind === "thought") return "thought";
  switch (detectToolRenderer(last.toolCall.kind)) {
    case "read": return "read";
    case "edit": return "edit";
    case "command": return "command";
    case "search": return "search";
    case "task": return "task";
    default: return "other";
  }
}

export interface ActivityLineProps {
  group: ActivityGroup;
  /** The owning turn is still streaming. */
  running: boolean;
  /** Turn stopped by the user: renders 已停止 instead of 已完成. */
  stopped?: boolean;
  /** Duration override, e.g. the turn's elapsed time when this is the only group. */
  elapsedMs?: number;
  /** Initial expanded state (concise mode collapses finished groups). */
  defaultOpen?: boolean;
  cwd?: string;
  onOpenPath?: (path: string, line?: number) => void;
  onOpenTerminal?: (command: string, cwd?: string) => void;
  onShowChanges?: (path: string) => void;
  onRevertChange?: (change: RevertToolChange) => void | Promise<void>;
  markdownConfig?: MarkdownConfig;
  /** Unfold when the in-chat find hit lies inside this group. */
  findHit?: boolean;
  /** Current in-chat find query, forwarded so a hit inside a thinking step unfolds it too. */
  findQuery?: string;
  renderToolExtra?: (tc: ToolCallView) => ReactNode;
  /** §7.7: retry a failed step / ask the model to redo it. */
  onRetryStep?: (tc: ToolCallView) => void;
  depth?: number;
}

/**
 * §7.1 活动行：把一串思考/工具步骤折成一行叙述，点击展开步骤列表。
 * 运行中默认展开最后一步的实时输出；回合结束后 600ms 自动收起，
 * 用户手动展开过的组不再自动收起。
 */
export function ActivityLine({ group, running, stopped, elapsedMs, defaultOpen, cwd, onOpenPath, onOpenTerminal, onShowChanges, onRevertChange, markdownConfig, findHit, findQuery, renderToolExtra, onRetryStep, depth = 0 }: ActivityLineProps) {
  const initial = defaultOpen ?? running;
  const [open, setOpen] = useState(initial);
  const manual = useRef(false);
  const id = `activity-${group.key}`;
  const durationMs = elapsedMs ?? group.durationMs;

  // Concise mode (or another default) can change while mounted; follow it until the user clicks.
  useEffect(() => {
    if (!manual.current) setOpen(defaultOpen ?? running);
  }, [defaultOpen, running]);

  // §7.1: auto-collapse 600ms after the turn finishes, unless the user opened it.
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running && !manual.current) {
      const timer = setTimeout(() => setOpen(false), 600);
      wasRunning.current = running;
      return () => clearTimeout(timer);
    }
    wasRunning.current = running;
  }, [running]);

  useEffect(() => { if (findHit) setOpen(true); }, [findHit]);

  const label = useMemo(() => {
    const took = durationMs !== undefined && durationMs > 0 ? formatDuration(durationMs) : "";
    if (stopped) return `已停止${took ? ` · 用时 ${took}` : ""}`;
    if (group.status === "error") {
      return `完成，${group.failedCount} 步失败${took ? ` · 用时 ${took}` : ""}`;
    }
    if (running && group.status === "running") return RUNNING_VERB[actionOfLastStep(group)];
    return `已完成${took ? ` · 用时 ${took}` : ""}`;
  }, [stopped, group, running, durationMs]);

  const summaryText = formatSummary(group.summary);
  const failedText = group.failedCount > 0 ? `${summaryText ? `${summaryText} · ` : ""}${group.failedCount} 步失败` : summaryText;
  const status = stopped ? "stopped" : group.status;
  const toggle = () => {
    manual.current = true;
    setOpen((value) => !value);
  };

  return (
    <div className={`activityline activityline--${status}${open ? " activityline--open" : ""}`} data-activity-status={status} data-depth={depth}>
      <button
        type="button"
        className="activityline__head"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={failedText || undefined}
        aria-label={failedText ? `${label}（${failedText}）` : label}
      >
        <span className={"activityline__state activityline__state--" + status} aria-hidden>
          {status === "running" ? <span className="activityline__spinner" /> : status === "error" ? <span className="activityline__dot" /> : <CheckIcon size={13} strokeWidth={2.2} />}
        </span>
        <span className="activityline__label">{label}</span>
        {open && summaryText && <span className="activityline__summary">{summaryText}</span>}
        <span className={"activityline__go" + (open ? " activityline__go--open" : "")} aria-hidden><ChevronGlyph open={open} /></span>
      </button>
      {open && (
        <div id={id} className="activityline__body" data-activity-detail={group.key}>
          <ActivityStepList
            steps={group.steps}
            running={running}
            liveKey={running ? group.steps.at(-1)?.key : undefined}
            findQuery={findQuery}
            cwd={cwd}
            onOpenPath={onOpenPath}
            onOpenTerminal={onOpenTerminal}
            onShowChanges={onShowChanges}
            onRevertChange={onRevertChange}
            markdownConfig={markdownConfig}
            renderToolExtra={renderToolExtra}
            onRetryStep={onRetryStep}
            depth={depth}
          />
        </div>
      )}
    </div>
  );
}
