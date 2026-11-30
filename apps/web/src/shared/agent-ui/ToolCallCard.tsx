import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import type { ToolCallView } from "@/features/chat/state/session-store";
import type { DiffContent, CommandOutputContent, ImageToolContent } from "@openbuddy/protocol/dto";
import { checkCommandRisk, riskLabel } from "@openbuddy/chat-core/command-risk";
import { computeUnifiedDiff, hunksToUnifiedLines, type DiffLine } from "@openbuddy/chat-core/unified-diff";
import {
  CheckIcon,
  EditToolIcon,
  FolderToolIcon,
  McpIcon,
  SearchToolIcon,
  TaskListIcon,
  TerminalToolIcon,
  ToolDefaultIcon,
  ViewedToolIcon,
} from "@openbuddy/ui/icon/icons/index";
import { diffStats, formatDuration, toolDiff, toolLabel, toolOutput, toolSubject } from "@openbuddy/chat-core/tool-summary";
import { todoCallSummary } from "@openbuddy/chat-core/plan-utils";
import { exportTextFile, saveFileDialog } from "@openbuddy/client/agent-client";
import { ChevronGlyph } from "./icons";
import {
  CopyButton,
  FoldableDiff,
  FullscreenDialog,
  JsonView,
  SearchHitList,
  ToolImageGrid,
  parseSearchHits,
  restoreFocus,
  tryParseJson,
} from "./tool-detail-extras";
import "./tool-detail-extras.css";

export interface RevertToolChange {
  path?: string;
  toolCallId: string;
  toolName: string;
}

type ToolCallCardProps = {
  tc: ToolCallView;
  /** Workspace used to shorten paths. */
  cwd?: string;
  /** Open a file referenced by the detail (diff path / search hit, optionally a line). */
  onOpenPath?: (path: string, line?: number) => void;
  /** The turn ended (stopped by the user) before this call finished. */
  stopped?: boolean;
  /** Lines of live output shown while collapsed (default 3; activity rows use 6). */
  liveLineCount?: number;
  /** Extra actions at the bottom of the expanded detail (e.g. retry this step, §7.7). */
  footer?: ReactNode;
  /** Override the tool label (e.g. a failed ob_render_ui shows 修正卡片格式). */
  labelOverride?: string;
  /** §7.6: show this command in the existing terminal panel (never re-runs it). */
  onOpenTerminal?: (command: string, cwd?: string) => void;
  /** §7.6: open the right-side changes view for a path. */
  onShowChanges?: (path: string) => void;
  /** §7.6: revert this change (confirmation happens in the detail). */
  onRevertChange?: (change: RevertToolChange) => void | Promise<void>;
};

/**
 * §7.6: which tool rows are expanded, kept per tool call id outside React so a
 * row that re-mounts (turn re-render, session switch back) keeps its state.
 */
const expandedTools = new Set<string>();
const expandListeners = new Set<() => void>();
export function setToolExpanded(id: string, open: boolean) {
  if (open === expandedTools.has(id)) return;
  if (open) expandedTools.add(id); else expandedTools.delete(id);
  expandListeners.forEach((fn) => fn());
}
function useToolExpanded(id: string): boolean {
  const [open, setOpen] = useState(() => expandedTools.has(id));
  useEffect(() => {
    const sync = () => setOpen(expandedTools.has(id));
    sync();
    expandListeners.add(sync);
    return () => { expandListeners.delete(sync); };
  }, [id]);
  return open;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

function ToolIcon({ name }: { name: string }) {
  if (name === "bash" || name === "powershell") return <TerminalToolIcon size={14} />;
  if (name === "edit" || name === "write") return <EditToolIcon size={14} />;
  if (name === "read") return <ViewedToolIcon size={14} />;
  if (name === "ls") return <FolderToolIcon size={14} />;
  if (name === "grep" || name === "find") return <SearchToolIcon size={14} />;
  if (name.startsWith("mcp__")) return <McpIcon size={14} />;
  if (name === "ob_todo") return <TaskListIcon size={14} />;
  return <ToolDefaultIcon size={14} />;
}

/** Ticks once a second while a tool is running so the elapsed time stays live. */
function useElapsed(startedAt: number | undefined, running: boolean): number | undefined {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running || !startedAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running, startedAt]);
  return running && startedAt ? now - startedAt : undefined;
}

/**
 * One tool call as a single transcript row: icon · what · object · time · status.
 * Clicking the row expands its details (command output, diff) in place (§7.6).
 */
