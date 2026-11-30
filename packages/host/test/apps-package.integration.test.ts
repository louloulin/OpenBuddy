// @vitest-environment node
/**
 * 从文件安装应用包 (.obapp，20261130-upup-dynamic)，真实宿主 + 真实 Pi 包管理器：
 *
 * - 安装：解压到 `<userData>/apps/<id>/<version>-<commit8>`，重建 marker 里的链接，登记为本地 Pi 包并启用；
 * - 同一个包再装一次返回 unchanged；
 * - 新版本替换旧版本，只保留当前 + 上一版本两个目录，上一版本可回滚；
 * - 应用包不能在线更新；卸载删掉 `<userData>/apps/<id>`；
 * - 拒绝缺 marker / 带 `..` 路径的包；
 * - apps_reconcile 清掉旧版内置目录的登记（bundledAppPaths）。
 */
import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createEngineHandlers } from "@openbuddy/host/handlers";

/** `pnpm pack:upup` 的产物；OPENBUDDY_APP_PACKAGE 可指定别的包。 */
const realPackage = (() => {
  if (process.env.OPENBUDDY_APP_PACKAGE) return process.env.OPENBUDDY_APP_PACKAGE;
  const dir = resolve(__dirname, "../../../release/apps");
  if (!existsSync(dir)) return undefined;
  const files = readdirSync(dir).filter((f) => /^upup-.*\.obapp$/.test(f)).sort();
  return files.length ? join(dir, files[files.length - 1]!) : undefined;
})();
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tmp(prefix: string) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 最小应用包：一个扩展 + 一个依赖，依赖经 marker 里的链接暴露为 `node_modules/@fin/core`。 */
function finPackage(root: string, version: string, commit: string, opts: { marker?: boolean } = {}) {
  const dir = join(root, `src-${version}`);
  mkdirSync(join(dir, "packages", "core"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "finapp", version, pi: { extensions: ["./ext.js"], app: { kind: "app", tagline: "证券投研", category: "finance" } } }));
  writeFileSync(join(dir, "packages", "core", "index.js"), "export const v = 1;\n");
  writeFileSync(join(dir, "ext.js"), `export default function (pi) { pi.registerTool({ name: "fin_quote", label: "q", description: "q", parameters: { type: "object", properties: {} }, async execute() { return { content: [{ type: "text", text: "ok" }], details: {} }; } }); }\n`);
  if (opts.marker !== false) {
    writeFileSync(
      join(dir, ".openbuddy-app.json"),
      JSON.stringify({ format: 1, id: "finapp", version, commit, links: [{ path: "node_modules/@fin/core", target: "../../packages/core" }] }),
    );
  }
  const file = join(root, `finapp-${version}-${commit.slice(0, 8)}.obapp`);
  execFileSync("tar", ["-czf", file, "-C", dir, "."], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  return file;
}

async function host(userData: string) {
  const app = await createEngineHandlers({
    userDataDir: userData,
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (v: string) => Buffer.from(v), decryptString: (b: Buffer) => b.toString() },
    emit: () => {},
    shell: { openPath: async () => "", showItemInFolder: () => {}, openExternal: async () => {} },
  });
  cleanups.push(() => app.dispose());
  return app.handlers as Record<string, (p: Record<string, unknown>) => Promise<any>>;
}

