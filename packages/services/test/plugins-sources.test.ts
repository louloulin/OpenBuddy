import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseGitSource } from "../src/plugins/git-source";
import { PluginService } from "../src/plugins/service";
import {
  BUILTIN_MARKETPLACE_NAME,
  builtinMarketplaceFiles,
  materializeBuiltinMarketplace,
} from "../src/plugins/builtin-marketplace";
import { SHARE_MANIFEST } from "../src/plugins/share";
import { writeZip } from "../src/skills/zip";
import { readWorkBuddyZip } from "../src/agents/workbuddy";
import type { PluginExec } from "../src/plugins/service-shared";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ob-plugin-sources-"));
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

describe("安装来源地址 (B1-5)", () => {
  it("git 三种写法：https / ssh / owner/repo 简写", () => {
    expect(parseGitSource("https://github.com/owner/repo.git")).toMatchObject({ url: "https://github.com/owner/repo.git", name: "repo", form: "https" });
    expect(parseGitSource("git@github.com:owner/repo.git")).toMatchObject({ url: "git@github.com:owner/repo.git", name: "repo", form: "ssh" });
    expect(parseGitSource("owner/repo")).toMatchObject({ url: "https://github.com/owner/repo.git", name: "repo", form: "shorthand" });
    expect(parseGitSource("github:owner/repo")).toMatchObject({ url: "https://github.com/owner/repo.git", name: "repo", form: "shorthand" });
    expect(parseGitSource("/tmp/local-plugin")).toBeUndefined();
    expect(parseGitSource("./plugins/demo")).toBeUndefined();
    expect(parseGitSource("--upload-pack=evil")).toBeUndefined();
    expect(parseGitSource("a/b/c")).toBeUndefined();
  });

  it("npm 用 npm pack 下载，不执行包内脚本", async () => {
    const calls: string[][] = [];
    const exec: PluginExec = async (command, args) => {
      calls.push([command, ...args]);
      if (command === "npm") {
        const dest = args[args.indexOf("--pack-destination") + 1]!;
        writeFileSync(join(dest, "npm-demo-1.0.0.tgz"), "");
      } else if (command === "tar") {
        const out = args[args.indexOf("-C") + 1]!;
        put(join(out, "package"), {
          ".openbuddy-plugin/plugin.json": { name: "npm-demo", version: "1.0.0" },
          "skills/a/SKILL.md": skill("a"),
        });
      }
      return { stdout: "" };
    };
    const service = new PluginService(join(dir, "plugins"), undefined, { exec });
    const record = await service.installNpm("@scope/npm-demo@1.0.0");
    expect(record).toMatchObject({ id: "npm-demo", version: "1.0.0", origin: { kind: "npm", path: "@scope/npm-demo@1.0.0" } });
    expect(service.manifest("npm-demo").skillNames).toEqual(["a"]);
    const npm = calls.find(([command]) => command === "npm")!;
    expect(npm).toContain("--ignore-scripts");
    await expect(service.installNpm("--registry=https://evil")).rejects.toThrow(/plugin_invalid/);
  });

  it("git 地址浅克隆后安装单个插件", async () => {
    const exec: PluginExec = async (command, args) => {
      if (command === "git") {
        const target = args[args.length - 1]!;
        put(target, {
          ".openbuddy-plugin/plugin.json": { name: "git-demo", version: "2.0.0" },
          "skills/g/SKILL.md": skill("g"),
        });
      }
      return { stdout: "" };
    };
    const service = new PluginService(join(dir, "plugins"), undefined, { exec });
    const record = await service.installGit("git@github.com:owner/git-demo.git");
    expect(record).toMatchObject({ id: "git-demo", version: "2.0.0", origin: { kind: "git", path: "git@github.com:owner/git-demo.git" } });
    expect(service.manifest("git-demo").skillNames).toEqual(["g"]);
    await expect(service.installGit("/not/a/git/url")).rejects.toThrow(/plugin_invalid/);
  });
});

