import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PluginService, type PluginMcpBridge } from "../src/plugins/service";
import {
  MIGRATED_MCP_ID,
  MIGRATED_PROMPTS_ID,
  diffInventory,
  legacyInventory,
  migrateLegacy,
  migrationFailure,
  registryInventory,
  retireLegacyLoaders,
  type LegacySources,
} from "../src/plugins/migrate";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ob-migrate-"));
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

const skill = (name: string) => `---\nname: ${name}\ndescription: d\n---\nbody`;

class FakeMcp implements PluginMcpBridge {
  servers: Record<string, { enabled: boolean }> = {};
  registerFromPack(servers: Array<{ name: string; config: Record<string, unknown> }>) {
    const installed = servers.filter((s) => !this.servers[s.name]).map((s) => s.name);
    for (const name of installed) this.servers[name] = { enabled: false };
    return { installed, skipped: [] };
  }
  toggle(name: string, enabled: boolean) {
    if (!this.servers[name]) throw Error("missing");
    this.servers[name].enabled = enabled;
  }
  delete(name: string) {
    delete this.servers[name];
  }
  list() {
    return Object.entries(this.servers).map(([name, s]) => ({ name, enabled: s.enabled }));
  }
}

/** A realistic pre-plugin data dir: two packs, a Pi package, manual skills, my prompts, manual MCP, extensions. */
function legacyFixture(mcp: FakeMcp): LegacySources {
  const pi = join(dir, "pi");
  // Pack "research": two skills (one switched off), one prompt, one MCP (enabled by the user).
  put(join(pi, "capability-packs", "research"), {
    "pack.json": {
      schemaVersion: 1,
      id: "research",
      name: "研究助手",
      installedAt: 1,
      enabled: true,
      requires: [],
      contributions: [
        { kind: "skill", name: "deep-read", enabled: true },
        { kind: "skill", name: "cite", enabled: false },
        { kind: "prompt", name: "summarize", enabled: true },
        { kind: "mcp", name: "scholar", enabled: true },
      ],
      skipped: [],
    },
    "skills/deep-read/SKILL.md": skill("deep-read"),
    "skills/cite/SKILL.md": skill("cite"),
  });
  // Pack "draft": switched off as a whole.
  put(join(pi, "capability-packs", "draft"), {
    "pack.json": { schemaVersion: 1, id: "draft", name: "草稿", installedAt: 2, enabled: false, requires: [], contributions: [{ kind: "skill", name: "outline", enabled: false }], skipped: [] },
    "skills/outline/SKILL.md": skill("outline"),
  });
  put(join(pi, "prompts"), { "summarize.md": "summarize $1", "standup.md": "my standup", "old.md.disabled": "off" });
  // Manual skill directory with two skills + one single-skill path.
  put(join(dir, "my-skills"), { "alpha/SKILL.md": skill("alpha"), "beta/SKILL.md": skill("beta") });
  put(join(dir, "solo"), { "SKILL.md": skill("solo") });
  // Pi package with a skill, a prompt and an extension.
  const pkg = put(join(dir, "pkgs", "pi-tools"), {
    "package.json": { name: "pi-tools", version: "1.2.0", pi: { skills: ["skills"], prompts: ["prompts"], extensions: ["ext/index.js"] } },
    "skills/lint/SKILL.md": skill("lint"),
    "prompts/review.md": "review",
    "ext/index.js": "export default () => {}",
  });
  const ext = put(join(dir, "ext"), { "a.js": "export default () => {}", "b.js": "export default () => {}" });
  mcp.servers = { scholar: { enabled: true }, github: { enabled: true }, notes: { enabled: false } };
  const config = put(join(dir, "config"), { "openbuddy.json": { skillPaths: [] }, "mcp.json": { mcpServers: {} }, "pi-settings.json": { pi: { packages: ["npm:pi-tools"] } } });
  return {
    piDir: pi,
    skillPaths: [join(pi, "capability-packs", "research", "skills"), join(pi, "capability-packs", "draft", "skills"), join(dir, "my-skills"), join(dir, "solo")],
    disabledSkills: ["cite", "outline", "beta"],
    extensionPaths: [join(ext, "a.js"), join(ext, "b.js")],
    extensionDisabled: [join(ext, "b.js")],
    extensionsEnabled: true,
    piPackages: ["npm:pi-tools"],
    resolvePackage: (source) => (source === "npm:pi-tools" ? pkg : undefined),
    mcpServers: mcp.list(),
    snapshotFiles: [join(config, "openbuddy.json"), join(config, "mcp.json"), join(config, "pi-settings.json")],
    cwd: dir,
  };
}