describe("从文件安装应用包 (.obapp)", () => {
  it("安装、幂等、升级只留两版、拒绝在线更新、回滚、卸载", { timeout: 120_000 }, async () => {
    const root = tmp("openbuddy-obapp-");
    const userData = join(root, "userData");
    const appDir = join(userData, "apps", "finapp");
    const h = await host(userData);

    const v1 = await h.apps_install_package({ path: finPackage(root, "1.0.0", "aaaaaaaa1111") });
    expect(v1).toMatchObject({ installed: true, app: "finapp", version: "1.0.0", extensionsEnabled: true, replaced: [] });
    expect(v1.path).toBe(join(appDir, "1.0.0-aaaaaaaa"));
    const link = join(v1.path, "node_modules", "@fin", "core");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(link, "index.js"), "utf8")).toContain("v = 1");

    const apps = (await h.apps_list({})) as Array<{ id: string; installedPath?: string; packed?: { commit?: string }; enabled?: boolean }>;
    const fin = apps.find((a) => a.id === "finapp");
    expect(fin).toMatchObject({ installedPath: v1.path, packed: { commit: "aaaaaaaa1111" }, enabled: true });

    // 同一个包再装一次。
    expect(await h.apps_install_package({ path: finPackage(root, "1.0.0", "aaaaaaaa1111") })).toMatchObject({ unchanged: true, path: v1.path });

    // 应用包不能在线更新。
    await expect(h.apps_update({ packageSource: v1.path })).rejects.toThrow(/app_package/);

    // v2、v3：每次替换旧副本，只留当前和上一版本。
    const v2 = await h.apps_install_package({ path: finPackage(root, "2.0.0", "bbbbbbbb2222") });
    expect(v2.replaced).toEqual([v1.path]);
    const v3 = await h.apps_install_package({ path: finPackage(root, "3.0.0", "cccccccc3333") });
    expect(v3.replaced).toEqual([v2.path]);
    expect(readdirSync(appDir).sort()).toEqual(["2.0.0-bbbbbbbb", "3.0.0-cccccccc"]);
    const packages = (await h.agent_extensions_packages({})) as Array<{ source: string }>;
    expect(packages.map((p) => p.source)).toEqual([v3.path]);
    expect(readdirSync(join(userData, "apps")).filter((n) => n.startsWith(".staging-"))).toEqual([]);

    // 回滚到上一版本目录。
    const rolled = await h.apps_rollback({ packageSource: v3.path });
    expect(rolled.rolledBackTo).toBe(v2.path);
    expect(((await h.agent_extensions_packages({})) as Array<{ source: string }>).map((p) => p.source)).toEqual([v2.path]);

    // 卸载连同 `<apps>/finapp` 一起删掉。
    await h.apps_uninstall({ packageSource: v2.path });
    expect(existsSync(appDir)).toBe(false);
    expect(((await h.apps_list({})) as Array<{ id: string }>).some((a) => a.id === "finapp")).toBe(false);
  });

  it("拒绝缺 marker、路径越界的包", { timeout: 60_000 }, async () => {
    const root = tmp("openbuddy-obapp-bad-");
    const h = await host(join(root, "userData"));
    await expect(h.apps_install_package({ path: finPackage(root, "1.0.0", "aaaaaaaa", { marker: false }) })).rejects.toThrow(/invalid_app_package/);

    const evil = join(root, "evil");
    mkdirSync(join(evil, "a"), { recursive: true });
    writeFileSync(join(evil, "x.txt"), "x");
    const file = join(root, "evil.obapp");
    // `a/../../x.txt` 解压时会越出目标目录。
    execFileSync("tar", ["-czf", file, "-C", evil, "a/../x.txt"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
    await expect(h.apps_install_package({ path: file })).rejects.toThrow(/不安全的路径|invalid_app_package/);
    await expect(h.apps_install_package({ path: join(root, "x.zip") })).rejects.toThrow(/invalid_app_package/);
    expect(readdirSync(join(root, "userData", "apps")).filter((n) => n.startsWith(".staging-"))).toEqual([]);
  });

  it("apps_reconcile 清掉旧版内置目录的登记", { timeout: 60_000 }, async () => {
    const root = tmp("openbuddy-obapp-reconcile-");
    const userData = join(root, "userData");
    const old = join(root, "OpenBuddy.app", "Resources", "finapp");
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, "package.json"), JSON.stringify({ name: "finapp", version: "1.0.0", pi: { extensions: ["./ext.js"], app: { kind: "app", tagline: "t", category: "finance" } } }));
    writeFileSync(join(old, "ext.js"), "export default function () {}\n");
    let h = await host(userData);
    await h.agent_extensions_install_package({ source: old });
    // 模拟旧版留下的登记（宿主设置 `<userData>/pi/openbuddy.json`）。
    const path = join(userData, "pi", "openbuddy.json");
    const config = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
    writeFileSync(path, JSON.stringify({ ...config, bundledAppPaths: [old] }));

    h = await host(userData);
    expect(await h.apps_reconcile({})).toEqual({ removed: [old] });
    expect(((await h.agent_extensions_packages({})) as Array<{ source: string }>).map((p) => p.source)).toEqual([]);
    expect(await h.apps_reconcile({})).toEqual({ removed: [] });
  });

  it.skipIf(!realPackage)("真实 UpUp 应用包：安装后新会话拿到 UpUp 工具，不跑 git/npm", { timeout: 300_000 }, async () => {
    const root = tmp("openbuddy-obapp-upup-");
    const h = await host(join(root, "userData"));
    await h.agent_init({ cwd: root });
    const started = Date.now();
    const result = await h.apps_install_package({ path: realPackage! });
    const installMs = Date.now() - started;
    expect(result).toMatchObject({ installed: true, app: "upup" });
    await h.folder_trust_respond({ cwd: root, trusted: true });
    await h.providers_save_provider({ provider: { id: "fx", providerKind: "custom", baseUrl: "http://127.0.0.1:9/v1", apiBackend: "chat_completions", authScheme: "bearer", apiKey: "x" } });
    await h.providers_save_model({ model: { modelId: "fx", providerId: "fx", contextWindow: 64000 } });
    const sid = (await h.agent_new_session({ cwd: root, modelId: "fx" })) as string;
    const tools = (await h.agent_session_tools({ sessionId: sid })) as string[];
    const upupTools = tools.filter((name) => name.startsWith("upup_"));
    const app = ((await h.apps_list({})) as Array<{ id: string; packed?: unknown; version?: string }>).find((a) => a.id === "upup");
    console.log("OBAPP_UPUP", JSON.stringify({ file: realPackage, installMs, path: result.path, version: app?.version, packed: app?.packed, tools: tools.length, upupTools: upupTools.length }));
    expect(app?.packed).toBeTruthy();
    expect(upupTools.length).toBeGreaterThan(100);
    expect(tools).toContain("upup_market_data_quote");
  });
});