export const ToolCallCard = memo(function ToolCallCard({ tc, cwd, onOpenPath, stopped, liveLineCount = 3, footer, labelOverride, onOpenTerminal, onShowChanges, onRevertChange }: ToolCallCardProps) {
  const running = tc.status === "in_progress" && !stopped;
  const elapsed = useElapsed(tc.startedAt, running);
  // Arguments still streaming (e.g. a large write) before the tool runs.
  const generating = running && !tc.startedAt && (tc.argBytes ?? 0) > 0;
  const label = labelOverride ?? toolLabel(tc.kind);
  // ob_todo (pii W3.2): the step that changed and the plan's progress, not the raw arguments.
  const todo = tc.kind === "ob_todo" ? todoCallSummary(tc.rawInput, tc.details) : undefined;
  const subject = todo ? todo.subject : toolSubject(tc.kind, tc.rawInput, cwd);
  const diff = !running ? toolDiff(tc) : undefined;
  const stats = diff ? diffStats(diff.lines) : undefined;
  const time = todo ? "" : generating
    ? `生成中 · ${formatBytes(tc.argBytes ?? 0)}`
    : running ? (elapsed !== undefined && elapsed >= 1000 ? formatDuration(elapsed) : "") : stopped ? "" : formatDuration(tc.durationMs);
  const status = stopped ? "stopped" : tc.status;
  const statusLabel = stopped ? "已停止" : tc.status === "completed" ? "完成" : tc.status === "failed" ? "失败" : "运行中";
  // Live output: the last few lines, like a terminal tail.
  const expanded = useToolExpanded(tc.toolCallId);
  const detailId = `tool-detail-${tc.toolCallId}`;
  const tail = running && !expanded ? toolOutput(tc).trimEnd().split("\n").filter(Boolean).slice(-Math.max(1, liveLineCount)) : [];
  const toggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    const next = !expanded;
    // ⌥/Alt-click: expand or collapse every tool row in the same group.
    if (e.altKey) {
      const group = e.currentTarget.closest(".toolrow")?.parentElement;
      group?.querySelectorAll<HTMLElement>("[data-tool-id]").forEach((el) => setToolExpanded(el.dataset.toolId!, next));
    }
    setToolExpanded(tc.toolCallId, next);
  };
  return (
    <div className={"toolrow toolrow--" + status + (expanded ? " toolrow--open" : "")} data-tool-id={tc.toolCallId}>
      <button
        type="button"
        className="toolrow__main"
        onClick={toggle}
        aria-expanded={expanded}
        aria-controls={expanded ? detailId : undefined}
        title={`${label}${subject ? `：${subject}` : ""}（${statusLabel}，点击${expanded ? "收起" : "展开"}详情，⌥ 点击展开整组）`}
        aria-label={`${label} ${subject} ${statusLabel}`}
      >
        <span className="toolrow__icon"><ToolIcon name={tc.kind} /></span>
        <span className="toolrow__label">{label}</span>
        {subject && <span className={"toolrow__subject" + (todo ? " toolrow__subject--plain" : "")}>{subject}</span>}
        {todo?.progress && <span className="toolrow__plan" aria-label={`计划进度 ${todo.progress}`}>{todo.progress}</span>}
        {stats && (stats.added > 0 || stats.removed > 0) && (
          <span className="toolrow__stats">
            {stats.added > 0 && <span className="toolrow__add">+{stats.added}</span>}
            {stats.removed > 0 && <span className="toolrow__del">−{stats.removed}</span>}
          </span>
        )}
        {time && <span className="toolrow__time">{time}</span>}
        {stopped ? (
          <span className="toolrow__stopped">已停止</span>
        ) : (
          <span className={"toolrow__mark toolrow__mark--" + tc.status} aria-hidden>
            {tc.status === "completed" ? <CheckIcon size={12} strokeWidth={2.5} /> : tc.status === "failed" ? "!" : <span className="toolrow__spinner" />}
          </span>
        )}
        <span className={"toolrow__go" + (expanded ? " toolrow__go--open" : "")} aria-hidden><ChevronGlyph open={expanded} /></span>
      </button>
      {tail.length > 0 && <div className="toolrow__live">{tail.map((line, i) => <div key={i} className="toolrow__live-line">{line}</div>)}</div>}
      {expanded && (
        <div id={detailId} className="toolrow__detail" data-tool-detail={tc.toolCallId} role="region" aria-label={`${label}详情`}>
          <ToolCallDetailBody tc={tc} cwd={cwd} onOpenPath={onOpenPath} onOpenTerminal={onOpenTerminal} onShowChanges={onShowChanges} onRevertChange={onRevertChange} />
          {footer && <div className="toolrow__detail-actions">{footer}</div>}
        </div>
      )}
    </div>
  );
});

// ---------- detail body (expanded in place) ----------

function diffLinesOf(diff: DiffContent["diff"]): DiffLine[] {
  if (diff.hunks && diff.hunks.length && !diff.old && !diff.new) return hunksToUnifiedLines(diff.hunks);
  return computeUnifiedDiff(diff.old ?? "", diff.new ?? "", 3);
}

