// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryService } from "../src/memory/memory";
import { importPrompt, mergeImport, parseImport, sensitive } from "../src/memory/memory-import";
import { LESSONS_INJECT_CHARS, parseLesson, rankLessons, selectLessons, tokenize } from "../src/evolution/lessons-recall";
import { memoryImportPayload, isMemoryImportCommand } from "@openbuddy/protocol/memory-import";
import { PROFILE_MAX_CHARS, PROFILE_SECTIONS, USER_RULES_MAX_CHARS } from "@openbuddy/protocol/evolution";
import type { Settings } from "../src/settings/settings";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function setup() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "openbuddy-recall-"));
  dirs.push(root);
  const pi = join(root, "pi");
  mkdirSync(pi);
  const memory = new MemoryService({ dir: pi } as Settings, () => false, () => new Date("2026-11-30T08:00:00Z"));
  return { root, memory };
}
function lesson(root: string, id: string, fm: Record<string, string>, body: string) {
  const dir = join(root, "evolution", "lessons");
  mkdirSync(dir, { recursive: true });
  const head = Object.entries(fm).map(([k, v]) => `${k}: ${v}`).join("\n");
  writeFileSync(join(dir, `${id}.md`), `---\n${head}\n---\n${body}\n`);
}

describe("lessons recall (B3-3)", () => {
  it("tokenizes CJK as unigrams + bigrams and latin as words", () => {
    expect(tokenize("周报 Excel")).toEqual(["周", "报", "周报", "excel"]);
  });

  it("parses front matter, defaulting unknown status to candidate", () => {
    const l = parseLesson("a", "---\ntitle: 周报先给结论\nscope: global\nstatus: active\nsource_sessions: [s1, s2]\n---\n先写结论再列细节");
    expect(l).toMatchObject({ id: "a", title: "周报先给结论", status: "active", sourceSessions: ["s1", "s2"], body: "先写结论再列细节" });
    expect(parseLesson("b", "---\nstatus: weird\n---\nx")?.status).toBe("candidate");
    expect(parseLesson("c", "---\ntitle: t\n---\n")).toBeUndefined();
  });

  it("ranks by BM25 and injects only active lessons whose scope applies, within the budget", () => {
    const mk = (id: string, title: string, scope: string, status = "active", body = title) =>
      parseLesson(id, `---\ntitle: ${title}\nscope: ${scope}\nstatus: ${status}\n---\n${body}`)!;
    const lessons = [
      mk("report", "周报先给结论", "global"),
      mk("excel", "Excel 公式先校验", "global"),
      mk("draft", "周报草稿", "global", "candidate"),
      mk("ws", "周报放在 docs 目录", "workspace"),
      mk("expert", "法务审查列条款号", "expert:legal"),
    ];
    expect(rankLessons(lessons, "Excel 公式")[0].lesson.id).toBe("excel");
    expect(rankLessons(lessons, "帮我写周报").map((r) => r.lesson.id)).not.toContain("excel");
    const plain = selectLessons(lessons, { text: "帮我写周报" })!;
    expect(plain.ids).toEqual(["report"]);
    expect(plain.text).toContain("### 相关经验");
    // expert-scoped lessons apply to that expert even without a keyword hit, and come first.
    expect(selectLessons(lessons, { text: "帮我写周报", expertId: "legal", workspace: true })!.ids).toEqual(["expert", "ws", "report"]);
    expect(selectLessons(lessons, { text: "无关" })).toBeUndefined();
    const long = [mk("l1", "周报长", "global", "active", "周报".repeat(3000)), mk("l2", "周报短", "global")];
    const bounded = selectLessons(long, { text: "周报" })!;
    expect(bounded.text.length).toBeLessThanOrEqual(LESSONS_INJECT_CHARS + 80);
  });

  it("injectionDetail recalls lessons from the first user message and reports their ids", async () => {
    const { root, memory } = setup();
    lesson(root, "weekly", { title: "周报先给结论", scope: "global", status: "active" }, "先写结论，再列细节。");
    lesson(root, "old", { title: "周报用表格", scope: "global", status: "retired" }, "用表格。");
    await memory.save("global", "MEMORY.md", `# 记忆\n\n${"- 旧规则\n".repeat(800)}- 最新规则\n`);
    const detail = (await memory.injectionDetail(undefined, { query: "帮我写本周周报" }))!;
    expect(detail.lessons).toEqual(["weekly"]);
    expect(detail.text).toContain("先写结论");
    expect(detail.text).not.toContain("用表格");
    // user rules are bounded to 4,000 characters, keeping the newest (last) lines.
    const rules = detail.text.slice(detail.text.indexOf("### 用户规则"));
    expect(rules).toContain("最新规则");
    expect(rules.indexOf("### 相关经验") - 0).toBeLessThan(USER_RULES_MAX_CHARS + 100);
    expect(detail.refs).toContain("global:MEMORY.md");
    expect((await memory.injectionDetail(undefined, {}))!.lessons).toEqual([]);
  });
});

