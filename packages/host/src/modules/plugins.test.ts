// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PluginService } from "@openbuddy/services/plugins/service";
import { writeZip } from "@openbuddy/services/skills/zip";
import { pluginRuntimeExtension } from "@openbuddy/engine/plugins/runtime-extension";
import { pluginsModule } from "./plugins";
import type { HostContext } from "../module";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ob-plugins-host-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const put = (root: string, files: Record<string, string | object>) => {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), typeof content === "string" ? content : JSON.stringify(content));
  }
  return root;
};

const setup = () => {
  let reloads = 0;
  const service = new PluginService(join(dir, "plugins"));
  const ctx = { engine: { reload: async () => void reloads++ }, plugins: () => service } as unknown as HostContext;
  return { commands: pluginsModule(ctx).commands, service, reloads: () => reloads };
};

describe("plugins host module (20261130-buddy B1-4)", () => {
  it("installs, toggles by display name, uninstalls; every change reloads the engine", async () => {
    const { commands, service, reloads } = setup();
    const src = put(join(dir, "src"), { ".claude-plugin/plugin.json": { name: "Demo Tool", version: "1.0.0" }, "skills/a/SKILL.md": "---\nname: a\n---\n" });
    const inspected = (await commands.plugins_inspect({ path: src })) as { manifest: { id: string } };
    expect(inspected.manifest.id).toBe("demo-tool");
    expect(await commands.plugins_action({ action: { type: "install", path: src } })).toMatchObject({ id: "demo-tool", enabled: true });
    await commands.plugins_action({ action: { type: "disable", pluginName: "Demo Tool" } });
    expect(((await commands.plugins_list({})) as { plugins: Array<{ enabled: boolean }> }).plugins[0].enabled).toBe(false);
    await expect(commands.plugins_action({ action: { type: "enable", pluginName: "nope" } })).rejects.toThrow(/plugin_not_found/);
    await commands.plugins_action({ action: { type: "uninstall", pluginId: "demo-tool" } });
    expect(service.list()).toEqual([]);
    expect(reloads()).toBe(3);
  });

  it("marketplace: add source, install, uninstall by relative path", async () => {
    const { commands, service } = setup();
    const market = put(join(dir, "market"), { "one/SKILL.md": "---\nname: one\n---\n" });
    await commands.marketplace_action({ action: { type: "add_source", url: market } });
    const listed = (await commands.marketplace_list({})) as { sources: Array<{ plugins: Array<{ relativePath: string; installStatus: string }> }> };
    expect(listed.sources[0].plugins).toMatchObject([{ relativePath: "one", installStatus: "not_installed" }]);
    await commands.marketplace_action({ action: { type: "install", sourceUrlOrPath: market, pluginRelativePath: "one" } });
    expect(service.list()).toHaveLength(1);
    await commands.marketplace_action({ action: { type: "uninstall", sourceUrlOrPath: market, pluginRelativePath: "one" } });
    expect(service.list()).toEqual([]);
  });

  it("list carries detail fields; inspect by marketplace entry / zip; install_zip", async () => {
    const { commands } = setup();
    const market = put(join(dir, "market"), {
      "tools/.claude-plugin/plugin.json": { name: "tools", version: "2.0.0", author: { name: "Ann" } },
      "tools/commands/go.md": "go",
      "tools/hooks/hooks.json": { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }] }] } },
      "tools/.mcp.json": { mcpServers: { local: { command: "node" } } },
    });
    await commands.marketplace_action({ action: { type: "add_source", url: market } });
    const fromSource = (await commands.plugins_inspect({ sourceUrlOrPath: market, pluginRelativePath: "tools" })) as { manifest: { id: string } };
    expect(fromSource.manifest.id).toBe("tools");
    await expect(async () => commands.plugins_inspect({ sourceUrlOrPath: market, pluginRelativePath: "../.." })).rejects.toThrow(/plugin_invalid/);
    await commands.marketplace_action({ action: { type: "install", sourceUrlOrPath: market, pluginRelativePath: "tools" } });
    const [entry] = ((await commands.plugins_list({})) as { plugins: Array<Record<string, unknown>> }).plugins;
    expect(entry).toMatchObject({ author: "Ann", versions: ["2.0.0"], commandNames: ["go"], mcpServerNames: ["local"], hookEvents: ["SessionStart"], origin: { kind: "marketplace", relativePath: "tools" } });
    expect(typeof entry.installedAt).toBe("number");
    expect(Array.isArray(entry.findings)).toBe(true);

    const zipPath = join(dir, "zipped.zip");
    writeFileSync(zipPath, writeZip([
      { name: "zipped/.claude-plugin/plugin.json", bytes: Buffer.from(JSON.stringify({ name: "zipped", version: "1.0.0" })) },
      { name: "zipped/skills/z/SKILL.md", bytes: Buffer.from("---\nname: z\n---\n") },
    ]));
    expect(((await commands.plugins_inspect({ zipPath })) as { manifest: { skillNames: string[] } }).manifest.skillNames).toEqual(["z"]);
    expect(await commands.plugins_action({ action: { type: "install_zip", zipPath } })).toMatchObject({ id: "zipped", version: "1.0.0" });
    const zipped = ((await commands.plugins_list({})) as { plugins: Array<Record<string, unknown>> }).plugins.find((p) => p.id === "zipped");
    expect(zipped?.origin).toMatchObject({ kind: "zip", path: "zipped.zip" });
    await expect(async () => commands.plugins_inspect({ zipPath: join(dir, "missing.zip") })).rejects.toThrow(/plugin_not_found/);
  });

  it("runtime extension reports enabled plugin skill/prompt dirs on resources_discover", () => {
    const service = new PluginService(join(dir, "plugins"));
    service.install(put(join(dir, "p"), { ".codebuddy-plugin/plugin.json": { name: "p" }, "skills/a/SKILL.md": "x", "commands/go.md": "x" }));
    const handlers: Record<string, () => unknown> = {};
    pluginRuntimeExtension(() => service.resources())({ on: (event: string, fn: () => unknown) => void (handlers[event] = fn) } as never);
    const result = handlers.resources_discover() as { skillPaths: string[]; promptPaths: string[] };
    expect(result.skillPaths).toEqual([join(service.versionDir("p", "0.0.0"), "skills/a")]);
    expect(result.promptPaths).toHaveLength(1);
    service.setEnabled("p", false);
    expect(handlers.resources_discover()).toEqual({ skillPaths: [], promptPaths: [] });
  });
  it("使用遥测 + 组件开关 (B1-13)：调用一次插件的 MCP 工具计数 +1；关掉技能后不再上报该目录", async () => {
    const { commands, service } = setup();
    const src = put(join(dir, "gh"), {
      ".claude-plugin/plugin.json": { name: "gh" },
      ".mcp.json": { mcpServers: { "github.api": { command: "node", args: ["s.js"] } } },
      "skills/review/SKILL.md": "---\nname: review\n---\n",
    });
    service.install(src, { allowRisky: true });
    const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
    pluginRuntimeExtension({ resources: () => service.resources(), usage: (event) => service.usage().record(event) })({
      on: (event: string, fn: (event: unknown, ctx: unknown) => unknown) => void handlers.set(event, [...(handlers.get(event) ?? []), fn]),
    } as never);
    const ctx = { sessionManager: { getSessionId: () => "s1" } };
    const zero = (await commands.plugins_usage_get({ pluginId: "gh" })) as { usage: { count: number } };
    expect(zero.usage.count).toBe(0);
    for (const fn of handlers.get("tool_result")!) fn({ toolName: "mcp__github_api__create_issue", input: {}, content: [], isError: false }, ctx);
    const one = (await commands.plugins_usage_get({ pluginId: "gh" })) as { usage: { count: number; components: Record<string, { count: number }> } };
    expect(one.usage.count).toBe(1);
    expect(one.usage.components["mcp/github.api"].count).toBe(1);

    expect(handlers.get("resources_discover")![0]({}, ctx)).toMatchObject({ skillPaths: [expect.stringContaining("review")] });
    expect(await commands.plugins_action({ action: { type: "set_component", pluginId: "gh", component: "skills/review", enabled: false } })).toMatchObject({ disabledComponents: ["skills/review"] });
    expect(handlers.get("resources_discover")![0]({}, ctx)).toEqual({ skillPaths: [], promptPaths: [] });
    await expect(commands.plugins_action({ action: { type: "set_component", pluginId: "gh", component: "skills/review" } })).rejects.toThrow(/invalid_payload/);
    await commands.plugins_action({ action: { type: "set_component", pluginId: "gh", component: "skills/review", enabled: true } });
    expect(service.get("gh")?.disabledComponents).toBeUndefined();

    await commands.plugins_action({ action: { type: "uninstall", pluginId: "gh" } });
    expect(service.usage().get("gh")).toBeUndefined();
  });

  it("迁移状态与接管 (B1-2)：list 带 migration；失败时拒绝接管，重试成功后清掉失败记录并可接管", async () => {
    const piDir = join(dir, "pi");
    mkdirSync(piDir, { recursive: true });
    let reloads = 0;
    const service = new PluginService(join(dir, "plugins"));
    const config = { skillPaths: [], disabledSkills: [], extensionPaths: [], extensionDisabled: [], extensionsEnabled: false };
    const ctx = {
      engine: { reload: async () => void reloads++, extensionPackages: () => [], mcp: { list: () => [] } },
      settings: { dir: piDir, config: { read: () => config } },
      plugins: () => service,
    } as unknown as HostContext;
    // Startup migration already ran once.
    const { commands } = pluginsModule(ctx);
    type Listed = { migration: { done: boolean; legacyActive: boolean; at?: number; failure?: { step: string } } };
    expect(((await commands.plugins_list({})) as Listed).migration).toMatchObject({ done: true, legacyActive: true });

    // A recorded failure blocks the hand-over; the old loaders keep serving.
    writeFileSync(join(service.root, "migration-failed.json"), JSON.stringify({ at: 1, step: "skills", error: "boom", backup: "/b" }));
    expect(((await commands.plugins_list({})) as Listed).migration.failure).toMatchObject({ step: "skills" });
    await expect(commands.plugins_action({ action: { type: "retire_legacy" } })).rejects.toThrow(/migration_failed/);
    expect(service.registry.read().migration?.legacyActive).toBe(true);

    // Retry runs again even though a state is recorded, and clears the failure.
    const retried = (await commands.plugins_action({ action: { type: "retry_migration" } })) as Listed;
    expect(retried.migration).toMatchObject({ done: true, legacyActive: true });
    expect(retried.migration.failure).toBeUndefined();

    const retired = (await commands.plugins_action({ action: { type: "retire_legacy" } })) as Listed;
    expect(retired.migration).toMatchObject({ done: true, legacyActive: false });
    expect(reloads).toBeGreaterThanOrEqual(2);
  });

  it("未迁移时 retire_legacy 返回 migration_missing", async () => {
    const { commands } = setup();
    expect(((await commands.plugins_list({})) as { migration: { done: boolean } }).migration.done).toBe(false);
    await expect(commands.plugins_action({ action: { type: "retire_legacy" } })).rejects.toThrow(/migration_missing/);
  });
});
