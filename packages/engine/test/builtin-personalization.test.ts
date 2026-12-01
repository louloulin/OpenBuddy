// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_PERSONALIZATION, REPLY_STYLES } from "@openbuddy/protocol/agent-settings";
import { PiSettingsStore } from "@openbuddy/services/settings/pi-settings";
import { BUILTIN_EXTENSIONS } from "../src/builtin/index.js";
import { PERSONALIZATION_HEADING, REPLY_STYLE_PROMPTS, personalizationBuiltin, personalizationPrompt } from "../src/builtin/personalization.js";
import type { EngineContext } from "../src/engine-context.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** Runs the built-in's `before_agent_start` handler against a real pi-settings store. */
function harness() {
  const dir = mkdtempSync(join(tmpdir(), "ob-personalization-"));
  dirs.push(dir);
  const store = new PiSettingsStore(dir);
  const engine = { settings: { pi: store } } as unknown as EngineContext;
  let handler: ((event: { systemPrompt: string }) => { systemPrompt: string } | undefined) | undefined;
  const pi = { on: (name: string, fn: typeof handler) => { if (name === "before_agent_start") handler = fn; } };
  (personalizationBuiltin.create({ engine, sessionId: "s", cwd: dir }) as unknown as (p: typeof pi) => void)(pi);
  return { store, run: (base = "BASE") => handler!({ systemPrompt: base })?.systemPrompt };
}

describe("personalization built-in (B1-8)", () => {
  it("is registered and appends nothing while everything is default", () => {
    expect(BUILTIN_EXTENSIONS.some((b) => b.id === "personalization")).toBe(true);
    expect(personalizationPrompt(DEFAULT_PERSONALIZATION)).toBe("");
    expect(harness().run()).toBeUndefined();
  });

  it("changing the reply style puts the matching section into the system prompt", () => {
    const { store, run } = harness();
    for (const style of REPLY_STYLES.filter((s) => s !== "default")) {
      store.update({ personalization: { replyStyle: style } });
      const prompt = run()!;
      expect(prompt.startsWith("BASE\n\n")).toBe(true);
      expect(prompt).toContain(PERSONALIZATION_HEADING);
      expect(prompt).toContain(REPLY_STYLE_PROMPTS[style as keyof typeof REPLY_STYLE_PROMPTS]);
      for (const other of REPLY_STYLES.filter((s) => s !== "default" && s !== style))
        expect(prompt).not.toContain(REPLY_STYLE_PROMPTS[other as keyof typeof REPLY_STYLE_PROMPTS]);
    }
    store.update({ personalization: { replyStyle: "default" } });
    expect(run()).toBeUndefined();
  });

  it("injects names, instructions, persona and concise mode", () => {
    const { store, run } = harness();
    store.update({ personalization: { userCallName: "老板", assistantName: "小 Buddy", instructions: "周报用表格", persona: "资深分析师", concise: true } });
    const prompt = run()!;
    expect(prompt).toContain("称呼用户为「老板」");
    expect(prompt).toContain("你的名字是「小 Buddy」");
    expect(prompt).toContain("<user_instructions>\n周报用表格\n</user_instructions>");
    expect(prompt).toContain("<assistant_persona>\n资深分析师\n</assistant_persona>");
    expect(prompt).toContain("简洁模式");
  });
});
