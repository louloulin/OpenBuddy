// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PluginService } from "@openbuddy/services/plugins/service";
import { buildExposeTools, handleExposeRpc } from "@openbuddy/services/plugins/expose";
import { discoverModule } from "./discover";
import type { HostContext } from "../module";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ob-discover-host-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const setup = () => {
  const dir = join(root, "pi");
  const service = new PluginService(join(dir, "plugins"));
  let config: Record<string, unknown> = {};
  const ctx = {
    settings: { dir, config: { read: () => config } },
    update: (fn: (c: Record<string, unknown>) => void) => {
      const next = structuredClone(config);
      fn(next);
      config = next;
    },
    plugins: () => service,
  } as unknown as HostContext;
  return { commands: discoverModule(ctx).commands, dir, service, config: () => config };
};

/** An installed store plugin with one skill, the shape `buildExposeTools` reads. */
const seedPlugin = (dir: string) => {
  const store = join(dir, "plugins", "store", "demo", "1.0.0");
  mkdirSync(join(store, ".openbuddy-plugin"), { recursive: true });
  mkdirSync(join(store, "skills", "greet"), { recursive: true });
  writeFileSync(join(store, ".openbuddy-plugin", "plugin.json"), JSON.stringify({ name: "demo", version: "1.0.0" }));
  writeFileSync(join(store, "skills", "greet", "SKILL.md"), "---\nname: greet\ndescription: 跟用户打招呼\n---\n\n# Greet\n说你好。\n");
  writeFileSync(
    join(dir, "plugins", "registry.json"),
    JSON.stringify({
      schemaVersion: 1,
      plugins: {
        demo: {
          id: "demo", name: "demo", version: "1.0.0", source: "openbuddy", origin: { kind: "dir", path: store },
          enabled: true, trusted: false, installedAt: 1, updatedAt: 1, versions: ["1.0.0"],
          fileHashes: {}, findings: [], mcpRegistered: [], execDigest: "",
        },
      },
      marketplaces: [],
    }),
  );
};

describe("discover host module (20261130-buddy B2-6/B2-8/B4-4/B4-6)", () => {
  it("studio commands stay inside drafts", async () => {
    const { commands, dir } = setup();
    const file = join(dir, "plugins", "drafts", "demo", ".openbuddy-plugin", "plugin.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ name: "demo", version: "0.1.0" }));
    expect(((await commands.plugin_drafts_list({})) as { drafts: Array<{ id: string }> }).drafts.map((d) => d.id)).toEqual(["demo"]);
    await commands.plugin_draft_write({ draft: "demo", path: "skills/demo/SKILL.md", content: "---\nname: demo\ndescription: d\n---\n" });
    expect(((await commands.plugin_draft_read({ draft: "demo", path: "skills/demo/SKILL.md" })) as { content: string }).content).toContain("name: demo");
    await expect(async () => commands.plugin_draft_read({ id: "demo", path: "../../x" })).rejects.toThrow(/plugin_path_outside_drafts/);
    await expect(async () => commands.plugin_draft_get({ id: "../demo" })).rejects.toThrow();
    expect(await commands.plugin_draft_validate({ id: "demo" })).toHaveProperty("ok");
  });

  it("plugin_draft_create scaffolds a draft under drafts that validates (20261202-plugin-dev)", async () => {
    const { commands, dir } = setup();
    const draft = (await commands.plugin_draft_create({ name: "fresh-notes", template: "skill" })) as { id: string; path: string };
    expect(draft.id).toBe("fresh-notes");
    expect(existsSync(join(dir, "plugins", "drafts", "fresh-notes", ".openbuddy-plugin", "plugin.json"))).toBe(true);
    const listed = (await commands.plugin_drafts_list({})) as { drafts: Array<{ id: string }> };
    expect(listed.drafts.map((d) => d.id)).toContain("fresh-notes");
    const validated = (await commands.plugin_draft_validate({ draft: "fresh-notes" })) as { ok: boolean };
    expect(validated.ok).toBe(true);
    // 同名再建（不 overwrite）应被拒绝，避免静默覆盖。
    await expect(async () => commands.plugin_draft_create({ name: "fresh-notes", template: "skill" })).rejects.toThrow(/plugin_draft_exists/);
  });

  it("recommend_dismiss persists <kind>:<id> once; app also feeds the legacy list", async () => {
    const { commands, config } = setup();
    await commands.recommend_dismiss({ kind: "connector", id: "github" });
    await commands.recommend_dismiss({ kind: "connector", id: "github" });
    await commands.recommend_dismiss({ kind: "app", id: "upup" });
    expect(config().dismissedRecommendations).toEqual(["connector:github", "app:upup"]);
    expect(config().dismissedAppRecommendations).toEqual(["upup"]);
    await expect(async () => commands.recommend_dismiss({ kind: "bad", id: "x" })).rejects.toThrow(/invalid_payload/);
  });

  it("discover_feed without data returns featured only; mcp expose defaults off", async () => {
    const { commands } = setup();
    const feed = (await commands.discover_feed({})) as { weekly?: unknown; featured: unknown[]; frequent: unknown[] };
    expect(feed.weekly).toBeUndefined();
    expect(feed.featured.length).toBeGreaterThan(0);
    expect(await commands.mcp_expose_get({})).toEqual({ enabled: false, tools: [] });
    expect(await commands.mcp_expose_set({ enabled: true })).toMatchObject({ enabled: true });
  });

  it("mcp expose lists skills and runs tools/list + tools/call like an external client", async () => {
    const { commands, dir, service } = setup();
    seedPlugin(dir);
    const status = (await commands.mcp_expose_set({ enabled: true })) as { enabled: boolean; tools: string[]; launch?: { command: string; args: string[]; env?: Record<string, string> } };
    expect(status.enabled).toBe(true);
    expect(status.tools).toContain("openbuddy_demo__greet");
    expect(status.launch?.command).toBeTruthy();
    expect(status.launch?.env?.ELECTRON_RUN_AS_NODE).toBe("1");

    const catalog = buildExposeTools(service);
    const list = handleExposeRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, catalog) as { result: { tools: Array<{ name: string }> } };
    expect(list.result.tools.map((tool) => tool.name)).toContain("openbuddy_demo__greet");
    const call = handleExposeRpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "openbuddy_demo__greet" } }, catalog) as { result: { content: Array<{ text: string }> } };
    expect(call.result.content[0]?.text).toContain("# Greet");
    expect(handleExposeRpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "missing" } }, catalog)).toMatchObject({ error: { code: -32602 } });
  });
});