describe("旧路径迁移 (B1-2 §7.1.10)", () => {
  it("迁移前后可用技能、命令、MCP、扩展逐项相等", () => {
    const mcp = new FakeMcp();
    const sources = legacyFixture(mcp);
    const service = new PluginService(join(dir, "plugins"), mcp);
    const before = legacyInventory(sources);
    expect(before).toEqual({
      skills: ["alpha", "deep-read", "lint", "solo"],
      commands: ["review", "standup", "summarize"],
      mcp: ["github", "scholar"],
      extensions: [join(dir, "ext", "a.js"), join(dir, "pkgs", "pi-tools", "ext", "index.js")].sort(),
    });

    const result = migrateLegacy(service, sources, { now: 1000 });
    expect(result.status).toBe("migrated");
    const after = registryInventory(service, mcp.list(), dir);
    expect(diffInventory(before, after)).toEqual({
      skills: { missing: [], extra: [] },
      commands: { missing: [], extra: [] },
      mcp: { missing: [], extra: [] },
      extensions: { missing: [], extra: [] },
    });
    expect(after).toEqual(before);

    // Every MCP server now belongs to a plugin; MCP switches untouched by the migration.
    const owners = service.mcpOwners();
    expect(owners.get("scholar")).toBe("migrated-pack-research");
    expect(owners.get("github")).toBe(MIGRATED_MCP_ID);
    expect(owners.get("notes")).toBe(MIGRATED_MCP_ID);
    expect(mcp.servers).toEqual({ scholar: { enabled: true }, github: { enabled: true }, notes: { enabled: false } });

    const plugins = service.registry.read().plugins;
    expect(plugins["migrated-pack-research"].disabledComponents).toEqual(["skills/cite"]);
    expect(plugins["migrated-pack-draft"].enabled).toBe(false);
    expect(plugins["migrated-skill-beta"].enabled).toBe(false);
    expect(plugins["migrated-pi-pi-tools"]).toMatchObject({ source: "pi-package", version: "1.2.0", trusted: true });
    expect(plugins[MIGRATED_PROMPTS_ID].origin.kind).toBe("user");
    // 我的命令 holds the user's own prompt; the pack keeps its own.
    expect(service.manifest(MIGRATED_PROMPTS_ID).commandNames).toEqual(["standup"]);
    expect(service.manifest("migrated-pack-research").commandNames).toEqual(["summarize"]);

    // Old files are left exactly where they were; the snapshot holds the pre-migration copies.
    expect(existsSync(join(sources.piDir, "capability-packs", "research", "skills", "cite", "SKILL.md"))).toBe(true);
    expect(readFileSync(join(sources.piDir, "prompts", "standup.md"), "utf8")).toBe("my standup");
    const backup = (result as { state: { backup: string } }).state.backup;
    expect(existsSync(join(backup, "prompts", "summarize.md"))).toBe(true);
    expect(existsSync(join(backup, "capability-packs", "research", "pack.json"))).toBe(true);
    expect(existsSync(join(backup, "config", "pi-settings.json"))).toBe(true);
  });

  it("旧加载器仍在服务时 resources() 不重复交出迁移插件；退役后接管", () => {
    const mcp = new FakeMcp();
    const sources = legacyFixture(mcp);
    const service = new PluginService(join(dir, "plugins"), mcp);
    migrateLegacy(service, sources, { now: 1 });
    expect(service.resources()).toEqual({ skillPaths: [], promptPaths: [], extensionPaths: [], themePaths: [] });
    retireLegacyLoaders(service);
    expect(service.resources().skillPaths.length).toBeGreaterThan(0);
  });

  it("幂等：重复执行跳过；force 重跑不改用户开关", () => {
    const mcp = new FakeMcp();
    const sources = legacyFixture(mcp);
    const service = new PluginService(join(dir, "plugins"), mcp);
    expect(migrateLegacy(service, sources, { now: 1 }).status).toBe("migrated");
    const first = service.registry.read();
    expect(migrateLegacy(service, sources, { now: 2 }).status).toBe("skipped");
    service.setComponentEnabled("migrated-pack-research", "skills/deep-read", false);
    const again = migrateLegacy(service, sources, { now: 3, force: true });
    expect(again.status).toBe("migrated");
    const second = service.registry.read();
    expect(Object.keys(second.plugins).sort()).toEqual(Object.keys(first.plugins).sort());
    expect(second.plugins["migrated-pack-research"].disabledComponents).toEqual(["skills/cite", "skills/deep-read"]);
    expect(second.migration?.plugins).toEqual(first.migration?.plugins);
  });

  it("故意让一步失败：不写注册表，旧路径照常可用，可重试", () => {
    const mcp = new FakeMcp();
    const sources = legacyFixture(mcp);
    const service = new PluginService(join(dir, "plugins"), mcp);
    const before = legacyInventory(sources);
    const failed = migrateLegacy(service, sources, {
      now: 5,
      beforeStep: (step) => {
        if (step === "mcp") throw Error("boom");
      },
    });
    expect(failed).toMatchObject({ status: "failed", step: "mcp", error: "boom" });
    expect(service.registry.read().plugins).toEqual({});
    expect(service.registry.read().migration).toBeUndefined();
    expect(migrationFailure(service)).toMatchObject({ step: "mcp", error: "boom" });
    // Old loaders untouched: same inventory, same MCP switches.
    expect(legacyInventory({ ...sources, mcpServers: mcp.list() })).toEqual(before);

    // Retrying works and clears the failure.
    expect(migrateLegacy(service, sources, { now: 6 }).status).toBe("migrated");
    expect(migrationFailure(service)).toBeUndefined();
  });

  it("落库中途失败时把注册表还原成快照", () => {
    const mcp = new FakeMcp();
    const sources = legacyFixture(mcp);
    const service = new PluginService(join(dir, "plugins"), mcp);
    put(join(dir, "store-plugin"), { ".openbuddy-plugin/plugin.json": { name: "keep", version: "1.0.0" }, "skills/k/SKILL.md": skill("k") });
    service.install(join(dir, "store-plugin"));
    const original = readFileSync(service.registry.path, "utf8");
    const link = service.link.bind(service);
    let calls = 0;
    service.link = (input) => {
      if (++calls === 3) throw Error("disk full");
      return link(input);
    };
    expect(migrateLegacy(service, sources, { now: 7 })).toMatchObject({ status: "failed", step: "apply" });
    expect(readFileSync(service.registry.path, "utf8")).toBe(original);
  });
});
