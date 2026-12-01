// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginService } from "../src/plugins/service";
import { bumpPatch, promoteSkillVersion, readSkillFile } from "../src/plugins/versions";

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ORIGINAL = "---\nname: foo\nversion: 1.0.0\ndescription: 示例技能\n---\n\n原始正文\n";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "openbuddy-versions-"));
  roots.push(root);
  const src = join(root, "src", "demo");
  mkdirSync(join(src, ".openbuddy-plugin"), { recursive: true });
  mkdirSync(join(src, "skills", "foo"), { recursive: true });
  writeFileSync(join(src, ".openbuddy-plugin", "plugin.json"), JSON.stringify({ name: "demo", version: "1.0.0" }));
  writeFileSync(join(src, "skills", "foo", "SKILL.md"), ORIGINAL);
  const service = new PluginService(join(root, "plugins"), { registerFromPack: () => ({ installed: [] }), toggle: () => {}, delete: () => {} });
  service.install(src);
  return { root, service };
}

describe("skill patch → plugin version (20261130-buddy B3-6)", () => {
  it("bumpPatch increments the patch component", () => {
    expect(bumpPatch("1.2.3")).toBe("1.2.4");
    expect(bumpPatch("0.0.0")).toBe("0.0.1");
    expect(bumpPatch("garbage")).toBe("0.0.1");
  });

  it("promotes a skill patch to a new version and can roll back byte-for-byte", () => {
    const { service } = setup();
    expect(service.get("demo")?.version).toBe("1.0.0");

    const next = "---\nname: foo\nversion: 1.0.1\ndescription: 示例技能\n---\n\n改好的正文\n";
    const result = promoteSkillVersion(service, { pluginId: "demo", skillPath: "skills/foo/SKILL.md", content: next, reason: "A/B ≥ 门槛" });
    expect(result).toMatchObject({ fromVersion: "1.0.0", toVersion: "1.0.1" });

    const record = service.get("demo")!;
    expect(record.version).toBe("1.0.1");
    expect(record.versions).toEqual(["1.0.0", "1.0.1"]);
    expect(readSkillFile(service, "demo", "skills/foo/SKILL.md")).toContain("改好的正文");

    service.rollback("demo", "1.0.0");
    expect(service.get("demo")?.version).toBe("1.0.0");
    expect(readSkillFile(service, "demo", "skills/foo/SKILL.md")).toBe(ORIGINAL);
  });

  it("refuses to overwrite a skill the user edited (user_edited protection)", () => {
    const { service } = setup();
    const active = join(service.versionDir("demo", "1.0.0"), "skills", "foo", "SKILL.md");
    writeFileSync(active, "---\nname: foo\nversion: 1.0.0\n---\n\n用户手动改过\n");
    expect(() => promoteSkillVersion(service, { pluginId: "demo", skillPath: "skills/foo/SKILL.md", content: "x" })).toThrow("plugin_user_edited");
    // Active version is untouched.
    expect(readFileSync(active, "utf8")).toContain("用户手动改过");
    expect(service.get("demo")?.version).toBe("1.0.0");
  });
});
