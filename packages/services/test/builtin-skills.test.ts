import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { PluginService } from "../src/plugins/service";
import { BUILTIN_WORKBUDDY_PLUGIN_ID, materializeBuiltinSkills, registerBuiltinSkills } from "../src/plugins/builtin-skills";
import { buildSkillList } from "../src/plugins/skills";

const sourceRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "builtin-skills");
const roots: string[] = [];
const tempRoot = () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-builtin-skills-"));
  roots.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const service = (root: string) =>
  new PluginService(root, { registerFromPack: () => ({ installed: [] }), toggle: () => {}, delete: () => {} }, { builtinMarketplace: false });

describe("builtin WorkBuddy skills", () => {
  it("materializes every skill directory into <plugins>/builtin", () => {
    const root = tempRoot();
    const { dir, skills } = materializeBuiltinSkills(root, sourceRoot);
    expect(skills.length).toBeGreaterThan(20);
    expect(dir).toContain(join("builtin", BUILTIN_WORKBUDDY_PLUGIN_ID));
    expect(skills.every((skill) => skill.path.includes(join("skills", skill.name)))).toBe(true);
  });

  it("registers as a linked, trusted builtin plugin and lists builtin-tier skills", () => {
    const root = tempRoot();
    const svc = service(root);
    registerBuiltinSkills(svc, sourceRoot);
    const record = svc.get(BUILTIN_WORKBUDDY_PLUGIN_ID);
    expect(record?.enabled).toBe(true);
    expect(record?.trusted).toBe(true);
    expect(record?.linked?.skills.length).toBeGreaterThan(20);
    expect(svc.resources().skillPaths.length).toBe(record?.linked?.skills.length);
    const list = buildSkillList(svc, [], { cwd: tempRoot() });
    expect(list.filter((skill) => skill.tier === "builtin").length).toBeGreaterThan(20);
    expect(list.every((skill) => skill.pluginId === BUILTIN_WORKBUDDY_PLUGIN_ID)).toBe(true);
  });

  it("is a no-op without a source root", () => {
    const svc = service(tempRoot());
    expect(() => registerBuiltinSkills(svc, undefined)).not.toThrow();
    expect(svc.list()).toHaveLength(0);
  });
});
