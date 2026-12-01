// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { PluginService, type PluginMcpBridge } from "@openbuddy/services/plugins/service";
import { MIGRATED_EXTENSIONS_ID } from "@openbuddy/services/plugins/migrate";
import type { CapabilityPack } from "@openbuddy/protocol/experts";
import type { HostContext } from "../module";
import { pluginsModule } from "./plugins";
import { expertsModule } from "./experts";
import { extensionsModule } from "./extensions";

/**
 * 新旧一致契约 (20261130-buddy B1-12)：迁移登记后，旧命令与新命令对同一份磁盘状态必须给出同样的开关与组成部分。
 *
 * 第二段（`agent_extensions_list`）与迁移状态字段都经 `LEGACY` 常量引用：runtime 把旧命令改成薄适配层、
 * 或改名/改字段后，只需改这里一处常量，断言不变。
 *
 * 这些断言只读迁移后的初始状态，对“旧实现读旧文件”与“适配层读注册表”两种实现都成立，
 * 因此适配层落地前后都能通过。
 */

/** runtime 交付的最终命令名 / 字段名以此为唯一改动点（骨架先行）。 */
const LEGACY = {
  capabilityPacksList: "capability_packs_list",
  agentExtensionsList: "agent_extensions_list",
  pluginsList: "plugins_list",
  migratedExtensionsId: MIGRATED_EXTENSIONS_ID,
  /** `agent_extensions_list` 输出字段：整包开关 + 每个路径的启用状态。 */
  ext: { enabled: "enabled", items: "items", path: "path" },
} as const;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ob-plugin-contract-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const put = (root: string, files: Record<string, string | object>) => {
  for (const [rel, content] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  }
  return root;
};
const skill = (name: string) => `---\nname: ${name}\ndescription: d\n---\nbody`;

/** The 4 methods the experts module + migration call through `engine.mcp`. */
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

type Listed = { plugins: Array<Record<string, unknown>>; migration: { done: boolean; legacyActive: boolean } };
type ExtConfig = { enabled: boolean; paths: string[]; disabled: string[]; items: Array<{ path: string; enabled: boolean }>; errors: unknown[] };