describe("remember / forget (B3-9)", () => {
  it("removes exactly the line ob_remember wrote and leaves the rest unchanged", async () => {
    const { root, memory } = setup();
    const a = await memory.remember("周报用三段式", "周报");
    const b = await memory.remember("回复用中文");
    expect(a.line).toBe("- **周报**：周报用三段式（2026-11-30）");
    expect(await memory.forget(a.line)).toEqual({ removed: true });
    const after = readFileSync(join(root, "memory", "MEMORY.md"), "utf8");
    expect(after).toContain(b.line);
    expect(after).not.toContain("三段式");
    expect(await memory.forget(a.line)).toEqual({ removed: false });
  });
});

describe("memory import (B3-8)", () => {
  it("builds a prompt per source asking for the four sections and no secrets", () => {
    for (const source of ["chatgpt", "claude", "workbuddy"] as const) {
      const prompt = importPrompt(source);
      for (const name of PROFILE_SECTIONS) expect(prompt).toContain(`## ${name}`);
      expect(prompt).toContain("密码");
      expect(prompt).not.toMatch(/ob_|pi\/|SKILL\.md|agent/);
    }
  });

  it("parses headings, aliases and bullets; drops sensitive lines", () => {
    const parsed = parseImport([
      "```markdown",
      "## 工作背景",
      "- 用户是产品经理",
      "- 邮箱 someone@example.com",
      "## Preferences",
      "1. 偏好简洁的回复",
      "**当前关注**",
      "- 在做定价方案",
      "## 近期动态",
      "- 无",
      "- 手机 13812345678",
      "```",
    ].join("\n"));
    expect(parsed.工作背景).toEqual(["用户是产品经理"]);
    expect(parsed.偏好与习惯).toEqual(["偏好简洁的回复"]);
    expect(parsed.当前关注).toEqual(["在做定价方案"]);
    expect(parsed.近期动态).toBeUndefined();
    expect(parsed.skipped).toBe(2);
    expect(sensitive("密码：abc123")).toBe(true);
    expect(sensitive("喜欢喝咖啡")).toBe(false);
  });

  it("merges with dedupe, replaces per section, and keeps the profile within budget", () => {
    const current = { 工作背景: "- 用户是产品经理", 偏好与习惯: "- 喜欢表格", 当前关注: "", 近期动态: "" };
    const merged = mergeImport(current, { 工作背景: ["用户是产品经理。", "在 B2B 公司"], 偏好与习惯: ["回复用中文"] }, "merge");
    expect(merged.updated).toEqual(["工作背景", "偏好与习惯"]);
    expect(merged.content).toContain("- 喜欢表格\n- 回复用中文");
    expect(merged.skipped).toBe(1);
    const replaced = mergeImport(current, { 偏好与习惯: ["回复用中文"] }, "replace");
    expect(replaced.content).not.toContain("喜欢表格");
    expect(replaced.content).toContain("用户是产品经理");
    const huge = mergeImport(current, { 当前关注: Array.from({ length: 100 }, (_, i) => `关注事项编号 ${i} 的详细说明`) }, "merge");
    expect(huge.content.length).toBeLessThanOrEqual(PROFILE_MAX_CHARS);
    expect(huge.content).toContain("编号 99");
  });

  it("importProfile writes profile.md through the service", async () => {
    const { memory } = setup();
    const result = await memory.importProfile("chatgpt", "## 工作背景\n- 用户是数据分析师\n## 偏好与习惯\n- 先给结论");
    expect(result.updated).toEqual(["工作背景", "偏好与习惯"]);
    expect(result.profile.sections.工作背景).toContain("数据分析师");
    const again = await memory.importProfile("chatgpt", "## 工作背景\n- 用户是数据分析师");
    expect(again.updated).toEqual([]);
  });

  it("validates command payloads", () => {
    expect(isMemoryImportCommand("memory_import_apply")).toBe(true);
    expect(() => memoryImportPayload("memory_import_prompt", { source: "gemini" })).toThrow("invalid_payload: source");
    expect(() => memoryImportPayload("memory_import_apply", { source: "claude", text: "" })).toThrow("invalid_payload: text");
    expect(() => memoryImportPayload("memory_import_apply", { source: "claude", text: "x", mode: "all" })).toThrow("invalid_payload: mode");
    expect(() => memoryImportPayload("memory_remember_undo", { line: "" })).toThrow("invalid_payload: line");
    expect(() => memoryImportPayload("memory_import_apply", { source: "workbuddy", text: "## 工作背景\n- x", mode: "replace" })).not.toThrow();
  });
});
