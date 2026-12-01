import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { readWorkBuddyZip } from "../agents/workbuddy.js";
import { parseGitSource } from "./git-source.js";
import { within, type PluginManifest } from "./manifest.js";
import type { PluginRecord } from "./registry.js";
import type { ScanFinding } from "./scan.js";
import { fail, type InstallOptions, type PluginExec } from "./service-shared.js";
import type { ShareManifest } from "./share.js";

/**
 * 安装来源 (20261130-buddy B1-5) 从 service.ts 拆出：zip / npm / git 的下载与解包。
 * service 只保留注册表语义，这里只负责「把远端字节变成本地目录」，再交给 host.install。
 */

export interface InstallSourcesHost {
  exec: PluginExec;
  install(path: string, options?: InstallOptions): PluginRecord;
  inspect(path: string): { manifest: PluginManifest; findings: ScanFinding[] };
  verifyShareDir(root: string): { ok: boolean; reasons: string[]; manifest?: ShareManifest } | undefined;
}

/** Extract a zip (WorkBuddy / Claude 插件导出包) to a temp dir, run `fn` on the plugin root, then clean up. */
export function withZip<T>(buffer: Buffer, fn: (root: string) => T): T {
  const files = readWorkBuddyZip(buffer);
  const temp = mkdtempSync(join(tmpdir(), "openbuddy-plugin-"));
  try {
    for (const [name, bytes] of files) {
      const out = resolve(temp, name);
      if (!within(temp, out)) continue;
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, bytes);
    }
    // A zip usually wraps everything in one top-level folder.
    const entries = readdirSync(temp, { withFileTypes: true });
    const root = entries.length === 1 && entries[0].isDirectory() ? join(temp, entries[0].name) : temp;
    return fn(root);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** Preview a zip without installing. */
export function inspectZipFrom(host: InstallSourcesHost, buffer: Buffer): { manifest: PluginManifest; findings: ScanFinding[] } {
  return withZip(buffer, (root) => host.inspect(root));
}

/** Install from a zip; a signed share package must still match its signature. */
export function installZipFrom(
  host: InstallSourcesHost,
  buffer: Buffer,
  options: InstallOptions & { name?: string } = {},
): PluginRecord {
  return withZip(buffer, (root) => {
    const check = host.verifyShareDir(root);
    if (check && !check.ok) fail("plugin_signature_invalid", `分享包校验失败：${check.reasons.slice(0, 3).join("；")}`);
    return host.install(root, {
      ...options,
      origin: options.origin ?? { kind: "zip", path: options.name ?? "plugin.zip" },
    });
  });
}

/** Reject packages containing symlinks (a tarball or repo could point outside the plugin). */
function assertNoSymlinks(root: string): void {
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry === ".git") continue;
      const full = join(dir, entry);
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) fail("plugin_invalid", `包内含符号链接：${relative(root, full)}`);
      if (stat.isDirectory()) walk(full);
    }
  };
  walk(root);
}

/**
 * 从 npm 安装：`npm pack --ignore-scripts` 把 tarball 下载到临时目录，解包后走普通安装；
 * 全程不执行包里的任何 install / prepare 脚本。
 */
export async function installNpmFrom(
  host: InstallSourcesHost,
  spec: string,
  options: Omit<InstallOptions, "origin"> = {},
): Promise<PluginRecord> {
  const value = spec.trim();
  if (!value || value.startsWith("-") || /[\s\0]/.test(value) || value.length > 214) fail("plugin_invalid", "非法的 npm 包名");
  const temp = mkdtempSync(join(tmpdir(), "openbuddy-npm-"));
  try {
    const env = {
      ...process.env,
      npm_config_ignore_scripts: "true",
      npm_config_audit: "false",
      npm_config_fund: "false",
    };
    await host.exec("npm", ["pack", value, "--ignore-scripts", "--pack-destination", temp], { cwd: temp, timeout: 120_000, env });
    const tarball = readdirSync(temp).find((name) => name.endsWith(".tgz")) ?? fail("plugin_not_found", `npm 没有下载到包：${value}`);
    const out = join(temp, "unpacked");
    mkdirSync(out);
    await host.exec("tar", ["-xzf", join(temp, tarball), "-C", out], { timeout: 60_000 });
    const root = existsSync(join(out, "package")) ? join(out, "package") : out;
    assertNoSymlinks(root);
    return host.install(root, { ...options, origin: { kind: "npm", path: value } });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** 从 git 仓库直接安装单个插件：浅克隆到临时目录后安装；三种地址写法见 `parseGitSource`。 */
export async function installGitFrom(
  host: InstallSourcesHost,
  address: string,
  options: Omit<InstallOptions, "origin"> = {},
): Promise<PluginRecord> {
  const git = parseGitSource(address) ?? fail("plugin_invalid", `不是 git 地址：${address}`);
  const temp = mkdtempSync(join(tmpdir(), "openbuddy-git-"));
  try {
    const dir = join(temp, git.name);
    await host.exec("git", ["clone", "--depth", "1", "--", git.url, dir], { timeout: 120_000 });
    assertNoSymlinks(dir);
    return host.install(dir, { ...options, origin: { kind: "git", path: git.url } });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