export function ToolCallDetailBody({
  tc,
  onOpenPath,
  cwd,
  onOpenTerminal,
  onShowChanges,
  onRevertChange,
}: {
  tc: ToolCallView;
  onOpenPath?: (path: string, line?: number) => void;
  cwd?: string;
  onOpenTerminal?: (command: string, cwd?: string) => void;
  onShowChanges?: (path: string) => void;
  onRevertChange?: (change: RevertToolChange) => void | Promise<void>;
}) {
  const piDiff = toolDiff(tc);
  const command = (tc.kind === "bash" || tc.kind === "powershell") && tc.rawInput && typeof tc.rawInput === "object" ? (tc.rawInput as { command?: unknown }).command : undefined;
  const diff = tc.content.find((c) => c.type === "diff") as DiffContent | undefined;
  const cmd = tc.content.find((c) => c.type === "command_output") as
    | CommandOutputContent
    | undefined;
  const images = tc.content.filter((c) => c.type === "image") as ImageToolContent[];
  const texts = tc.content.filter((c) => c.type === "text") as Array<{
    type: "text";
    text: string;
  }>;
  const [fullscreen, setFullscreen] = useState<{ title: string; body: ReactNode } | null>(null);
  const fullTrigger = useRef<HTMLElement | null>(null);
  const openFull = (event: React.MouseEvent<HTMLButtonElement>, title: string, body: ReactNode) => {
    fullTrigger.current = event.currentTarget;
    setFullscreen({ title, body });
  };
  const closeFull = () => {
    setFullscreen(null);
    restoreFocus(fullTrigger);
  };
  // 搜索工具：把 `path:line: text` 渲染成可点击的命中列表。
  const searchHits = tc.kind === "grep" || tc.kind === "find" ? texts.flatMap((text) => parseSearchHits(text.text)) : [];
  const searchTexts = new Set(texts.filter((text) => parseSearchHits(text.text).length > 0).map((text) => text.text));
  const revert = (path?: string) => onRevertChange?.({ path, toolCallId: tc.toolCallId, toolName: tc.kind });
  const fullBody = (commandText: string, output?: string) => (
    <>
      <pre className="toolcall__cmd-line"><span className="toolcall__prompt">$</span>{commandText}</pre>
      {output ? <pre className="toolcall__output">{output}</pre> : null}
    </>
  );

  return (
    <div className="tool-detail">
      <div className="tool-detail__meta">
        <span className="toolcall__kind">{toolLabel(tc.kind)}</span>
        <span className={"tool-detail__status tool-detail__status--" + tc.status}>
          {tc.status === "completed"
            ? "已完成"
            : tc.status === "failed"
              ? "失败"
              : "运行中"}
        </span>
        {tc.durationMs !== undefined && <span className="tool-detail__time">{formatDuration(tc.durationMs)}</span>}
      </div>
      <h3 className="tool-detail__title">{toolSubject(tc.kind, tc.rawInput, cwd) || toolLabel(tc.kind)}</h3>
      {typeof command === "string" && !cmd && (
        <div className="toolcall__cmd">
          <div className="tool-detail__toolbar">
            <CommandRiskBadge command={command} />
            <CopyButton text={command} label="复制命令" />
            {onOpenTerminal ? <button type="button" className="tool-act" onClick={() => onOpenTerminal(command, cwd)}>在终端打开</button> : null}
            <button type="button" className="tool-act" onClick={(event) => openFull(event, "命令输出", fullBody(command))}>全屏查看</button>
          </div>
          <pre className="toolcall__cmd-line"><span className="toolcall__prompt">$</span>{command}</pre>
        </div>
      )}
      {piDiff && piDiff.lines.length > 0 && (
        <FoldableDiff
          path={piDiff.path}
          lines={piDiff.lines}
          onOpenPath={onOpenPath}
          onShowChanges={onShowChanges}
          onRevert={onRevertChange ? () => revert(piDiff.path) : undefined}
        />
      )}
      {diff && (
        <FoldableDiff
          path={diff.diff.path || ""}
          lines={diffLinesOf(diff.diff)}
          onOpenPath={onOpenPath}
          onShowChanges={onShowChanges}
          onRevert={onRevertChange ? () => revert(diff.diff.path || undefined) : undefined}
        />
      )}
      {cmd && (
        <div className="toolcall__cmd">
          {cmd.command && (
            <div className="tool-detail__toolbar">
              <CommandRiskBadge command={cmd.command} />
              <CopyButton text={cmd.command} label="复制命令" />
              {cmd.output ? <CopyButton text={cmd.output} label="复制输出" /> : null}
              {onOpenTerminal ? <button type="button" className="tool-act" onClick={() => onOpenTerminal(cmd.command!, cwd)}>在终端打开</button> : null}
              <button type="button" className="tool-act" onClick={(event) => openFull(event, "命令输出", fullBody(cmd.command!, cmd.output))}>全屏查看</button>
            </div>
          )}
          {cmd.command && (
            <pre className="toolcall__cmd-line">
              <span className="toolcall__prompt">$</span>
              {cmd.command}
            </pre>
          )}
          {cmd.output && <ToolOutputPre text={cmd.output} className="toolcall__output" />}
        </div>
      )}
      {searchHits.length > 0 && <SearchHitList hits={searchHits} onOpenPath={onOpenPath} />}
      {images.length > 0 && <ToolImageGrid images={images} />}
      {texts.filter((text) => !searchTexts.has(text.text)).map((text, index) => {
        const json = tryParseJson(text.text);
        return json !== undefined
          ? <JsonView key={index} value={json} label="JSON 输出" />
          : <ToolOutputPre key={index} text={text.text} className="toolcall__text" />;
      })}
      {!diff && !cmd && !piDiff && typeof command !== "string" && images.length === 0 && texts.length === 0 && tc.rawInput != null && (
        typeof tc.rawInput === "string"
          ? <pre className="toolcall__text toolcall__raw-input">{tc.rawInput}</pre>
          : <JsonView value={tc.rawInput} label="入参" />
      )}
      {!diff && !cmd && !piDiff && typeof command !== "string" && images.length === 0 && texts.length === 0 && tc.rawInput == null && (
        <p className="tool-detail__empty">暂无详细输出</p>
      )}
      {fullscreen && (
        <FullscreenDialog title={fullscreen.title} onClose={closeFull}>{fullscreen.body}</FullscreenDialog>
      )}
    </div>
  );
}

