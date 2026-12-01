// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryService, MEMORY_INJECT_CHARS } from "../src/memory/memory";
import type { Settings } from "../src/settings/settings";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function setup(trusted = false) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "openbuddy-memory-"));
  dirs.push(root);
  const pi = join(root, "pi");
  mkdirSync(pi);
  const cwd = join(root, "workspace");
  mkdirSync(join(cwd, ".pi", "memory"), { recursive: true });
  writeFileSync(join(cwd, ".pi", "memory", "PROJECT.md"), "# 项目约定\n\n- 使用 pnpm\n");
  const memory = new MemoryService({ dir: pi } as Settings, () => trusted);
  return { root, pi, cwd, memory };
}

describe("memory service (pii W5.1–W5.3)", () => {
  it("saves, lists, reads and deletes a global note", async () => {
    const { memory } = setup();
    await memory.save("global", "notes/tone.md", "# 语气\n\n- 简洁\n");
    const list = await memory.list();
    expect(list.map((e) => `${e.scope}/${e.path}`)).toEqual(["global/notes/tone.md"]);
    expect(await memory.get("global", "notes/tone.md")).toContain("简洁");
    await memory.delete("global", "notes/tone.md");
    expect(await memory.list()).toEqual([]);
  });

  it("gates workspace memory on folder trust", async () => {
    const untrusted = setup(false);
    expect(await untrusted.memory.list(untrusted.cwd)).toEqual([]);
    await expect(untrusted.memory.save("workspace", "x.md", "x", untrusted.cwd)).rejects.toThrow("memory_trust_required");
    const trusted = setup(true);
    expect((await trusted.memory.list(trusted.cwd)).map((e) => e.path)).toEqual(["PROJECT.md"]);
    expect(await trusted.memory.get("workspace", "PROJECT.md", trusted.cwd)).toContain("pnpm");
  });

  it("rejects paths that escape the memory directory or are not markdown", async () => {
    const { memory } = setup();
    await expect(memory.save("global", "../escape.md", "x")).rejects.toThrow("memory_invalid_path");
    await expect(memory.save("global", "/etc/passwd.md", "x")).rejects.toThrow("memory_invalid_path");
    await expect(memory.save("global", "note.txt", "x")).rejects.toThrow("memory_invalid_path");
  });

  it("ob_remember appends a dated bullet to MEMORY.md", async () => {
    const { memory, root } = setup();
    await memory.remember("周报要列风险和下一步", "周报格式偏好");
    await memory.remember("回答尽量简洁");
    // B3-2: global memory moved from <appData>/pi/memory to <appData>/memory.
    const file = readFileSync(join(root, "memory", "MEMORY.md"), "utf8");
    expect(file).toContain("**周报格式偏好**：周报要列风险和下一步");
    expect(file).toContain("回答尽量简洁");
    expect((await memory.list()).map((e) => e.path)).toEqual(["MEMORY.md"]);
  });

  it("injects global memory, plus trusted workspace memory, within the budget", async () => {
    const { memory } = setup(true);
    await memory.remember("用户偏好中文回答");
    const injected = await memory.injection();
    // Without a cwd only global memory is injected.
    expect(injected).toContain("用户偏好中文回答");
    await memory.save("global", "long.md", "x".repeat(MEMORY_INJECT_CHARS));
    const truncated = await memory.injection();
    expect(truncated).toContain("还有更多记忆未展示");
  });

  it("rewrite merges notes into MEMORY.md without duplicates and is idempotent", async () => {
    const { memory, root } = setup();
    const pi = root; // new global location: <appData>/memory
    await memory.save("global", "a.md", "- 简洁\n- 中文\n");
    await memory.save("global", "b.md", "- 中文\n- 列风险\n");
    await memory.save("global", "MEMORY.md", "- 简洁\n");
    const first = await memory.rewrite();
    expect(first.kept).toBe(3);
    const merged = readFileSync(join(pi, "memory", "MEMORY.md"), "utf8");
    expect(merged.match(/- 中文/g)).toHaveLength(1);
    expect(merged).toContain("- 列风险");
    expect(existsSync(join(pi, "memory", "a.md"))).toBe(false);
    const second = await memory.rewrite();
    expect(second.kept).toBe(3);
  });
});

