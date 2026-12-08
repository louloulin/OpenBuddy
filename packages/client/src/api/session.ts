// §5.3 `session` module: agent_init, agent_new_session, agent_load_session, agent_list_sessions, agent_list_workspaces,
// agent_delete_session, agent_rename_session, agent_set_session_pinned/archived, agent_session_info/usage, agent_fork_session,
// tasks_list, task_kill, rewind_points, rewind_execute, agent_regenerate, agent_compact, agent_export_html, agent_set_mode,
// agent_abort_retry, agent_shutdown, session_search.
import type { ModelState, PiMessage, RewindPoint, RunningTask, SessionInfoResponse, SessionSummary, SessionUsage } from "@openbuddy/protocol/dto";
import type { BranchTree, NavigateOptions, NavigateResult } from "@openbuddy/protocol/branches";
import type { SessionSearchHit } from "@openbuddy/protocol/search";
import type { SessionInfoExtras, SessionUsageExtras } from "@openbuddy/protocol/agent-settings";
import { invoke } from "../ipc";
import type { AgentQueue } from "./turn";
import type { SessionExpertInfo } from "@openbuddy/protocol/experts";

// ---------- commands ----------

export interface AuthStatus {
  ready: boolean;
  
  hasAuthFile: boolean;
  /** Human-readable reason when not ready. */
  reason?: string;
  
  providers: string[];
}

export interface InitResult {
  /** Whether the agent initialized and authenticated successfully. */
  ok: boolean;
  auth: AuthStatus;
  /** The cwd the agent bound to (echoes the input). */
  cwd: string;
  agentVersion?: string;
  /** Default model id the agent will use. */
  defaultModelId?: string;
  defaultProviderId?: string;
  defaultModelKey?: string;
  invalidDefault?: boolean;
}

export async function agentInit(cwd?: string): Promise<InitResult> {
  return invoke<InitResult>("agent_init", { cwd: cwd ?? null });
}

// NOTE: the backend `agent_new_session` command returns the session id as a
// bare `String` (see commands.rs agent_new_session). We type it as `string`
// here — do NOT wrap it in `{ sessionId }`, or callers destructuring
// `const { sessionId } = ...` will silently get undefined.
//
// sampling config has no key in a BYOK-only setup).
export async function agentNewSession(cwd: string, modelId?: string): Promise<string> {
  return invoke<string>("agent_new_session", { cwd, modelId: modelId ?? null });
}

// re-emits the persisted transcript as a stream of SessionUpdate messages,
// which our existing `agent://update` listener already funnels into the
// session store. So this command returns nothing — callers just need to
// clear the local transcript first, then await this to confirm the agent
// accepted the load.
/** Live snapshot of a pooled session: model state plus full history (no event replay). */
export interface SessionSnapshot extends ModelState {
  cwd: string;
  messages: PiMessage[];
  busy: boolean;
  status: "running" | "idle" | "failed";
  queue: AgentQueue;
  /** Expert bound on the session's current branch (pii W2.2). */
  expert?: SessionExpertInfo | null;
  /** 交接到新任务 (pii W1.7): the session this one was handed off from. */
  handoffFrom?: { sessionId: string; title?: string };
}
export async function agentLoadSession(sessionId: string, cwd: string): Promise<SessionSnapshot> {
  return invoke<SessionSnapshot>("agent_load_session", { sessionId, cwd });
}

/** 预演一次工具调用结论（UP-3.3）：不会创建审批卡。 */
export async function agentCheckTool(
  sessionId: string,
  toolName: string,
  input: Record<string, unknown> = {},
): Promise<{ allow: boolean; kind: "allow" | "ask" | "deny" | "policy" | "protected"; note?: string }> {
  return invoke("agent_check_tool", { sessionId, toolName, input });
}

/** 会话当前的工具名（20261126-upup UP-1.4）：装完应用后对账实际注册了什么。 */
export async function agentSessionTools(sessionId: string): Promise<string[]> {
  return invoke<string[]>("agent_session_tools", { sessionId });
}

export async function agentListSessions(cwd: string, includeArchived = false): Promise<SessionSummary[]> {
  return invoke<SessionSummary[]>("agent_list_sessions", { cwd, ...(includeArchived ? { includeArchived } : {}) });
}

