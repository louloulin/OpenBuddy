import { basename, dirname, sep } from "node:path";
import type { ExtensionContext, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { EvolutionSignalRefs } from "@openbuddy/protocol/evolution";
import { signalStore } from "@openbuddy/services/evolution/signals";
import type { EngineContext } from "../engine-context.js";
import { currentBinding } from "./persona.js";

/**
 * 进化信号 built-in (20261130-buddy §6.3 / B3-1).
 *
 * 每个回合结束时往 `<appData>/evolution/signals/YYYY-MM-DD.jsonl` 写一条 `turn` 记录：
 * - refs：本回合注入的记忆 id（记忆 built-in 在 `before_agent_start` 里登记）、读过的技能
 *   （`read` 了某个 `SKILL.md`）、这些技能所属的插件、会话绑定的专家；
 * - counts：工具调用数、失败数、写文件数、耗时、token —— 只有数字，不存正文；
 * - 中途停止另记一条 `abort`，连续 3 次以上工具失败另记一条 `tool_failure`。
 *
 * turnId 与渲染端的 `turnKey` 相同（`t<用户消息 timestamp>`），之后同一回合的赞/踩经
 * `evolution_signal_record` 落盘时继承这里的 refs。
 */
export interface TurnState {
  memories: string[];
  lessons?: string[];
  skills: Set<string>;
  plugins: Set<string>;
  toolCalls: number;
  toolFailures: number;
  maxFailureStreak: number;
  failureStreak: number;
  fileWrites: number;
  startedAt: number;
}

const turns = new Map<string, TurnState>();
const fresh = (): TurnState => ({
  memories: [],
  skills: new Set(),
  plugins: new Set(),
  toolCalls: 0,
  toolFailures: 0,
  maxFailureStreak: 0,
  failureStreak: 0,
  fileWrites: 0,
  startedAt: Date.now(),
});
const stateOf = (sessionId: string) => {
  let state = turns.get(sessionId);
  if (!state) turns.set(sessionId, (state = fresh()));
  return state;
};

/** Called by the memory built-in when it injects notes for this run. */
export function noteInjectedMemories(sessionId: string, ids: string[]) {
  stateOf(sessionId).memories = [...ids];
}

/** Called by the memory built-in with the lesson ids it recalled for this run (B3-3). */
export function noteInjectedLessons(sessionId: string, ids: string[]) {
  stateOf(sessionId).lessons = [...ids];
}

/** Called by the plugin runtime extension when a plugin's MCP tool / command / hook ran this run (B1-13). */
export function notePluginUse(sessionId: string, pluginId: string) {
  stateOf(sessionId).plugins.add(pluginId);
}

/** Tools that change files in the workspace (Pi built-ins + office artifacts). */
export const FILE_WRITE_TOOLS = new Set(["write", "edit", "ob_docx", "ob_xlsx", "ob_xlsx_edit", "ob_pptx"]);

/** The path a file tool touched, if it says so. */
export function toolPath(input: Record<string, unknown> | undefined): string | undefined {
  const value = input?.path ?? input?.file_path ?? input?.filePath ?? input?.outputPath;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** `…/<skill>/SKILL.md` → skill name; plugin id when it sits under `plugins/installed/<id>/`. */
export function skillOf(path: string): { skill: string; plugin?: string } | undefined {
  if (basename(path) !== "SKILL.md") return undefined;
  const skill = basename(dirname(path));
  const parts = path.split(/[\\/]+/);
  const at = parts.lastIndexOf("installed");
  const plugin = at > 0 && parts[at - 1] === "plugins" && parts[at + 1] ? parts[at + 1] : undefined;
  return { skill, ...(plugin ? { plugin } : {}) };
}

/** The renderer's turn key for the run that just ended: `t<timestamp of its user message>`. */
export function turnIdOf(messages: readonly unknown[]): string | undefined {
  for (const message of messages) {
    const m = message as { role?: string; timestamp?: number };
    if (m?.role === "user" && typeof m.timestamp === "number") return `t${m.timestamp}`;
  }
  return undefined;
}

function sessionIdOf(ctx: ExtensionContext, fallback: string): string {
  try {
    return ctx.sessionManager.getSessionId() || fallback;
  } catch {
    return fallback;
  }
}

interface RunTotals {
  aborted: boolean;
  input: number;
  output: number;
  model?: string;
}

function totals(messages: readonly unknown[]): RunTotals {
  const out: RunTotals = { aborted: false, input: 0, output: 0 };
  for (const message of messages) {
    const m = message as { role?: string; stopReason?: string; usage?: { input?: number; output?: number }; provider?: string; model?: string };
    if (m?.role !== "assistant") continue;
    if (m.stopReason === "aborted") out.aborted = true;
    out.input += Number(m.usage?.input) || 0;
    out.output += Number(m.usage?.output) || 0;
    if (m.provider && m.model) out.model = `${m.provider}/${m.model}`;
  }
  return out;
}

export interface EvolutionBuiltinContext {
  engine: EngineContext;
  sessionId: string;
}

export function createEvolutionExtension({ engine, sessionId: fallbackId }: EvolutionBuiltinContext): ExtensionFactory {
  const store = () => signalStore(dirname(engine.settings.dir));
  return (pi) => {
    pi.on("agent_start", (_event, ctx) => {
      const id = sessionIdOf(ctx, fallbackId);
      const memories = turns.get(id)?.memories ?? [];
      const lessons = turns.get(id)?.lessons ?? [];
      turns.set(id, { ...fresh(), memories, lessons });
    });

    pi.on("tool_result", (event, ctx) => {
      const state = stateOf(sessionIdOf(ctx, fallbackId));
      state.toolCalls++;
      if (event.isError) {
        state.toolFailures++;
        state.failureStreak++;
        state.maxFailureStreak = Math.max(state.maxFailureStreak, state.failureStreak);
      } else state.failureStreak = 0;
      const path = toolPath(event.input);
      if (!event.isError && FILE_WRITE_TOOLS.has(event.toolName)) state.fileWrites++;
      if (event.toolName === "read" && path) {
        const skill = skillOf(path.split("/").join(sep));
        if (skill) {
          state.skills.add(skill.skill);
          if (skill.plugin) state.plugins.add(skill.plugin);
        }
      }
    });

    pi.on("agent_end", async (event, ctx) => {
      const id = sessionIdOf(ctx, fallbackId);
      const state = stateOf(id);
      turns.delete(id);
      const turnId = turnIdOf(event.messages ?? []);
      let expertId: string | undefined;
      try {
        expertId = currentBinding(ctx.sessionManager)?.id;
      } catch {
        expertId = undefined;
      }
      const refs: EvolutionSignalRefs = {
        skills: [...state.skills],
        plugins: [...state.plugins],
        memories: state.memories,
        lessons: state.lessons ?? [],
        ...(expertId ? { expertId } : {}),
      };
      const run = totals(event.messages ?? []);
      const model = run.model ?? (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined);
      const base = { sessionId: id, ...(turnId ? { turnId } : {}), refs, ...(model ? { model } : {}) };
      try {
        await store().record({
          ...base,
          kind: "turn",
          counts: {
            toolCalls: state.toolCalls,
            toolFailures: state.toolFailures,
            fileWrites: state.fileWrites,
            durationMs: Math.max(0, Date.now() - state.startedAt),
            inputTokens: run.input,
            outputTokens: run.output,
          },
        });
        if (run.aborted) await store().record({ ...base, kind: "abort", value: 1 });
        if (state.maxFailureStreak >= 3) await store().record({ ...base, kind: "tool_failure", value: state.maxFailureStreak });
      } catch {
        /* signals are best effort: never fail the run */
      }
    });
  };
}

/** Registered in `BUILTIN_EXTENSIONS` (builtin/index.ts). */
export const evolutionBuiltin = {
  id: "evolution",
  label: "进化信号",
  description: "回合结束时在本机记下这次用到了哪些记忆、技能和专家，以及工具失败、中途停止等计数（不存对话正文），供「记忆与进化」评估效果",
  create: (ctx: EvolutionBuiltinContext): ExtensionFactory => createEvolutionExtension(ctx),
};
