import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SkillInfo } from "@openbuddy/protocol/dto";
import { PluginService } from "../src/plugins/service";
import {
  applySkillRanking,
  buildSkillList,
  claudeSkillRoots,
  importClaudeSkills,
  rankSkills,
  setPreferredSkill,
  shadowedSkillDirs,
  type SkillCandidate,
} from "../src/plugins/skills";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ob-skills-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const put = (root: string, files: Record<string, string | object>) => {
  for (const [rel, content] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  }
  return root;
};
const skill = (name: string, extra = "") => `---\nname: ${name}\ndescription: d\n${extra}---\nbody`;

const candidate = (name: string, path: string, tier: SkillCandidate["tier"], enabled = true): SkillCandidate => ({ name, path, tier, enabled });

describe("Skills 打通 (B1-10 §7.1.6)", () => {
  it("同名按 项目 > 用户创建 > 市场 > 内置 排序，其余标 shadowedBy", () => {
    const ranked = rankSkills([
      candidate("pdf", "/b/pdf", "builtin"),
      candidate("pdf", "/m/pdf", "market"),
      candidate("pdf", "/p/pdf", "project"),
      candidate("pdf", "/u/pdf", "user"),
      candidate("solo", "/u/solo", "user"),
    ]);
    const pdf = ranked.filter((skill) => skill.name === "pdf");
    expect(pdf.map((skill) => skill.tier)).toEqual(["project", "user", "market", "builtin"]);
    expect(pdf[0]).toMatchObject({ active: true, path: "/p/pdf" });
    expect(pdf.slice(1).every((skill) => !skill.active && skill.shadowedBy === "/p/pdf")).toBe(true);
    expect(pdf[0].alternatives).toEqual(["/u/pdf", "/m/pdf", "/b/pdf"]);
    expect(ranked.find((skill) => skill.name === "solo")).toMatchObject({ active: true, alternatives: [] });
  });

  it("关闭的副本不遮蔽已启用副本；偏好优先", () => {
    const off = rankSkills([candidate("x", "/p/x", "project", false), candidate("x", "/m/x", "market")]);
    expect(off.find((skill) => skill.active)?.path).toBe("/m/x");
    const preferred = rankSkills([candidate("x", "/p/x", "project"), candidate("x", "/b/x", "builtin")], { x: "/b/x" });
    expect(preferred.find((skill) => skill.active)?.path).toBe("/b/x");
  });

  it("旧加载器与注册表同一目录只出现一次；插件技能带 pluginId / tier；可切换生效副本", () => {
    const service = new PluginService(join(dir, "plugins"));
    put(join(dir, "src-plugin"), { ".openbuddy-plugin/plugin.json": { name: "market-pack", version: "1.0.0" }, "skills/pdf/SKILL.md": skill("pdf") });
    service.install(join(dir, "src-plugin"), { origin: { kind: "marketplace", path: join(dir, "src-plugin") } });
    const mine = put(join(dir, "home-skills", "pdf"), { "SKILL.md": skill("pdf") });
    const linked = put(join(dir, "linked", "lint"), { "SKILL.md": skill("lint") });
    service.link({ id: "migrated-skill-lint", name: "lint", source: "skill", origin: { kind: "migrated", path: linked }, root: linked, skills: [{ name: "lint", path: linked }] });
    const legacy: SkillInfo[] = [
      { name: "pdf", path: mine, enabled: true, scope: "user" },
      { name: "lint", path: linked, enabled: true, scope: "user" },
    ];
    const cwd = join(dir, "work");
    mkdirSync(cwd);
    const list = buildSkillList(service, legacy, { cwd });
    expect(list.filter((skill) => skill.name === "lint")).toHaveLength(1);
    expect(list.find((skill) => skill.name === "lint")).toMatchObject({ pluginId: "migrated-skill-lint", tier: "user", active: true });
    const pdf = list.filter((skill) => skill.name === "pdf");
    expect(pdf).toHaveLength(2);
    expect(pdf[0]).toMatchObject({ tier: "user", active: true, path: mine });
    const marketCopy = pdf.find((skill) => skill.pluginId === "market-pack")!;
    expect(marketCopy).toMatchObject({ tier: "market", active: false, shadowedBy: mine });

    // 运行时只交出生效的一份：被覆盖的插件副本从 skillPaths 去掉。
    const ranked = applySkillRanking(service, service.resources(), legacy, { cwd });
    expect(ranked.skillPaths).not.toContain(marketCopy.path);

    // 切换到市场副本，并能还原。
    const switched = setPreferredSkill(service, legacy, { cwd }, "pdf", marketCopy.path);
    expect(switched.find((skill) => skill.name === "pdf" && skill.active)?.pluginId).toBe("market-pack");
    // B1-10 运行时收尾：生效的是注册表副本时，旧加载器那份被屏蔽，Pi 不会先加载它。
    const shadowed = shadowedSkillDirs(service, service.resources(), legacy, { cwd });
    expect(shadowed).toContain(realpathSync(mine));
    expect(shadowed).not.toContain(realpathSync(marketCopy.path!));
    expect(shadowed.some((path) => path === realpathSync(linked))).toBe(false);
    expect(() => setPreferredSkill(service, legacy, { cwd }, "pdf", join(dir, "nope"))).toThrow(/skill_not_found/);
    const reset = setPreferredSkill(service, legacy, { cwd }, "pdf");
    expect(reset.find((skill) => skill.name === "pdf" && skill.active)?.path).toBe(mine);
    // 还原后被屏蔽的是市场副本。
    expect(shadowedSkillDirs(service, service.resources(), legacy, { cwd })).toEqual([realpathSync(marketCopy.path!)]);
  });

  it("项目目录下的技能排在最前；agent_created 归为用户创建", () => {
    const service = new PluginService(join(dir, "plugins"));
    const cwd = join(dir, "repo");
    const project = put(join(cwd, ".pi", "skills", "deploy"), { "SKILL.md": skill("deploy") });
    put(join(dir, "src-plugin"), { ".openbuddy-plugin/plugin.json": { name: "ops", version: "1.0.0" }, "skills/deploy/SKILL.md": skill("deploy", "agent_created: true\n") });
    service.install(join(dir, "src-plugin"), { origin: { kind: "marketplace", path: join(dir, "src-plugin") } });
    const list = buildSkillList(service, [{ name: "deploy", path: project, enabled: true, scope: "repo" }], { cwd });
    expect(list.map((skill) => [skill.tier, skill.active])).toEqual([
      ["project", true],
      ["user", false],
    ]);
    expect(list[1].agentCreated).toBe(true);
  });

  it("用 fileHashes 判定 userEdited", () => {
    const service = new PluginService(join(dir, "plugins"));
    put(join(dir, "src-plugin"), { ".openbuddy-plugin/plugin.json": { name: "pack", version: "1.0.0" }, "skills/a/SKILL.md": skill("a"), "skills/b/SKILL.md": skill("b") });
    const record = service.install(join(dir, "src-plugin"));
    const cwd = join(dir, "w");
    mkdirSync(cwd);
    expect(buildSkillList(service, [], { cwd }).some((skill) => skill.userEdited)).toBe(false);
    const root = service.versionDir(record.id, record.version);
    writeFileSync(join(root, "skills", "a", "SKILL.md"), skill("a") + "\nedited");
    writeFileSync(join(root, "skills", "b", "notes.md"), "added");
    const list = buildSkillList(service, [], { cwd });
    expect(list.find((skill) => skill.name === "a")?.userEdited).toBe(true);
    expect(list.find((skill) => skill.name === "b")?.userEdited).toBe(true);
    writeFileSync(join(root, "skills", "a", "SKILL.md"), skill("a"));
    rmSync(join(root, "skills", "b", "notes.md"));
    expect(buildSkillList(service, [], { cwd }).some((skill) => skill.userEdited)).toBe(false);
  });

  it("导入 Claude Code 技能：原地登记、幂等、缺 SKILL.md 跳过", () => {
    const service = new PluginService(join(dir, "plugins"));
    const home = join(dir, "home");
    const cwd = join(dir, "proj");
    put(join(home, ".claude", "skills"), { "review/SKILL.md": skill("code-review"), "empty/readme.txt": "x" });
    put(join(cwd, ".claude", "skills"), { "review/SKILL.md": skill("code-review") });
    const roots = claudeSkillRoots(cwd, home);
    expect(roots.map((root) => root.scope)).toEqual(["user", "project"]);

    const first = importClaudeSkills(service, roots);
    expect(first.imported.map((item) => [item.id, item.already])).toEqual([
      ["claude-skill-code-review", false],
      ["claude-skill-p-code-review", false],
    ]);
    expect(first.skipped).toEqual([{ path: join(home, ".claude", "skills", "empty"), reason: "缺少 SKILL.md" }]);
    const record = service.get("claude-skill-code-review")!;
    expect(record.origin).toMatchObject({ kind: "import", importSource: "claude-skills" });
    expect(record.linked?.root).toBe(join(home, ".claude", "skills", "review"));

    service.setEnabled("claude-skill-code-review", false);
    const again = importClaudeSkills(service, roots);
    expect(again.imported.every((item) => item.already)).toBe(true);
    expect(service.get("claude-skill-code-review")?.enabled).toBe(false);

    // 项目副本优先于用户副本。
    const list = buildSkillList(service, [], { cwd });
    expect(list.find((skill) => skill.active)?.pluginId).toBe("claude-skill-p-code-review");
  });
});
