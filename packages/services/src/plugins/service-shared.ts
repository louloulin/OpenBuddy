import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { PluginManifest } from "./manifest.js";
import { hashTree, type PluginOrigin } from "./registry.js";

/**
 * PluginService 与市场模块 (market.ts) 共用的类型与小工具。只依赖 manifest / registry，
 * 让 service → market → service-shared 保持单向依赖。
 */

const execFileAsync = promisify(execFile);

/** How the service runs `git` / `npm` / `tar` (injectable so tests never touch the network). */
export type PluginExec = (command: string, args: string[], options: { cwd?: string; timeout?: number; env?: NodeJS.ProcessEnv }) => Promise<{ stdout: string }>;

export const defaultExec: PluginExec = async (command, args, options) => {
  const { stdout } = await execFileAsync(command, args, {
    ...options,
    maxBuffer: 16 * 1024 * 1024,
  });
  return { stdout: String(stdout) };
};

/** Result of `autoUpdate` (B4-1). */
export interface AutoUpdateResult {
  updated: Array<{ id: string; from: string; to: string; keptEdits: string[] }>;
  skipped: Array<{ id: string; reason: string }>;
}

export interface InstallOptions {
  origin?: PluginOrigin;
  /** Install even when the gate scan has `block` findings (the user confirmed). */
  allowRisky?: boolean;
  /** Start disabled (默认启用). */
  enabled?: boolean;
  /**
   * MCP servers already present in 连接器 that this plugin owns from now on (B1-9: 手动 MCP / 导入
   * 合成连接器插件). They are recorded in `mcpRegistered`, so 卸载 removes them too.
   */
  adoptMcp?: string[];
  /** Force the trust state (the user typed the server in 连接器 themselves → trusted). */
  trusted?: boolean;
}

export const fail = (code: string, message: string): never => {
  throw Error(`${code}: ${message}`);
};

export const safeVersion = (value: string) => value.replace(/[^A-Za-z0-9._+-]/g, "_").slice(0, 64) || "0.0.0";

/** Digest of the executable declarations, so an update that changes them drops trust again. */
export function execDigestOf(manifest: PluginManifest, root: string): string {
  const hash = createHash("sha256");
  hash.update(
    JSON.stringify({
      mcp: manifest.mcpServers,
      hooks: manifest.hooks,
      ext: manifest.extensions,
    }),
  );
  for (const rel of manifest.extensions) {
    const path = resolve(root, rel);
    if (existsSync(path) && statSync(path).isFile()) hash.update(readFileSync(path));
  }
  // Hook commands usually call scripts under hooks/: editing them must also drop trust.
  if (manifest.hookCount > 0) for (const [rel, sha] of Object.entries(hashTree(join(root, "hooks"))).sort()) hash.update(`${rel}:${sha}`);
  return hash.digest("hex");
}