describe("自动更新 (B4-1)", () => {
  it("可信来源的新版本自动更新，用户改过 / 新增的文件保持原样", async () => {
    const market = join(dir, "market");
    put(market, {
      "marketplace.json": { name: "trusted", plugins: [{ name: "demo", source: "./plugins/demo" }] },
      "plugins/demo/.openbuddy-plugin/plugin.json": { name: "demo", version: "1.0.0" },
      "plugins/demo/skills/a/SKILL.md": skill("a"),
      "plugins/demo/README.md": "v1",
    });
    const service = new PluginService(join(dir, "plugins"));
    await service.addSource(market, { trusted: true });
    service.installFromSource(market, "plugins/demo");
    const oldRoot = service.versionDir("demo", "1.0.0");
    writeFileSync(join(oldRoot, "skills/a/SKILL.md"), "my edit");
    writeFileSync(join(oldRoot, "notes.md"), "mine");
    // Upstream ships a new version and changes a different file.
    put(market, {
      "plugins/demo/.openbuddy-plugin/plugin.json": { name: "demo", version: "1.1.0" },
      "plugins/demo/README.md": "v2",
    });

    const result = service.autoUpdate();
    expect(result.skipped).toEqual([]);
    expect(result.updated).toEqual([{ id: "demo", from: "1.0.0", to: "1.1.0", keptEdits: ["skills/a/SKILL.md", "notes.md"] }]);
    const newRoot = service.versionDir("demo", "1.1.0");
    expect(readFileSync(join(newRoot, "skills/a/SKILL.md"), "utf8")).toBe("my edit");
    expect(readFileSync(join(newRoot, "notes.md"), "utf8")).toBe("mine");
    expect(readFileSync(join(newRoot, "README.md"), "utf8")).toBe("v2");
    // The kept files still count as 用户改过 for the next update.
    expect(service.edits("demo")).toEqual({ changed: ["skills/a/SKILL.md"], added: ["notes.md"], removed: [] });
  });

  it("未设为可信的来源不自动更新", async () => {
    const market = join(dir, "untrusted");
    put(market, {
      "marketplace.json": { name: "untrusted", plugins: [{ name: "u", source: "./u" }] },
      "u/.openbuddy-plugin/plugin.json": { name: "u", version: "1.0.0" },
      "u/skills/x/SKILL.md": skill("x"),
    });
    const service = new PluginService(join(dir, "plugins"));
    await service.addSource(market);
    service.installFromSource(market, "u");
    put(market, { "u/.openbuddy-plugin/plugin.json": { name: "u", version: "1.1.0" } });
    const result = service.autoUpdate();
    expect(result.updated).toEqual([]);
    expect(result.skipped).toEqual([{ id: "u", reason: "来源未设为可信" }]);
    expect(service.get("u")?.version).toBe("1.0.0");
  });
});

