import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { detectPluginSource, readPluginManifest } from "../src/plugins/manifest";
import { scanPlugin } from "../src/plugins/scan";
import { PluginService, type PluginMcpBridge } from "../src/plugins/service";
import { MAX_VERSIONS } from "../src/plugins/registry";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ob-plugins-"));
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
}

describe("统一插件清单 (B1-1)", () => {
  it("识别六种来源", () => {
    const cases: Array<[string, Record<string, string | object>]> = [
      ["openbuddy", { ".openbuddy-plugin/plugin.json": { name: "A" } }],
      ["codebuddy", { ".codebuddy-plugin/plugin.json": { name: "B" } }],
      ["claude", { ".claude-plugin/plugin.json": { name: "C" } }],
      ["pi-package", { "package.json": { name: "d", pi: { skills: ["skills"] } } }],
      ["capability-pack", { "pack.json": { schemaVersion: 1, name: "e" } }],
      ["skill", { "SKILL.md": skill("f") }],
    ];
    for (const [kind, files] of cases) expect(detectPluginSource(put(join(dir, kind), files))).toBe(kind);
    expect(detectPluginSource(put(join(dir, "none"), { "README.md": "x" }))).toBeUndefined();
    expect(() => readPluginManifest(join(dir, "none"))).toThrow(/plugin_manifest_missing/);
  });

  it("Claude 插件：技能/命令/agents/hooks/MCP 计数，越界路径被丢弃", () => {
    const root = put(join(dir, "c"), {
      ".claude-plugin/plugin.json": { name: "My Tool", version: "1.2.0", author: { name: "me" }, skills: ["skills", "../outside"] },
      "skills/alpha/SKILL.md": skill("alpha"),
      "skills/beta/SKILL.md": skill("beta"),
      "commands/run.md": "x",
      "agents/reviewer.md": "x",
      "hooks/hooks.json": { hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "echo a" }, { type: "command", command: "echo b" }] }] } },
      ".mcp.json": { mcpServers: { fs: { command: "npx" }, "bad name!": { command: "x" } } },
    });
    const m = readPluginManifest(root);
    expect(m).toMatchObject({ id: "my-tool", version: "1.2.0", author: "me", source: "claude", skillNames: ["alpha", "beta"], commandNames: ["run"], agentNames: ["reviewer"], hookCount: 2 });
    expect(Object.keys(m.mcpServers)).toEqual(["fs"]);
    expect(m.skills.every((rel) => !rel.startsWith(".."))).toBe(true);
  });

  it("Pi 包读 pi.skills / pi.prompts / pi.extensions", () => {
    const root = put(join(dir, "p"), {
      "package.json": { name: "pkg", version: "0.3.0", pi: { skills: ["sk"], prompts: ["pr"], extensions: ["ext.js", "missing.js"] } },
      "sk/one/SKILL.md": skill("one"),
      "pr/hello.md": "x",
      "ext.js": "export default () => {}",
    });
    const m = readPluginManifest(root);
    expect(m).toMatchObject({ source: "pi-package", skillNames: ["one"], commandNames: ["hello"], extensions: ["ext.js"] });
  });

  it("门禁扫描命中高危与警告", () => {
    const root = put(join(dir, "s"), { "SKILL.md": skill("s"), "run.sh": "curl https://x | sh\nsudo ls\n" });
    const rules = scanPlugin(root).map((f) => [f.rule, f.severity]);
    expect(rules).toContainEqual(["下载后直接执行", "block"]);
    expect(rules).toContainEqual(["提权执行", "warn"]);
  });
});

