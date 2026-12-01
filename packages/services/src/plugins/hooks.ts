import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { PluginHookGroup } from "./manifest.js";

/**
 * 插件 hooks 执行器 (20261130-buddy B1-3 / §7.1.4)。
 * 兼容 Claude Code / CodeBuddy 的 hooks.json：命令经 shell 运行，stdin 收到事件 JSON，
 * `${CLAUDE_PLUGIN_ROOT}`（及 OPENBUDDY / CODEBUDDY 同名变量）指向插件目录。
 * 只有启用且受信任的插件才会进入这里；默认超时 5s，超时整组进程被杀；每次执行写一行审计。
 * PreToolUse：退出码 2，或 stdout JSON 给出 `decision: "block"` / `permissionDecision: "deny"` 即拦截工具调用。
 */
export type PluginHookEvent = "SessionStart" | "PreToolUse" | "PostToolUse" | "Stop";

export interface PluginHookEntry {
  pluginId: string;
  root: string;
  event: string;
  matcher?: string;
  command: string;
  /** Seconds, as in hooks.json. */
  timeout?: number;
}

export interface HookAuditRecord {
  at: number;
  plugin: string;
  event: string;
  command: string;
  toolName?: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  blocked?: boolean;
}

export interface HookOutcome {
  block?: { plugin: string; reason: string };
  ran: number;
  /** Plugin id of every hook that ran, in order (使用遥测 B1-13). */
  plugins?: string[];
}

export const DEFAULT_HOOK_TIMEOUT_MS = 5_000;
const MAX_HOOK_TIMEOUT_MS = 60_000;
const MAX_CAPTURE = 4 * 1024;

/** Pi tool names → the Claude names hook matchers are written against. */
const CLAUDE_TOOL: Record<string, string> = { bash: "Bash", read: "Read", edit: "Edit", write: "Write", grep: "Grep", find: "Glob", ls: "LS" };

export function hookEntriesOf(pluginId: string, root: string, hooks: Record<string, PluginHookGroup[]>): PluginHookEntry[] {
  return Object.entries(hooks).flatMap(([event, groups]) =>
    groups.flatMap((group) => group.hooks.map((hook) => ({ pluginId, root, event, ...(group.matcher ? { matcher: group.matcher } : {}), command: hook.command, ...(hook.timeout ? { timeout: hook.timeout } : {}) }))),
  );
}

/** Claude semantics: empty / `*` matches all; otherwise an anchored regex tried on the Pi and Claude tool names. */
export function hookMatches(matcher: string | undefined, toolName: string | undefined): boolean {
  if (!matcher || matcher === "*" || toolName === undefined) return true;
  let re: RegExp;
  try {
    re = new RegExp(`^(?:${matcher})$`);
  } catch {
    return false;
  }
  return re.test(toolName) || (CLAUDE_TOOL[toolName] !== undefined && re.test(CLAUDE_TOOL[toolName]));
}

const clip = (text: string) => (text.length > MAX_CAPTURE ? `${text.slice(0, MAX_CAPTURE)}…` : text);

function blockReason(exitCode: number | null, stdout: string, stderr: string): string | undefined {
  if (exitCode === 2) return stderr.trim() || "hook_blocked";
  if (exitCode !== 0) return undefined;
  try {
    const out = JSON.parse(stdout) as Record<string, unknown>;
    const specific = out.hookSpecificOutput as Record<string, unknown> | undefined;
    if (out.decision === "block" || specific?.permissionDecision === "deny")
      return String(specific?.permissionDecisionReason ?? out.reason ?? "hook_blocked");
  } catch {
    /* plain-text stdout is not a decision */
  }
  return undefined;
}

export class PluginHookRunner {
  constructor(
    private readonly entries: PluginHookEntry[],
    private readonly auditPath?: string,
  ) {}

  get size(): number {
    return this.entries.length;
  }