export interface WorkspaceInfo {
  /** Absolute path of the working directory. */
  cwd: string;
  /** Number of sessions recorded under this cwd. */
  sessionCount: number;
  /** Title of the most recent session under this cwd (optional, for display). */
  lastTitle?: string;
  /** The app's default workspace (默认空间): where new sessions start. */
  isHome?: boolean;
}

export async function agentListWorkspaces(): Promise<WorkspaceInfo[]> {
  return invoke<WorkspaceInfo[]>("agent_list_workspaces");
}

export const agentForkSession = (sessionId: string) => invoke<string>("agent_fork_session", { sessionId });

/** 交接到新任务 (pii W1.7): new session + draft; nothing is sent. */
export const agentHandoff = (sessionId: string, goal: string) =>
  invoke<import("@openbuddy/protocol/handoff").HandoffResult>("agent_handoff", { sessionId, goal });

/** Cleanly shut down the agent so `agentInit` can be called again to restart. */
export async function agentShutdown(): Promise<void> {
  await invoke<void>("agent_shutdown");
}

export async function agentRenameSession(
  sessionId: string,
  title: string,
  cwd?: string,
): Promise<void> {
  await invoke<void>("agent_rename_session", { sessionId, title, cwd: cwd ?? null });
}

export async function agentDeleteSession(sessionId: string, cwd?: string): Promise<void> {
  await invoke<void>("agent_delete_session", { sessionId, cwd: cwd ?? null });
}

export async function agentSetSessionPinned(
  sessionId: string,
  pinned: boolean,
): Promise<boolean> {
  return invoke<boolean>("agent_set_session_pinned", { sessionId, pinned });
}

/** §5.4 #8 长期目标：任务级目标与里程碑（随 config 持久化，重启后仍在）。 */
export interface SessionGoalMilestone { id: string; text: string; done: boolean }
export interface SessionGoal {
  text: string;
  milestones: SessionGoalMilestone[];
  updatedAt: number;
}
export async function agentGoalGet(sessionId: string): Promise<SessionGoal | null> {
  return invoke<SessionGoal | null>("agent_goal_get", { sessionId });
}
export async function agentGoalSave(
  sessionId: string,
  goal: Pick<SessionGoal, "text" | "milestones"> | null,
): Promise<SessionGoal | null> {
  return invoke<SessionGoal | null>("agent_goal_save", { sessionId, goal });
}

export async function agentSetSessionArchived(
  sessionId: string,
  archived: boolean,
): Promise<boolean> {
  return invoke<boolean>("agent_set_session_archived", { sessionId, archived });
}

// ---------- context usage (x.ai/session/info + x.ai/session/usage) ----------

/**
 * Fetch the session's context-window snapshot (`x.ai/session/info`) for the
 * composer's context-usage pill/popover. Rejects when the session isn't live
 * in the agent (e.g. an old session never loaded this launch) — callers
 * should treat that as "no data" and hide the pill.
 */
export async function agentSessionInfo(sessionId: string): Promise<SessionInfoResponse & SessionInfoExtras> {
  return invoke<SessionInfoResponse & SessionInfoExtras>("agent_session_info", { sessionId });
}

/**
 * Fetch the session's cumulative token usage (`x.ai/session/usage`) — the
 * response wraps `PromptUsage` totals; we return the inner `usage` object.
 * Used by the context-usage popover for the average cache hit rate.
 */
export async function agentSessionUsage(sessionId: string): Promise<SessionUsage & SessionUsageExtras> {
  const resp = await invoke<{ usage: SessionUsage } & SessionUsageExtras>("agent_session_usage", { sessionId });
  // The session cost (W1.5) rides along with the token totals.
  return resp.cost ? { ...resp.usage, cost: resp.cost } : resp.usage;
}

// ---------- rewind ----------

/** List prompts a session can rewind to. */
export async function rewindPoints(sessionId: string): Promise<RewindPoint[]> {
  return invoke<RewindPoint[]>("rewind_points", { sessionId });
}

/** 从这里编辑: drop a prompt and everything after it (conversation only; files are untouched). */
export async function rewindExecute(sessionId: string, entryId: string): Promise<{ editorText: string }> {
  return invoke<{ editorText: string }>("rewind_execute", { sessionId, entryId });
}

