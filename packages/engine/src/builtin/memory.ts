import type { ExtensionContext, ExtensionFactory, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type { EngineContext } from "../engine-context.js";
import { FILE_WRITE_TOOLS, noteInjectedLessons, noteInjectedMemories, toolPath } from "./evolution.js";
import { currentBinding } from "./persona.js";
import {
  CONVERSATION_SEARCH_DESCRIPTION,
  CONVERSATION_SEARCH_PARAMETERS,
  CONVERSATION_SEARCH_TOOL,
  formatConversationHits,
  searchConversations,
  type ConversationHit,
} from "./conversation-search.js";

/**
 * 记忆 built-in (20261116-pii W5.2–W5.3).
 *
 * - `before_agent_start` appends the enabled memory notes to the system prompt, always appending
 *   (never replacing what Pi, the project context or the expert persona wrote), within a budget.
 * - `ob_remember` lets the model save a durable preference the user will want next time. It is a
 *   write to disk, so the permission gate classifies it like any other write (default: ask); the
 *   tool itself only validates and calls the service.
 *
 * Memory lives outside the session (files), so it is shared by every task of the user and survives
 * forks, branch switches and regenerations — unlike per-session state (session-state.ts).
 */
export const MEMORY_TOOL = "ob_remember";

const PARAMETERS = {
  type: "object",
  properties: {
    content: { type: "string", description: "The durable fact or preference to remember, as one short sentence in the user's language." },
    title: { type: "string", description: "Optional short heading, e.g. 周报格式偏好. Keep it stable so related notes group together." },
  },
  required: ["content"],
  additionalProperties: false,
} as unknown as ToolDefinition["parameters"];

interface MemoryToolDetails {
  path?: string;
  scope?: string;
  /** The exact line written, for 「撤销」 (`memory_remember_undo`, B3-9). */
  line?: string;
}

interface MemoryToolResult {
  content: Array<{ type: "text"; text: string }>;
  details: MemoryToolDetails;
  isError?: boolean;
}

const DESCRIPTION = [
  "Save a durable preference or fact about the user that should shape future tasks (report format, tone, recurring tools, workspace conventions).",
  "Use it only when the user states a lasting preference or explicitly asks you to remember something; do not record temporary task details, secrets, API keys or personal data the user did not ask to keep.",
  "The note is stored in the user's memory library, is visible and editable there, and is injected into later tasks.",
].join(" ");

export interface MemoryBuiltinContext {
  engine: EngineContext;
  sessionId: string;
}

export function createMemoryExtension({ engine, sessionId }: MemoryBuiltinContext): ExtensionFactory {
  return (pi) => {
    // 工作区日志兜底 (20261130-buddy B3-2)：本回合改了文件、模型却没自己写当天日志时，补记一行文件名。
    let changed = new Set<string>();
    let selfLogged = false;

    pi.on("before_agent_start", async (event, ctx) => {
      // 按预算召回 (B3-3)：用户这条消息 + 会话专家做经验召回；refs 交给进化信号。
      const query = (event as { messageType?: string }).messageType === "user" ? (event as { prompt?: string }).prompt : undefined;
      let expertId: string | undefined;
      try {
        expertId = currentBinding(ctx.sessionManager)?.id;
      } catch {
        expertId = undefined;
      }
      const detail = await engine.memory.injectionDetail(cwdOf(ctx), { ...(query ? { query } : {}), ...(expertId ? { expertId } : {}) });
      noteInjectedMemories(sessionIdOf(ctx, sessionId), detail?.refs ?? []);
      noteInjectedLessons(sessionIdOf(ctx, sessionId), detail?.lessons ?? []);
      if (!detail?.text) return;
      return { systemPrompt: `${event.systemPrompt}\n\n${detail.text}` };
    });

    pi.on("agent_start", () => {
      changed = new Set();
      selfLogged = false;
    });

    pi.on("tool_result", (event, ctx) => {
      if (event.isError || !FILE_WRITE_TOOLS.has(event.toolName)) return;
      const path = toolPath(event.input);
      const cwd = cwdOf(ctx);
      if (!path || !cwd) return;
      const rel = workspaceRelative(cwd, path);
      if (rel.startsWith(".openbuddy/memory/") || rel.startsWith(".pi/memory/")) selfLogged = true;
      else if (!rel.startsWith(".openbuddy/")) changed.add(rel);
    });

    pi.on("agent_end", async (_event, ctx) => {
      const cwd = cwdOf(ctx);
      const files = [...changed];
      changed = new Set();
      if (!cwd || selfLogged || !files.length) return;
      const shown = files.slice(0, 5).join("、");
      try {
        await engine.memory.appendJournal(cwd, files.length > 5 ? `修改了 ${shown} 等 ${files.length} 个文件` : `修改了 ${shown}`);
      } catch {
        /* the journal is best effort: never fail the run */
      }
    });

    pi.registerTool({
      name: MEMORY_TOOL,
      label: "记住",
      description: DESCRIPTION,
      promptSnippet: "Remember a lasting user preference or fact for future tasks (visible and editable in 资料库 · 记忆)",
      promptGuidelines: ["Call ob_remember when the user states a lasting preference or asks you to remember something; keep it to one short sentence and never store secrets."],
      parameters: PARAMETERS,
      executionMode: "sequential",
      async execute(_toolCallId, params): Promise<MemoryToolResult> {
        const value = (params ?? {}) as Record<string, unknown>;
        if (typeof value.content !== "string" || !value.content.trim())
          return { content: [{ type: "text", text: "没有可保存的内容。" }], isError: true, details: {} };
        try {
          const entry = await engine.memory.remember(value.content, typeof value.title === "string" ? value.title : undefined);
          return {
            content: [{ type: "text", text: `已记住（${entry.path}）：${value.content.trim().slice(0, 200)}` }],
            details: { path: entry.path, scope: entry.scope, line: entry.line },
          };
        } catch (error) {
          return { content: [{ type: "text", text: `保存记忆失败：${error instanceof Error ? error.message : String(error)}` }], isError: true, details: {} };
        }
      },
    });

    pi.registerTool({
      name: CONVERSATION_SEARCH_TOOL,
      label: "查找历史对话",
      description: CONVERSATION_SEARCH_DESCRIPTION,
      promptSnippet: "Find an earlier conversation by keywords (returns sessionId, title, excerpt, date)",
      promptGuidelines: ["When the user refers to something discussed in an earlier task, call ob_conversation_search with its keywords before answering."],
      parameters: CONVERSATION_SEARCH_PARAMETERS,
      async execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<{ content: Array<{ type: "text"; text: string }>; details: { hits: ConversationHit[] }; isError?: boolean }> {
        const value = (params ?? {}) as Record<string, unknown>;
        if (typeof value.query !== "string" || !value.query.trim())
          return { content: [{ type: "text", text: "请提供要查找的关键词。" }], isError: true, details: { hits: [] } };
        try {
          const hits = await searchConversations(engine, {
            query: value.query,
            ...(typeof value.days === "number" ? { days: value.days } : {}),
            ...(typeof value.limit === "number" ? { limit: value.limit } : {}),
            excludeSessionId: ctx ? sessionIdOf(ctx, sessionId) : sessionId,
          });
          return { content: [{ type: "text", text: formatConversationHits(hits) }], details: { hits } };
        } catch (error) {
          return { content: [{ type: "text", text: `查找历史对话失败：${error instanceof Error ? error.message : String(error)}` }], isError: true, details: { hits: [] } };
        }
      },
    });
  };
}

function cwdOf(ctx: ExtensionContext): string | undefined {
  try {
    return ctx.sessionManager.getCwd();
  } catch {
    return undefined;
  }
}

function sessionIdOf(ctx: ExtensionContext, fallback: string): string {
  try {
    return ctx.sessionManager.getSessionId() || fallback;
  } catch {
    return fallback;
  }
}

/** A tool path as shown in the journal: relative to the workspace, else just the file name. */
function workspaceRelative(cwd: string, path: string): string {
  const full = isAbsolute(path) ? path : resolve(cwd, path);
  const rel = relative(cwd, full);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return basename(full);
  return rel.split(sep).join("/");
}

/** Registered in `BUILTIN_EXTENSIONS` (builtin/index.ts). */
export const memoryBuiltin = {
  id: "memory",
  label: "长期记忆",
  description: "把用户确认过的偏好和相关经验注入每次任务的系统提示词，对话中也会主动记下你确认的新偏好、按关键词查找历史对话；在资料库 · 记忆中可见、可删",
  tools: [MEMORY_TOOL, CONVERSATION_SEARCH_TOOL] as readonly string[],
  create: (ctx: MemoryBuiltinContext): ExtensionFactory => createMemoryExtension(ctx),
};
