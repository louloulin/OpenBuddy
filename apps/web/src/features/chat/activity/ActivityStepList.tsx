import type { ReactNode } from "react";
import type { MarkdownConfig } from "@openbuddy/markdown";
import type { ActivityStep } from "@openbuddy/chat-core/activity-group";
import { detectToolRenderer } from "@openbuddy/chat-core/tool-renderers";
import type { ToolCallView } from "@/features/chat/state/session-store";
import { ToolCallCard, type RevertToolChange } from "../../../shared/agent-ui/ToolCallCard";
import { ThoughtRow } from "../ThoughtRow";

export interface ActivityStepListProps {
  steps: ActivityStep[];
  /** The turn is still streaming. */
  running: boolean;
  /** Key of the last live step (thought preview / tool tail). */
  liveKey?: string;
  /** Current in-chat find query; a hit inside a step unfolds it. */
  findQuery?: string;
  cwd?: string;
  onOpenPath?: (path: string, line?: number) => void;
  /** §7.6: open a command in the existing terminal panel (when the host has one). */
  onOpenTerminal?: (command: string, cwd?: string) => void;
  /** §7.6: open the right-panel changes view for a path. */
  onShowChanges?: (path: string) => void;
  /** §7.6: revert this change (confirmation happens inside the detail). */
  onRevertChange?: (change: RevertToolChange) => void | Promise<void>;
  markdownConfig?: MarkdownConfig;
  /** Extra row under a tool step (e.g. its pending permission card). */
  renderToolExtra?: (tc: ToolCallView) => ReactNode;
  /** §7.7: retry a failed tool step (read-only tools) or ask the model to redo it. */
  onRetryStep?: (tc: ToolCallView) => void;
  /** Nesting depth for sub-agent activity (max 2). */
  depth?: number;
}

/**
 * §7.1 展开态的步骤列表：每步一行，思考沿用 ThoughtRow，工具沿用
 * ToolCallCard 的就地展开（§7.6）。子 agent 步骤显示标题与状态点，
 * 展开后仍是该工具自己的详情，不打开右栏。
 */
export function ActivityStepList({ steps, running, liveKey, findQuery, cwd, onOpenPath, onOpenTerminal, onShowChanges, onRevertChange, markdownConfig, renderToolExtra, onRetryStep, depth = 0 }: ActivityStepListProps) {
  const query = (findQuery ?? "").toLowerCase();
  return (
    <div className="activitysteps" data-depth={depth}>
      {steps.map((step) => {
        if (step.kind === "thought") {
          const hit = !!query && step.text.toLowerCase().includes(query);
          return (
            <div key={step.key} className="activitystep activitystep--thought" data-step-kind="thought">
              <ThoughtRow text={step.text} live={running && step.key === liveKey} timingKey={step.key} markdownConfig={markdownConfig} findHit={hit} />
            </div>
          );
        }
        const tc = step.toolCall;
        const renderer = detectToolRenderer(tc.kind);
        const readOnly = renderer === "read" || renderer === "search";
        const retryFooter = tc.status === "failed" && onRetryStep ? (
          <button type="button" className="activitystep__retry" onClick={() => onRetryStep(tc)}>
            {readOnly ? "重试此步" : "让 AI 重新处理"}
          </button>
        ) : undefined;
        return (
          <div key={step.key} className="activitystep activitystep--tool" data-step-kind="tool" data-step-tool={tc.kind}>
            <ToolCallCard
              tc={tc}
              cwd={cwd}
              onOpenPath={onOpenPath}
              onOpenTerminal={onOpenTerminal}
              onShowChanges={onShowChanges}
              onRevertChange={onRevertChange}
              stopped={tc.status === "in_progress" && !running}
              liveLineCount={6}
              footer={retryFooter}
              labelOverride={tc.kind === "ob_render_ui" && tc.status === "failed" ? "修正卡片格式" : undefined}
            />
            {renderToolExtra?.(tc)}
          </div>
        );
      })}
    </div>
  );
}
