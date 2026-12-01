// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { MemoryService, journalDay } from "@openbuddy/services/memory/memory";
import { SignalStore, dayKey } from "@openbuddy/services/evolution/signals";
import type { Settings } from "@openbuddy/services/settings/settings";
import type { EngineContext } from "../src/engine-context";
import { createMemoryExtension } from "../src/builtin/memory";
import { createEvolutionExtension } from "../src/builtin/evolution";

type Handler = (event: Record<string, unknown>, ctx: Record<string, unknown>) => unknown;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(trusted = true) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "openbuddy-evo-"));
  dirs.push(root);
  const pi = join(root, "pi");
  const cwd = join(root, "workspace");
  mkdirSync(pi);
  mkdirSync(cwd);
  const settings = { dir: pi } as Settings;
  const memory = new MemoryService(settings, () => trusted);
  const engine = { memory, settings } as unknown as EngineContext;
  const sessionId = `s-${Math.random().toString(36).slice(2)}`;
  const handlers = new Map<string, Handler[]>();
  const api = {
    on: (name: string, h: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), h]),
    registerTool() {},
  } as unknown as ExtensionAPI;
  createMemoryExtension({ engine, sessionId })(api);
  createEvolutionExtension({ engine, sessionId })(api);
  const ctx = {
    cwd,
    sessionManager: { getCwd: () => cwd, getSessionId: () => sessionId, getBranch: () => [], getLeafId: () => null, getEntries: () => [] },
  };
  const fire = async (name: string, event: Record<string, unknown>) => {
    let out: unknown;
    for (const h of handlers.get(name) ?? []) out = (await h(event, ctx)) ?? out;
    return out;
  };
  return { root, cwd, memory, sessionId, fire };
}

const userAt = 1_764_000_000_000;
const messages = [
  { role: "user", content: "写周报", timestamp: userAt },
  { role: "assistant", content: [], provider: "anthropic", model: "claude", usage: { input: 10, output: 5 }, stopReason: "stop" },
];

describe("记忆 built-in · 工作区日志兜底 (20261130-buddy B3-2)", () => {
  it("one file change in a run adds one line to today's workspace journal", async () => {
    const { cwd, fire } = setup(true);
    await fire("before_agent_start", { systemPrompt: "base" });
    await fire("agent_start", {});
    await fire("tool_result", { toolName: "write", input: { path: join(cwd, "report.md") }, isError: false });
    await fire("agent_end", { messages });
    const file = join(cwd, ".openbuddy", "memory", `${journalDay(new Date())}.md`);
    const bullets = readFileSync(file, "utf8").split("\n").filter((l) => l.startsWith("- "));
    expect(bullets).toHaveLength(1);
    expect(bullets[0]).toMatch(/^- \d{2}:\d{2} 修改了 report\.md$/);
  });

  it("does not add a line when the model wrote the journal itself, or nothing changed", async () => {
    const { cwd, fire } = setup(true);
    await fire("agent_start", {});
    await fire("tool_result", { toolName: "write", input: { path: "report.md" }, isError: false });
    await fire("tool_result", { toolName: "edit", input: { path: `.openbuddy/memory/${journalDay(new Date())}.md` }, isError: false });
    await fire("agent_end", { messages });
    await fire("agent_start", {});
    await fire("tool_result", { toolName: "read", input: { path: "report.md" }, isError: false });
    await fire("agent_end", { messages });
    const file = join(cwd, ".openbuddy", "memory", `${journalDay(new Date())}.md`);
    expect(existsSync(file)).toBe(false);
  });

  it("injects the workspace write rule into the system prompt for trusted folders", async () => {
    const { fire } = setup(true);
    const out = (await fire("before_agent_start", { systemPrompt: "base" })) as { systemPrompt: string };
    expect(out.systemPrompt.startsWith("base\n\n")).toBe(true);
    expect(out.systemPrompt).toContain("工作区记忆的写入规则");
  });
});

describe("进化 built-in · turn 记录 (20261130-buddy B3-1)", () => {
  it("records a turn with the injected memory refs, then a 👎 inherits them", async () => {
    const { root, memory, sessionId, fire } = setup(false);
    await memory.remember("测试偏好");
    await fire("before_agent_start", { systemPrompt: "base" });
    await fire("agent_start", {});
    await fire("tool_result", { toolName: "read", input: { path: "/x/plugins/installed/demo/skills/report/SKILL.md" }, isError: false });
    await fire("tool_result", { toolName: "bash", input: { command: "ls" }, isError: true });
    await fire("agent_end", { messages });

    const store = new SignalStore(root);
    const [turn] = await store.list({ sessionId });
    expect(turn).toMatchObject({
      kind: "turn",
      sessionId,
      turnId: `t${userAt}`,
      model: "anthropic/claude",
      refs: { memories: ["global:MEMORY.md"], skills: ["report"], plugins: ["demo"] },
      counts: { toolCalls: 2, toolFailures: 1, fileWrites: 0, inputTokens: 10, outputTokens: 5 },
    });

    await store.record({ sessionId, turnId: `t${userAt}`, kind: "feedback", value: "down" });
    const lines = readFileSync(join(root, "evolution", "signals", `${dayKey(new Date())}.jsonl`), "utf8").trim().split("\n");
    const feedback = JSON.parse(lines.at(-1)!);
    expect(feedback).toMatchObject({ kind: "feedback", sessionId, turnId: `t${userAt}`, refs: { memories: ["global:MEMORY.md"] } });
  });

  it("records abort when the run was stopped", async () => {
    const { root, sessionId, fire } = setup(false);
    await fire("agent_start", {});
    await fire("agent_end", { messages: [messages[0], { ...messages[1], stopReason: "aborted" }] });
    expect((await new SignalStore(root).list({ sessionId })).map((s) => s.kind)).toEqual(["turn", "abort"]);
  });
});

describe("按预算召回 · 经验 refs (20261130-buddy B3-3)", () => {
  it("recalls lessons from the user's message, injects them and records their ids in the turn refs", async () => {
    const { root, sessionId, fire } = setup(false);
    mkdirSync(join(root, "evolution", "lessons"), { recursive: true });
    writeFileSync(join(root, "evolution", "lessons", "weekly.md"), "---\ntitle: 周报先给结论\nscope: global\nstatus: active\n---\n先写结论，再列细节。\n");
    const out = (await fire("before_agent_start", { systemPrompt: "base", messageType: "user", prompt: "帮我写本周周报" })) as { systemPrompt: string };
    expect(out.systemPrompt).toContain("### 相关经验");
    expect(out.systemPrompt).toContain("先写结论");
    await fire("agent_start", {});
    await fire("agent_end", { messages });
    const [turn] = await new SignalStore(root).list({ sessionId });
    expect(turn.refs.lessons).toEqual(["weekly"]);
  });
});