/** 重新生成: branch before the last prompt and send it again. */
export async function agentRegenerate(sessionId: string, modelId?: string, providerId?: string): Promise<void> {
  await invoke<void>("agent_regenerate", { sessionId, ...(modelId ? { modelId } : {}), ...(providerId ? { providerId } : {}) });
}

/** 删除该消息 (G1-27): take this turn out of the conversation and the model's context. */
export async function agentDeleteMessage(sessionId: string, entryId: string): Promise<{ removed: number }> {
  return invoke<{ removed: number }>("agent_delete_message", { sessionId, entryId });
}

/** 继续生成 (G1-27): the last answer was cut off by the output limit — carry on from there. */
export async function agentContinue(sessionId: string): Promise<{ continued: boolean }> {
  return invoke<{ continued: boolean }>("agent_continue", { sessionId });
}

/** 清空上下文并新开 (G1-30): the task stays, the conversation starts over. */
export async function agentClearContext(sessionId: string): Promise<{ cleared: boolean }> {
  return invoke<{ cleared: boolean }>("agent_clear_context", { sessionId });
}

/** 快速问答 (G1-31): a throwaway session answers the question; the task's context is untouched. */
export async function agentQuickAnswer(options: {
  prompt: string;
  context?: string;
  cwd?: string;
  modelId?: string;
  providerId?: string;
}): Promise<{ sessionId: string }> {
  return invoke<{ sessionId: string }>("agent_quick_answer", {
    prompt: options.prompt,
    ...(options.context ? { context: options.context } : {}),
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(options.modelId ? { modelId: options.modelId } : {}),
    ...(options.providerId ? { providerId: options.providerId } : {}),
  });
}

// ---------- branches ‹1/2› (20261116-pii W1.1) ----------

/** Versions of each user turn on the current path; null while the session is not loaded. */
export const agentTree = (sessionId: string) => invoke<BranchTree | null>("agent_tree", { sessionId });

/** Show another version (a sibling's `leafId`); optionally summarize the abandoned one and restore files first. */
export const agentNavigate = (sessionId: string, entryId: string, opts: NavigateOptions = {}) =>
  invoke<NavigateResult>("agent_navigate", { sessionId, entryId, ...(opts.summarize ? { summarize: true } : {}), ...(opts.restoreFiles ? { restoreFiles: opts.restoreFiles } : {}) });

/** `/compact [instructions]`: summarise older history to free context. */
export async function agentCompact(sessionId: string, instructions?: string): Promise<{ tokensBefore: number; tokensAfter?: number }> {
  return invoke("agent_compact", { sessionId, ...(instructions ? { instructions } : {}) });
}

// ---------- tasks / subagents ----------

/** List running background tasks / subagents. */
export async function tasksList(): Promise<RunningTask[]> {
  return invoke<RunningTask[]>("tasks_list");
}

/** Kill a running task or subagent. */
export async function taskKill(taskId: string): Promise<void> {
  await invoke<void>("task_kill", { taskId });
}

export type AgentMode = "craft" | "plan" | "ask";

export const agentSetMode = (sessionId: string, mode: AgentMode) => invoke<void>("agent_set_mode", { sessionId, mode });
export const agentAbortRetry = (sessionId: string) => invoke<void>("agent_abort_retry", { sessionId });
/** `outputPath` must come from the save dialog in this window. */
export const agentExportHtml = (sessionId: string, outputPath: string) => invoke<string>("agent_export_html", { sessionId, outputPath });

// 会话 JSONL 导出 / 导入 (pii W6.5).
export const agentExportJsonl = (sessionId: string, outputPath?: string) =>
  invoke<string>("agent_export_jsonl", { sessionId, outputPath: outputPath ?? null });
export const agentImportJsonl = (path: string) => invoke<string>("agent_import_jsonl", { path });

// ---------- full-text search (pii W1.4) ----------

/** Saved sessions whose title or messages contain every whitespace-separated term, best first. */
export async function sessionSearch(query: string, cwd?: string, limit?: number): Promise<SessionSearchHit[]> {
  return invoke<SessionSearchHit[]>("session_search", { query, cwd: cwd ?? null, limit: limit ?? null });
}