describe("分享与签名 (B4-2)", () => {
  const shareProvider = () => {
    const src = put(join(dir, "share-src"), {
      ".openbuddy-plugin/plugin.json": { name: "share-demo", version: "1.0.0" },
      "skills/a/SKILL.md": skill("a"),
    });
    const service = new PluginService(join(dir, "plugins"));
    service.install(src);
    return service;
  };

  it("导出的 zip 带清单摘要与签名，能原样校验通过", () => {
    const service = shareProvider();
    const result = service.exportPlugin("share-demo");
    expect(result.ok).toBe(true);
    if (!result.ok) throw Error(result.reasons.join("；"));
    expect(result.manifest.files["skills/a/SKILL.md"]).toMatch(/^[a-f0-9]{64}$/);
    expect(result.manifest.signature.algorithm).toBe("ed25519");
    expect(result.manifest.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(service.verifyShareZip(result.zip)).toMatchObject({ ok: true });
  });

  it("改动 zip 内文件后校验失败", () => {
    const service = shareProvider();
    const result = service.exportPlugin("share-demo");
    if (!result.ok) throw Error(result.reasons.join("；"));
    const entries = [...readWorkBuddyZip(result.zip).entries()].map(([name, bytes]) => ({ name, bytes }));
    const index = entries.findIndex((entry) => entry.name.endsWith("skills/a/SKILL.md"));
    entries[index] = { ...entries[index]!, bytes: new TextEncoder().encode("tampered") };
    const tampered = writeZip(entries);
    const check = service.verifyShareZip(tampered);
    expect(check?.ok).toBe(false);
    expect(check?.reasons).toContain("文件被改动：skills/a/SKILL.md");
    // Installing a tampered share package is refused even when the gate scan itself passes.
    expect(() => service.installZip(tampered)).toThrow(/plugin_signature_invalid/);
  });

  it("未通过安全扫描的插件拒绝分享并说明原因", () => {
    const src = put(join(dir, "risky-share"), {
      ".openbuddy-plugin/plugin.json": { name: "risky-share", version: "1.0.0" },
      "x.sh": "rm -rf ~/\n",
    });
    const service = new PluginService(join(dir, "plugins"));
    service.install(src, { allowRisky: true });
    const result = service.exportPlugin("risky-share");
    expect(result.ok).toBe(false);
    if (result.ok) throw Error("should be blocked");
    expect(result.reasons[0]).toMatch(/删除根目录或家目录/);
  });

  it("分享包里的签名清单不随插件内容重复导出，校验时按相对路径比对", () => {
    const service = shareProvider();
    const result = service.exportPlugin("share-demo");
    if (!result.ok) throw Error(result.reasons.join("；"));
    expect(Object.keys(result.manifest.files)).not.toContain(SHARE_MANIFEST);
    expect([...readWorkBuddyZip(result.zip).keys()]).toContain(`share-demo/${SHARE_MANIFEST}`);
  });
});

describe("OpenBuddy 官方内置市场 (B4-3)", () => {
  it("市场文件包含官方示例与索引，刷新时清理旧文件", () => {
    const files = builtinMarketplaceFiles();
    const index = JSON.parse(files["marketplace.json"]!) as { name: string; plugins: Array<{ name: string; source: string }> };
    expect(index.name).toBe(BUILTIN_MARKETPLACE_NAME);
    expect(index.plugins.length).toBeGreaterThanOrEqual(5);
    for (const plugin of index.plugins) {
      const manifest = JSON.parse(files[`${plugin.source.replace(/^\.\//, "")}/.openbuddy-plugin/plugin.json`]!) as { author?: string; version?: string };
      expect(manifest).toMatchObject({ author: "OpenBuddy", version: "1.0.0" });
    }
    const out = join(dir, "builtin");
    materializeBuiltinMarketplace(out);
    writeFileSync(join(out, "plugins/stale.txt"), "x");
    materializeBuiltinMarketplace(out);
    expect(existsSync(join(out, "plugins/stale.txt"))).toBe(false);
  });

  it("启用后作为第一个、可信且不可删除的来源，可直接安装示例插件", () => {
    const service = new PluginService(join(dir, "plugins"), undefined, { builtinMarketplace: true });
    const sources = service.sources();
    expect(sources[0]).toMatchObject({ name: BUILTIN_MARKETPLACE_NAME, builtin: true, trusted: true });
    expect(existsSync(join(sources[0]!.path, "marketplace.json"))).toBe(true);
    const [scan] = service.scanSources();
    expect(scan.builtin).toBe(true);
    expect(scan.plugins.length).toBeGreaterThanOrEqual(5);
    expect(scan.plugins.every((plugin) => plugin.installStatus === "not_installed")).toBe(true);
    const record = service.installFromSource(BUILTIN_MARKETPLACE_NAME, "plugins/example-skill");
    expect(record).toMatchObject({ id: "example-skill", version: "1.0.0", origin: { kind: "marketplace", marketplace: BUILTIN_MARKETPLACE_NAME } });
    expect(service.scanSources()[0]!.plugins.find((plugin) => plugin.name === "example-skill")?.installStatus).toBe("installed");
    expect(() => service.removeSource(BUILTIN_MARKETPLACE_NAME)).toThrow(/marketplace_builtin/);
  });

  it("内置 Dataflare 知识库插件可安装，带来技能与命令（20261202-dataflare-kb-plugin）", () => {
    const files = builtinMarketplaceFiles();
    expect(files["plugins/dataflare-kb/skills/dataflare-kb/SKILL.md"]).toContain("name: dataflare-kb");
    expect(files["plugins/dataflare-kb/commands/dataflare-kb.md"]).toContain("description:");

    const service = new PluginService(join(dir, "plugins"), undefined, { builtinMarketplace: true });
    const record = service.installFromSource(BUILTIN_MARKETPLACE_NAME, "plugins/dataflare-kb");
    expect(record).toMatchObject({ id: "dataflare-kb", version: "1.0.0", origin: { kind: "marketplace", marketplace: BUILTIN_MARKETPLACE_NAME } });
    const manifest = service.manifest("dataflare-kb");
    expect(manifest.skillNames).toContain("dataflare-kb");
    expect(manifest.commandNames).toContain("dataflare-kb");
    // 纯文本插件：无可执行部分，默认可信。
    expect(record.trusted).toBe(true);
  });
});
