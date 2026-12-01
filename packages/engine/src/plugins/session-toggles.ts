import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { resolve, sep } from "node:path";

/**
 * 通用会话开关表 (20261130-buddy B1-11)：某个会话里关掉的技能 / 插件。
 * MCP 仍由 `sessionMcpDisabled` + `engine.mcp.extension(disabled)` 在建会话时过滤（需要 reload）；
 * 技能与插件技能在这里按回合过滤，所以关掉后下一回合即不可用，不影响其他会话。
 */
export interface SessionOff {
  /** Skill names switched off for this session. */
  skills: readonly string[];
  /** Directories whose skills are switched off (the roots of plugins switched off for this session). */
  skillRoots: readonly string[];
}

export interface ObservedSkill {
  name: string;
  description?: string;
  path: string;
}

const observed = new Map<string, ObservedSkill[]>();

/** Skills the session actually had on its last turn (before session switches), for the 开关表 list. */
export function observedSkills(sessionId: string): ObservedSkill[] | undefined {
  return observed.get(sessionId);
}

export function clearObservedSkills(sessionId?: string): void {
  if (sessionId === undefined) observed.clear();
  else observed.delete(sessionId);
}

const within = (path: string, root: string) => {
  const target = resolve(path);
  const base = resolve(root);
  return target === base || target.startsWith(base.endsWith(sep) ? base : base + sep);
};

interface SkillLike {
  name: string;
  description?: string;
  filePath: string;
  baseDir: string;
}

const sessionIdOf = (ctx: { sessionManager: { getSessionId(): string } }) => {
  try {
    return ctx.sessionManager.getSessionId();
  } catch {
    return undefined;
  }
};

/**
 * Pi 扩展：每回合 `before_agent_start` 从系统提示的技能清单里拿掉本会话关掉的技能；
 * `/skill:名称` 对已关闭的技能不展开；读取已关闭技能的 SKILL.md 被拦下。读取开关表出错时不影响会话。
 */
export function sessionTogglesExtension(offFor: (sessionId: string) => SessionOff | undefined): ExtensionFactory {
  return (pi) => {
    /** File paths of the skills hidden on the session's last turn. */
    const hidden = new Map<string, Set<string>>();
    const off = (sessionId: string | undefined) => {
      if (!sessionId) return undefined;
      try {
        const state = offFor(sessionId);
        return state && (state.skills.length || state.skillRoots.length) ? state : undefined;
      } catch {
        return undefined;
      }
    };
    const isOff = (state: SessionOff, skill: SkillLike) =>
      state.skills.includes(skill.name) || state.skillRoots.some((root) => within(skill.filePath, root) || within(skill.baseDir, root));

    pi.on("before_agent_start", (event, ctx) => {
      const id = sessionIdOf(ctx);
      if (!id) return;
      const skills = (event.systemPromptOptions.skills ?? []) as SkillLike[];
      observed.set(id, skills.map((skill) => ({ name: skill.name, ...(skill.description ? { description: skill.description } : {}), path: skill.baseDir })));
      const state = off(id);
      if (!state) {
        hidden.delete(id);
        return;
      }
      const removed = skills.filter((skill) => isOff(state, skill));
      if (!removed.length) {
        hidden.delete(id);
        return;
      }
      hidden.set(id, new Set(removed.map((skill) => resolve(skill.filePath))));
      event.systemPromptOptions.skills = skills.filter((skill) => !isOff(state, skill)) as never;
    });

    pi.on("input", (event, ctx) => {
      const match = /^\/skill:([^\s]+)/.exec(event.text);
      if (!match) return;
      const state = off(sessionIdOf(ctx));
      if (!state) return;
      const name = match[1];
      const known = observed.get(sessionIdOf(ctx) ?? "")?.find((skill) => skill.name === name);
      const disabled = state.skills.includes(name) || (!!known && state.skillRoots.some((root) => within(known.path, root)));
      if (!disabled) return;
      try {
        ctx.ui.notify(`技能 ${name} 已在本任务中关闭`, "warning");
      } catch {
        // no UI
      }
      return { action: "handled" };
    });

    pi.on("tool_call", (event, ctx) => {
      if (event.toolName !== "read") return;
      const id = sessionIdOf(ctx);
      const files = id ? hidden.get(id) : undefined;
      const path = (event.input as { path?: unknown }).path;
      if (!files?.size || typeof path !== "string") return;
      if (files.has(resolve(ctx.cwd, path))) return { block: true, reason: "这个技能已在本任务中关闭" };
    });
  };
}