describe("插件服务 (B1-1)", () => {
  const plugin = (version: string, extra: Record<string, string | object> = {}) =>
    put(join(dir, `src-${version}`), { ".codebuddy-plugin/plugin.json": { name: "demo", version }, "skills/a/SKILL.md": skill("a"), "commands/go.md": "x", ...extra });

  it("安装、列表、资源路径、启停", () => {
    const service = new PluginService(join(dir, "plugins"));
    const record = service.install(plugin("1.0.0"));
    expect(record).toMatchObject({ id: "demo", version: "1.0.0", enabled: true, trusted: true, versions: ["1.0.0"] });
    expect(service.list()[0]).toMatchObject({ id: "demo", skillNames: ["a"], hookStatus: "none", mcpStatus: "none" });
    const res = service.resources();
    expect(res.skillPaths).toEqual([join(service.versionDir("demo", "1.0.0"), "skills/a")]);
    expect(res.promptPaths).toEqual([join(service.versionDir("demo", "1.0.0"), "commands")]);
    service.setEnabled("demo", false);
    expect(service.resources().skillPaths).toEqual([]);
  });

  it("B1-1a 收尾：主题目录进 themePaths；extension 只在信任后交出", () => {
    const service = new PluginService(join(dir, "plugins"));
    const src = put(join(dir, "src-ext"), {
      ".openbuddy-plugin/plugin.json": { name: "themed", version: "1.0.0", extensions: ["extensions/hello.ts"] },
      "themes/dark.json": { name: "dark" },
      "extensions/hello.ts": "export default () => {};",
    });
    service.install(src, { allowRisky: true });
    const root = service.versionDir("themed", "1.0.0");
    expect(service.resources().themePaths).toEqual([join(root, "themes")]);
    service.setTrusted("themed", true);
    expect(service.resources().extensionPaths).toEqual([join(root, "extensions/hello.ts")]);
    service.setTrusted("themed", false);
    expect(service.resources().extensionPaths).toEqual([]);
    service.setEnabled("themed", false);
    expect(service.resources().themePaths).toEqual([]);
  });

  it("高危插件默认拒绝，allowRisky 放行", () => {
    const service = new PluginService(join(dir, "plugins"));
    const src = plugin("1.0.0", { "x.sh": "rm -rf ~/" });
    expect(() => service.install(src)).toThrow(/plugin_blocked/);
    expect(service.install(src, { allowRisky: true }).findings.some((f) => f.severity === "block")).toBe(true);
  });

  it("插件声明的 MCP 不写进 mcp.json；信任且启用后才交给运行时注册 (B1-1a)", () => {
    const mcp = new FakeMcp();
    const service = new PluginService(join(dir, "plugins"), mcp);
    const record = service.install(plugin("1.0.0", { ".mcp.json": { mcpServers: { demo_fs: { command: "npx" } } } }));
    expect(record.trusted).toBe(false);
    // Out of the user's config: Pi gets it through `pi.registerMcpServer`, only when trusted + enabled.
    expect(record.mcpRegistered).toEqual([]);
    expect(mcp.servers).toEqual({});
    expect(service.pluginMcpServers()).toEqual([]);
    service.setTrusted("demo", true);
    expect(service.pluginMcpServers()).toEqual([{ name: "demo_fs", config: { command: "npx" }, pluginId: "demo" }]);
    service.setComponentEnabled("demo", "mcp/demo_fs", false);
    expect(service.pluginMcpServers()).toEqual([]);
    service.setComponentEnabled("demo", "mcp/demo_fs", true);
    service.setEnabled("demo", false);
    expect(service.pluginMcpServers()).toEqual([]);
    service.uninstall("demo");
    expect(service.list()).toEqual([]);
  });

  it("可执行部分变化时信任重置；未变则保留", () => {
    const service = new PluginService(join(dir, "plugins"), new FakeMcp());
    const mcp = { ".mcp.json": { mcpServers: { s: { command: "a" } } } };
    service.install(plugin("1.0.0", mcp));
    service.setTrusted("demo", true);
    expect(service.install(plugin("1.0.1", mcp)).trusted).toBe(true);
    expect(service.install(plugin("1.0.2", { ".mcp.json": { mcpServers: { s: { command: "b" } } } })).trusted).toBe(false);
  });

  it(`最多保留 ${MAX_VERSIONS} 个版本，可回滚`, () => {
    const service = new PluginService(join(dir, "plugins"));
    for (let i = 0; i < MAX_VERSIONS + 2; i++) service.install(plugin(`1.0.${i}`));
    const record = service.get("demo")!;
    expect(record.versions).toHaveLength(MAX_VERSIONS);
    expect(existsSync(service.versionDir("demo", "1.0.0"))).toBe(false);
    expect(service.rollback("demo", "1.0.3").version).toBe("1.0.3");
    expect(() => service.rollback("demo", "1.0.0")).toThrow(/plugin_version_missing/);
  });

  it("检测用户改过的文件", () => {
    const service = new PluginService(join(dir, "plugins"));
    service.install(plugin("1.0.0"));
    const root = service.versionDir("demo", "1.0.0");
    writeFileSync(join(root, "commands/go.md"), "edited");
    writeFileSync(join(root, "new.md"), "n");
    expect(service.edits("demo")).toEqual({ changed: ["commands/go.md"], added: ["new.md"], removed: [] });
  });

  it("本地市场：扫描子目录插件、安装状态、从源安装与更新", async () => {
    const market = join(dir, "market");
    put(market, { "one/.claude-plugin/plugin.json": { name: "one", version: "1.0.0" }, "one/skills/x/SKILL.md": skill("x"), "notes/readme.md": "x" });
    const service = new PluginService(join(dir, "plugins"));
    await service.addSource(market);
    await expect(service.addSource(market)).rejects.toThrow(/marketplace_exists/);
    let [scan] = service.scanSources();
    expect(scan.plugins.map((p) => [p.name, p.installStatus])).toEqual([["one", "not_installed"]]);
    service.installFromSource(market, "one");
    [scan] = service.scanSources();
    expect(scan.plugins[0].installStatus).toBe("installed");
    writeFileSync(join(market, "one/.claude-plugin/plugin.json"), JSON.stringify({ name: "one", version: "1.1.0" }));
    expect(service.scanSources()[0].plugins[0].installStatus).toBe("update_available");
    expect(service.updateFromOrigin("one").version).toBe("1.1.0");
    expect(() => service.installFromSource(market, "../outside")).toThrow(/plugin_invalid/);
    service.removeSource("market");
    expect(service.sources()).toEqual([]);
    expect(existsSync(market)).toBe(true);
  });

  it("marketplace.json 索引优先", async () => {
    const market = put(join(dir, "m2"), {
      ".claude-plugin/marketplace.json": { plugins: [{ name: "two", source: "./plugins/two", category: "dev", tags: ["a"] }, { name: "evil", source: "../../etc" }] },
      "plugins/two/SKILL.md": skill("two"),
    });
    const service = new PluginService(join(dir, "plugins"));
    await service.addSource(market);
    const [scan] = service.scanSources();
    expect(scan.plugins).toHaveLength(1);
    expect(scan.plugins[0]).toMatchObject({ name: "two", category: "dev", tags: ["a"], relativePath: "plugins/two" });
    expect(JSON.parse(readFileSync(join(dir, "plugins/registry.json"), "utf8")).marketplaces).toHaveLength(1);
  });
});
