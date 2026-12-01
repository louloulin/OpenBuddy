// @vitest-environment node
// 通用会话开关表 (20261130-buddy B1-11)：本会话关掉技能/插件，下一回合即不可用，其他会话不受影响。
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createSettings } from "@openbuddy/services/settings/settings";
import { PluginHookRunner } from "@openbuddy/services/plugins/hooks";
import { sessionOffOf, setSessionToggle } from "@openbuddy/services/plugins/session-toggles";
import { clearObservedSkills, observedSkills, sessionTogglesExtension, type SessionOff } from "../src/plugins/session-toggles";
import { pluginRuntimeExtension } from "../src/plugins/runtime-extension";

type Handler = (event: Record<string, unknown>, ctx: Record<string, unknown>) => unknown;

const dirs: string[] = [];
afterEach(() => {
  clearObservedSkills();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const skill = (name: string, baseDir: string) => ({ name, description: `${name} skill`, filePath: join(baseDir, "SKILL.md"), baseDir });
const pluginRoot = "/plugins/store/acme/1.0.0";
const allSkills = () => [skill("pdf", "/u/skills/pdf"), skill("docx", "/u/skills/docx"), skill("acme-report", join(pluginRoot, "skills", "acme-report"))];

function load(offFor: (id: string) => SessionOff | undefined) {
  const handlers = new Map<string, Handler>();
  sessionTogglesExtension(offFor)({ on: (name: string, handler: Handler) => handlers.set(name, handler) } as unknown as ExtensionAPI);
  const ctxOf = (id: string, notes: string[] = []) => ({ cwd: "/repo", sessionManager: { getSessionId: () => id }, ui: { notify: (msg: string) => notes.push(msg) } });
  const turn = (id: string) => {
    const event = { systemPromptOptions: { skills: allSkills() } };
    handlers.get("before_agent_start")!(event, ctxOf(id));
    return (event.systemPromptOptions.skills as Array<{ name: string }>).map((s) => s.name);
  };
  return { handlers, ctxOf, turn };
}

describe("通用会话开关表 (B1-11)", () => {
  it("settings 读写：关掉再打开即清空本会话条目", () => {
    const root = mkdtempSync(join(tmpdir(), "ob-toggles-"));
    dirs.push(root);
    const settings = createSettings(root, { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() });
    setSessionToggle(settings.config, "s1", "skill", "pdf", false);
    setSessionToggle(settings.config, "s1", "plugin", "acme", false);
    expect(sessionOffOf(settings.config, "s1")).toEqual({ skills: ["pdf"], plugins: ["acme"] });
    expect(sessionOffOf(settings.config, "s2")).toEqual({ skills: [], plugins: [] });
    setSessionToggle(settings.config, "s1", "skill", "pdf", true);
    setSessionToggle(settings.config, "s1", "plugin", "acme", true);
    expect(settings.config.read().sessionToggles?.s1).toBeUndefined();
  });

  it("关掉的技能下一回合不进系统提示；其他会话不受影响；插件按根目录屏蔽其技能", () => {
    const state: Record<string, SessionOff> = {};
    const { turn } = load((id) => state[id]);
    expect(turn("s1")).toEqual(["pdf", "docx", "acme-report"]);
    state.s1 = { skills: ["pdf"], skillRoots: [] };
    expect(turn("s1")).toEqual(["docx", "acme-report"]);
    expect(turn("s2")).toEqual(["pdf", "docx", "acme-report"]);
    state.s1 = { skills: [], skillRoots: [pluginRoot] };
    expect(turn("s1")).toEqual(["pdf", "docx"]);
    // The 开关表 still lists every skill the session had, including switched-off ones.
    expect(observedSkills("s1")?.map((s) => s.name)).toEqual(["pdf", "docx", "acme-report"]);
    delete state.s1;
    expect(turn("s1")).toEqual(["pdf", "docx", "acme-report"]);
  });

  it("/skill:名称 对已关闭技能不展开；读取已隐藏技能的 SKILL.md 被拦", () => {
    const state: Record<string, SessionOff> = { s1: { skills: ["pdf"], skillRoots: [] } };
    const { handlers, ctxOf, turn } = load((id) => state[id]);
    turn("s1");
    const notes: string[] = [];
    expect(handlers.get("input")!({ text: "/skill:pdf 合并这些文件" }, ctxOf("s1", notes))).toEqual({ action: "handled" });
    expect(notes[0]).toMatch(/pdf/);
    expect(handlers.get("input")!({ text: "/skill:docx" }, ctxOf("s1"))).toBeUndefined();
    expect(handlers.get("input")!({ text: "/skill:pdf" }, ctxOf("s2"))).toBeUndefined();
    expect(handlers.get("tool_call")!({ toolName: "read", input: { path: "/u/skills/pdf/SKILL.md" } }, ctxOf("s1"))).toEqual({ block: true, reason: expect.any(String) });
    expect(handlers.get("tool_call")!({ toolName: "read", input: { path: "/u/skills/docx/SKILL.md" } }, ctxOf("s1"))).toBeUndefined();
  });

  it("开关表读取出错不影响会话", () => {
    const { turn } = load(() => {
      throw new Error("broken");
    });
    expect(turn("s1")).toEqual(["pdf", "docx", "acme-report"]);
  });

  it("本会话关掉的插件，其 hooks 在这个会话不运行", async () => {
    const handlers = new Map<string, Handler>();
    const off: Record<string, string[]> = { s1: ["guard"] };
    pluginRuntimeExtension({
      resources: () => ({ skillPaths: [], promptPaths: [] }),
      hooks: () => new PluginHookRunner([{ pluginId: "guard", root: process.cwd(), event: "PreToolUse", command: "echo nope >&2; exit 2" }]),
      sessionOffPlugins: (id) => off[id] ?? [],
    })({ on: (name: string, handler: Handler) => handlers.set(name, handler) } as unknown as ExtensionAPI);
    const ctx = (id: string) => ({ cwd: process.cwd(), sessionManager: { getSessionId: () => id } });
    expect(await handlers.get("tool_call")!({ toolName: "bash", input: {} }, ctx("s1"))).toBeUndefined();
    expect(await handlers.get("tool_call")!({ toolName: "bash", input: {} }, ctx("s2"))).toMatchObject({ block: true });
    off.s1 = [];
    expect(await handlers.get("tool_call")!({ toolName: "bash", input: {} }, ctx("s1"))).toMatchObject({ block: true });
  });
});