/** Lines shown before a long tool output is folded (U3.3). */
const TOOL_OUTPUT_LINES = 2000;

/**
 * Tool output: keeps very long results out of the DOM by default, with an explicit "show all" and
 * "save as file" so nothing is lost. Matches WorkBuddy's truncated tool detail.
 */
function ToolOutputPre({ text, className }: { text: string; className: string }) {
  const [expanded, setExpanded] = useState(false);
  const lines = text.split("\n");
  const long = lines.length > TOOL_OUTPUT_LINES;
  const save = async () => {
    try {
      const target = await saveFileDialog({ title: "保存工具输出", defaultPath: "tool-output.txt", filters: [{ name: "文本", extensions: ["txt", "log", "md"] }] });
      if (target) await exportTextFile(target, text);
    } catch { /* the dialog was cancelled or the host is unavailable */ }
  };
  if (!long || expanded) {
    return (
      <>
        <pre className={className}>{text}</pre>
        {long && (
          <div className="toolcall__truncated">
            <button type="button" className="toolcall__truncated-btn" onClick={() => setExpanded(false)}>收起</button>
            <button type="button" className="toolcall__truncated-btn" onClick={() => void save()}>保存为文件</button>
          </div>
        )}
      </>
    );
  }
  return (
    <>
      <pre className={className}>{lines.slice(0, TOOL_OUTPUT_LINES).join("\n")}</pre>
      <div className="toolcall__truncated" role="status">
        <span>输出较长，已显示前 {TOOL_OUTPUT_LINES} 行（共 {lines.length} 行）。</span>
        <button type="button" className="toolcall__truncated-btn" onClick={() => setExpanded(true)}>显示全部</button>
        <button type="button" className="toolcall__truncated-btn" onClick={() => void save()}>保存为文件</button>
      </div>
    </>
  );
}

/**
 * 命令风险徽章 —— 对齐 WorkBuddy `command-risk`。
 *
 * 仅在 medium / high 时显示(对齐 WorkBuddy 标注而非拦截);low 不渲染任何东西。
 * `reasons` 通过 title 悬浮提示展示命中原因。
 */
function CommandRiskBadge({ command }: { command: string }) {
  const risk = checkCommandRisk(command);
  const hasRisk = risk.level !== "low";
  if (!hasRisk) return null;

  const badges: React.ReactNode[] = [];
  if (hasRisk) {
    const cls = risk.level === "high" ? "cmd-risk cmd-risk--high" : "cmd-risk cmd-risk--medium";
    const reasons = risk.reasons.length > 0 ? `\n原因:${risk.reasons.join("; ")}` : "";
    badges.push(
      <span key="risk" className={cls} role="status" title={`${riskLabel(risk.level)}命令${reasons}`}>
        {riskLabel(risk.level)}
      </span>,
    );
  }
  return <>{badges}</>;
}