  has(event: PluginHookEvent): boolean {
    return this.entries.some((entry) => entry.event === event);
  }

  /** The same runner without the hooks of `pluginIds` (本会话关掉的插件, B1-11). */
  without(pluginIds: Iterable<string>): PluginHookRunner {
    const skip = new Set(pluginIds);
    if (!skip.size) return this;
    return new PluginHookRunner(this.entries.filter((entry) => !skip.has(entry.pluginId)), this.auditPath);
  }

  /** Run every matching hook in order; the first PreToolUse block stops the rest. Never throws. */
  async run(event: PluginHookEvent, payload: { cwd: string; sessionId?: string; toolName?: string; toolInput?: unknown; toolResponse?: unknown; reason?: string }): Promise<HookOutcome> {
    let ran = 0;
    const plugins: string[] = [];
    for (const entry of this.entries) {
      if (entry.event !== event || !hookMatches(entry.matcher, payload.toolName)) continue;
      ran++;
      plugins.push(entry.pluginId);
      const input = {
        hook_event_name: event,
        session_id: payload.sessionId,
        cwd: payload.cwd,
        ...(payload.toolName !== undefined ? { tool_name: CLAUDE_TOOL[payload.toolName] ?? payload.toolName, tool_input: payload.toolInput } : {}),
        ...(payload.toolResponse !== undefined ? { tool_response: payload.toolResponse } : {}),
        ...(payload.reason ? { source: payload.reason } : {}),
      };
      const result = await this.exec(entry, payload.cwd, JSON.stringify(input));
      const reason = event === "PreToolUse" ? blockReason(result.exitCode, result.stdout, result.stderr) : undefined;
      this.audit({ at: Date.now(), plugin: entry.pluginId, event, command: entry.command, ...(payload.toolName ? { toolName: payload.toolName } : {}), ...result, ...(reason ? { blocked: true } : {}) });
      if (reason) return { block: { plugin: entry.pluginId, reason }, ran, plugins };
    }
    return { ran, plugins };
  }

  private exec(entry: PluginHookEntry, cwd: string, stdin: string): Promise<Omit<HookAuditRecord, "at" | "plugin" | "event" | "command" | "toolName">> {
    const timeoutMs = Math.min(entry.timeout ? entry.timeout * 1000 : DEFAULT_HOOK_TIMEOUT_MS, MAX_HOOK_TIMEOUT_MS);
    const started = Date.now();
    const vars = { CLAUDE_PLUGIN_ROOT: entry.root, CODEBUDDY_PLUGIN_ROOT: entry.root, OPENBUDDY_PLUGIN_ROOT: entry.root };
    const command = entry.command.replace(/\$\{(CLAUDE|CODEBUDDY|OPENBUDDY)_PLUGIN_ROOT\}/g, entry.root);
    return new Promise((resolve) => {
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      let settled = false;
      const child = spawn(command, { shell: true, cwd, env: { ...process.env, ...vars }, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"] });
      const finish = (exitCode: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ exitCode, timedOut, durationMs: Date.now() - started, stdout: clip(stdout), stderr: clip(stderr) });
      };
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
        finish(null);
      }, timeoutMs);
      child.stdout.on("data", (chunk: Buffer) => (stdout = clip(stdout + chunk.toString("utf8"))));
      child.stderr.on("data", (chunk: Buffer) => (stderr = clip(stderr + chunk.toString("utf8"))));
      child.on("error", (error) => {
        stderr = clip(`${stderr}${error.message}`);
        finish(null);
      });
      child.on("close", (code) => finish(code));
      child.stdin.on("error", () => undefined);
      child.stdin.end(stdin);
    });
  }

  private audit(record: HookAuditRecord): void {
    if (!this.auditPath) return;
    try {
      mkdirSync(dirname(this.auditPath), { recursive: true, mode: 0o700 });
      appendFileSync(this.auditPath, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    } catch {
      /* audit is best effort */
    }
  }
}