describe("memory service · three layers and legacy paths (20261130-buddy B3-2)", () => {
  const at = new Date(2026, 10, 30, 9, 5);

  it("reads <cwd>/.pi/memory as a read-only fallback and prefers .openbuddy/memory", async () => {
    const { memory, cwd } = setup(true);
    const [legacy] = await memory.list(cwd);
    expect(legacy).toMatchObject({ scope: "workspace", path: "PROJECT.md", legacy: true });
    await memory.save("workspace", "PROJECT.md", "# 项目约定\n\n- 使用 pnpm 9\n", cwd);
    expect(readFileSync(join(cwd, ".openbuddy", "memory", "PROJECT.md"), "utf8")).toContain("pnpm 9");
    // The old file is never rewritten.
    expect(readFileSync(join(cwd, ".pi", "memory", "PROJECT.md"), "utf8")).not.toContain("pnpm 9");
    const list = await memory.list(cwd);
    expect(list).toHaveLength(1);
    expect(list[0].legacy).toBeFalsy();
  });

  it("deleting a legacy note hides it without touching the old file", async () => {
    const { memory, cwd } = setup(true);
    await memory.delete("workspace", "PROJECT.md", cwd);
    expect(await memory.list(cwd)).toEqual([]);
    expect(existsSync(join(cwd, ".pi", "memory", "PROJECT.md"))).toBe(true);
  });

  it("reads and saves the user profile and its switch", async () => {
    const { memory, root } = setup();
    expect(await memory.profile()).toMatchObject({ content: "", enabled: true });
    const saved = await memory.saveProfile({ content: "## 工作背景\n测试岗位\n\n## 偏好与习惯\n简洁\n" });
    expect(saved.sections["工作背景"]).toContain("测试岗位");
    expect(saved.sections["偏好与习惯"]).toContain("简洁");
    expect(readFileSync(join(root, "memory", "profile.md"), "utf8")).toContain("测试岗位");
    expect((await memory.injectionDetail())?.refs).toContain("global:profile.md");
    const off = await memory.saveProfile({ enabled: false });
    expect(off.enabled).toBe(false);
    expect(JSON.parse(readFileSync(join(root, "evolution", "settings.json"), "utf8")).profileEnabled).toBe(false);
    expect((await memory.injectionDetail())?.refs ?? []).not.toContain("global:profile.md");
  });

  it("appends one line to today's workspace journal (trusted folders only)", async () => {
    const trusted = setup(true);
    const path = await trusted.memory.appendJournal(trusted.cwd, "修改了 report.md", at);
    expect(path).toBe("2026-11-30.md");
    await trusted.memory.appendJournal(trusted.cwd, "修改了 data.xlsx", new Date(2026, 10, 30, 10, 0));
    const lines = readFileSync(join(trusted.cwd, ".openbuddy", "memory", "2026-11-30.md"), "utf8").trim().split("\n");
    expect(lines[0]).toBe("# 2026-11-30");
    expect(lines.filter((l) => l.startsWith("- "))).toEqual(["- 09:05 修改了 report.md", "- 10:00 修改了 data.xlsx"]);

    const untrusted = setup(false);
    expect(await untrusted.memory.appendJournal(untrusted.cwd, "修改了 x.md", at)).toBeUndefined();
    expect(existsSync(join(untrusted.cwd, ".openbuddy"))).toBe(false);
  });

  it("injects workspace MEMORY.md, recent journals and the write rule with note refs", async () => {
    const { memory, cwd } = setup(true);
    await memory.save("workspace", "MEMORY.md", "- 构建命令 pnpm build\n", cwd);
    await memory.appendJournal(cwd, "修改了 a.md", at);
    const detail = await memory.injectionDetail(cwd);
    expect(detail?.text).toContain("构建命令 pnpm build");
    expect(detail?.text).toContain("修改了 a.md");
    expect(detail?.text).toContain("工作区记忆的写入规则");
    expect(detail?.text).toContain(".openbuddy/memory/");
    expect(detail?.refs).toEqual(expect.arrayContaining(["workspace:MEMORY.md", "workspace:2026-11-30.md", "workspace:PROJECT.md"]));
  });

  it("does not inject workspace memory or the rule for untrusted folders", async () => {
    const { memory, cwd } = setup(false);
    await memory.remember("偏好中文");
    const detail = await memory.injectionDetail(cwd);
    expect(detail?.text).not.toContain("工作区记忆的写入规则");
    expect(detail?.refs).toEqual(["global:MEMORY.md"]);
  });
});