/** Seed one capability pack (two skills, one prompt, one MCP) and two extension paths (one disabled). */
function setup() {
  const piDir = join(dir, "pi");
  put(join(piDir, "capability-packs", "research"), {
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
  put(join(piDir, "prompts"), { "summarize.md": "summarize $1" });

  const mcp = new FakeMcp();
  mcp.servers = { scholar: { enabled: true } };
  const extA = join(dir, "ext", "a.js");
  const extB = join(dir, "ext", "b.js");
  const config = {
    skillPaths: [join(piDir, "capability-packs", "research", "skills")],
    disabledSkills: ["cite"] as string[],
    extensionPaths: [extA, extB],
    extensionDisabled: [extB],
    extensionsEnabled: true,
  };
  // What the current 扩展中心 command reports for this config; a thin adapter may instead read the
  // registry. Either way the contract below compares it to the migrated plugin.
  const listed = (): ExtConfig => ({
    enabled: config.extensionsEnabled,
    paths: [...config.extensionPaths],
    disabled: [...config.extensionDisabled],
    items: config.extensionPaths.map((path) => ({ path, enabled: !config.extensionDisabled.includes(path) })),
    errors: [],
  });
  const engine = {
    reload: async () => {},
    extensionPackages: () => [],
    mcp,
    extensionsList: listed,
    configureExtensions: (op: "add" | "remove" | "enabled", value: string | boolean) => {
      if (op === "add" && typeof value === "string" && !config.extensionPaths.includes(value)) config.extensionPaths.push(value);
      if (op === "remove" && typeof value === "string") {
        config.extensionPaths = config.extensionPaths.filter((path) => path !== value);
        config.extensionDisabled = config.extensionDisabled.filter((path) => path !== value);
      }
      if (op === "enabled") config.extensionsEnabled = !!value;
      return listed();
    },
    setExtensionPathEnabled: (path: string, enabled: boolean) => {
      config.extensionDisabled = enabled
        ? config.extensionDisabled.filter((p) => p !== path)
        : [...new Set([...config.extensionDisabled, path])];
      return listed();
    },
  };
  const service = new PluginService(join(dir, "plugins"), mcp);
  const ctx = {
    engine,
    options: {},
    settings: { dir: piDir, config: { read: () => ({ ...config }), write: (value: Partial<typeof config>) => Object.assign(config, value) } },
    update: (fn: (value: typeof config) => void) => fn(config),
    plugins: () => service,
  } as unknown as HostContext;
  return { piDir, service, ctx, mcp, config, extActive: [resolve(extA)], extDisabled: [resolve(extB)] };
}

describe("B1-12 新旧命令一致契约：能力包", () => {
  it("迁移后 capability_packs_list 与 plugins_list 对同一能力包给出相同开关与组成部分", async () => {
    const { ctx } = setup();
    // Constructing the plugins module runs the one-shot migration (legacyActive stays true).
    const plugins = pluginsModule(ctx).commands;
    const experts = expertsModule(ctx).commands;

    const listed = (await plugins[LEGACY.pluginsList]({})) as Listed;
    expect(listed.migration).toMatchObject({ done: true, legacyActive: true });

    const packs = (await experts[LEGACY.capabilityPacksList]({})) as CapabilityPack[];
    const pack = packs.find((p) => p.id === "research")!;
    const plugin = listed.plugins.find((p) => p.id === "migrated-pack-research")!;
    expect(pack).toBeTruthy();
    expect(plugin).toBeTruthy();

    // Whole-pack switch agrees.
    expect(plugin.enabled).toBe(pack.enabled);

    const disabled = new Set((plugin.disabledComponents as string[] | undefined) ?? []);
    const kinds = { skill: "skills", prompt: "commands", mcp: "mcp" } as const;
    for (const contribution of pack.contributions) {
      const component = `${kinds[contribution.kind]}/${contribution.name}`;
      // Old per-contribution switch ⇔ the migrated plugin's `disabledComponents` entry.
      expect(disabled.has(component)).toBe(!contribution.enabled);
    }

    // The parts the pack lists are exactly the parts the unified plugin reports.
    const packNames = (kind: string) => pack.contributions.filter((c) => c.kind === kind).map((c) => c.name).sort();
    expect([...(plugin.skillNames as string[])].sort()).toEqual(packNames("skill"));
    expect([...(plugin.commandNames as string[])].sort()).toEqual(packNames("prompt"));
    expect([...(plugin.mcpServerNames as string[])].sort()).toEqual(packNames("mcp"));
  });

  it("迁移驱动的旧加载器/注册表视图一致（技能·命令·MCP 无缺无多）", async () => {
    const { ctx, service, mcp } = setup();
    pluginsModule(ctx); // runs migration
    const before = { skills: ["cite", "deep-read"], commands: ["summarize"], mcp: ["scholar"] };
    const entry = service.list().find((p) => p.id === "migrated-pack-research")!;
    expect([...entry.skillNames].sort()).toEqual(before.skills);
    expect([...entry.commandNames].sort()).toEqual(before.commands);
    expect([...entry.mcpServerNames].sort()).toEqual(before.mcp);
    expect(mcp.servers).toEqual({ scholar: { enabled: true } });
  });

  it("经旧命令改开关后，plugins_list 与 capability_packs_list 同步 (写回一致)", async () => {
    const { ctx } = setup();
    const plugins = pluginsModule(ctx).commands;
    const experts = expertsModule(ctx).commands;

    await experts[LEGACY.capabilityPacksList]({});
    await experts.capability_packs_set_enabled({ id: "research", enabled: false });
    let plugin = ((await plugins[LEGACY.pluginsList]({})) as Listed).plugins.find((p) => p.id === "migrated-pack-research")!;
    expect(plugin.enabled).toBe(false);
    expect(((await experts[LEGACY.capabilityPacksList]({})) as CapabilityPack[]).find((p) => p.id === "research")!.enabled).toBe(false);

    await experts.capability_packs_set_contribution({ id: "research", kind: "skill", name: "deep-read", enabled: false });
    plugin = ((await plugins[LEGACY.pluginsList]({})) as Listed).plugins.find((p) => p.id === "migrated-pack-research")!;
    expect(new Set(plugin.disabledComponents as string[])).toContain("skills/deep-read");
    const contribution = ((await experts[LEGACY.capabilityPacksList]({})) as CapabilityPack[])
      .find((p) => p.id === "research")!
      .contributions.find((c) => c.kind === "skill" && c.name === "deep-read")!;
    expect(contribution.enabled).toBe(false);
  });
});

describe("B1-12 新旧命令一致契约：扩展", () => {
  it("agent_extensions_list 与 plugins_list 的迁移扩展插件开关一致，且活动路径等于注册表清单", async () => {
    const { ctx, service, extActive } = setup();
    const plugins = pluginsModule(ctx).commands;
    const extensions = extensionsModule(ctx).commands;

    const listed = (await plugins[LEGACY.pluginsList]({})) as Listed;
    const old = (await extensions[LEGACY.agentExtensionsList]({})) as ExtConfig;
    const migrated = listed.plugins.find((p) => p.id === LEGACY.migratedExtensionsId)!;
    expect(migrated).toBeTruthy();

    // Whole-switch agrees between the old extension center and the unified plugin.
    expect(migrated.enabled).toBe(old[LEGACY.ext.enabled] as boolean);

    // Old command's active paths == the registry's active extension paths (disabled ones excluded).
    const oldActive = old[LEGACY.ext.items].filter((item) => item.enabled).map((item) => resolve(item[LEGACY.ext.path])).sort();
    const registryActive = [...service.manifest(LEGACY.migratedExtensionsId).extensions].sort();
    expect(oldActive).toEqual(registryActive);
    expect(registryActive).toEqual(extActive);
  });

  it("经旧命令改路径开关后，注册表扩展清单与扩展中心一致 (写回一致)", async () => {
    const { ctx, service, extActive, extDisabled } = setup();
    const plugins = pluginsModule(ctx).commands;
    const extensions = extensionsModule(ctx).commands;

    await plugins[LEGACY.pluginsList]({});
    const registryActive = () => [...service.manifest(LEGACY.migratedExtensionsId).extensions].map((path) => resolve(path)).sort();
    const oldActive = async () =>
      ((await extensions[LEGACY.agentExtensionsList]({})) as ExtConfig).items.filter((item) => item.enabled).map((item) => resolve(item.path)).sort();

    // Starts with only the enabled path; the disabled one is not part of the plugin.
    expect(registryActive()).toEqual(extActive);

    // Old command switches the disabled path on → registry sees it too.
    await extensions.agent_extensions_set_path_enabled({ path: extDisabled[0], enabled: true });
    const both = [...extActive, ...extDisabled].sort();
    expect(registryActive()).toEqual(both);
    expect(await oldActive()).toEqual(both);

    // And back off → registry drops it again.
    await extensions.agent_extensions_set_path_enabled({ path: extDisabled[0], enabled: false });
    expect(registryActive()).toEqual(extActive);

    // Master switch mirrors too.
    await extensions.agent_extensions_set_enabled({ enabled: false });
    const migrated = ((await plugins[LEGACY.pluginsList]({})) as Listed).plugins.find((p) => p.id === LEGACY.migratedExtensionsId)!;
    expect(migrated.enabled).toBe(false);
  });
});
