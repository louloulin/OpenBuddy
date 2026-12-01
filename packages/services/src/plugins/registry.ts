import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { PluginSourceKind } from "./manifest.js";
import type { ScanFinding } from "./scan.js";

/** Where an installed plugin came from, so 更新 / 重新安装 can find it again. */
export interface PluginOrigin {
  /**
   * `user` = 连接器页手动添加的 MCP 合成的连接器插件；`import` = 从外部客户端配置导入（B1-9 §7.1.5），
   * `path` 记来源配置文件。
   */
  kind: "dir" | "zip" | "marketplace" | "migrated" | "user" | "import" | "npm" | "git";
  /** `import` origins: which client config (`claude-desktop` / `cursor` / …). */
  importSource?: string;
  path: string;
  marketplace?: string;
  relativePath?: string;
}

/** One row of `<pi>/plugins/registry.json` (20261130-buddy §7.1.8). */
export interface PluginRecord {
  id: string;
  name: string;
  /** The active version; its files live in `store/<id>/<version>/`. */
  version: string;
  description?: string;
  author?: string;
  source: PluginSourceKind;
  origin: PluginOrigin;
  enabled: boolean;
  /** Executable parts (MCP / hooks / extensions) only run once the user trusts the plugin. */
  trusted: boolean;
  installedAt: number;
  updatedAt: number;
  /** Installed versions, oldest first; at most `MAX_VERSIONS` are kept on disk. */
  versions: string[];
  /** sha256 per file of the active version at install time: a mismatch means 用户改过. */
  fileHashes: Record<string, string>;
  findings: ScanFinding[];
  /** MCP servers this plugin registered in 连接器 (registered disabled until trusted). */
  mcpRegistered: string[];
  /** Digest of the executable parts; trust resets when an update changes it. */
  execDigest: string;
  /**
   * 迁移项原地登记 (B1-2 §7.1.10)：能力包 / Pi 包 / 技能目录 / 手动 MCP / `<pi>/prompts` 不复制进
   * store，组成部分以绝对路径记在这里，旧文件原样保留，失败时旧路径照常可用。
   */
  linked?: PluginLink;
  /** Components switched off inside an enabled plugin: `skills/<name>` / `commands/<name>` / `mcp/<name>`. */
  disabledComponents?: string[];
}

/** Components of a plugin registered in place (no copy in `store/`). */
export interface PluginLink {
  /** The original directory, left untouched (display, 用户改过 hashes). Absent for synthesized plugins. */
  root?: string;
  skills: Array<{ name: string; path: string }>;
  prompts: Array<{ name: string; path: string }>;
  /** Every `*.md` here belongs to the plugin unless another plugin claims it (「我的命令」). */
  promptDir?: string;
  extensions: string[];
}

/** Outcome of the one-shot legacy migration (B1-2). */
export interface MigrationState {
  version: 1;
  at: number;
  /** `<plugins>/migration-backup/<stamp>/` holding the pre-migration copies. */
  backup: string;
  /** True while the old loaders (skillPaths / promptsOverride / mcp.json) still serve the migrated items. */
  legacyActive: boolean;
  /** Plugin ids the migration created. */
  plugins: string[];
}

export interface MarketplaceSource {
  name: string;
  path: string;
  /** Git URL when the source was cloned; refresh pulls it. */
  url?: string;
  /** OpenBuddy 官方内置市场 (B4-3)：随应用分发、不可删除。 */
  builtin?: boolean;
  /** 可信来源 (B4-1)：其中已安装的插件可以自动更新。内置市场默认可信。 */
  trusted?: boolean;
}

export interface RegistryFile {
  schemaVersion: 1;
  plugins: Record<string, PluginRecord>;
  marketplaces: MarketplaceSource[];
  migration?: MigrationState;
}

export const MAX_VERSIONS = 5;

const empty = (): RegistryFile => ({ schemaVersion: 1, plugins: {}, marketplaces: [] });

/** Read-modify-write of the registry file with an atomic replace. */
export class PluginRegistry {
  constructor(readonly path: string) {}

  read(): RegistryFile {
    try {
      const data = JSON.parse(readFileSync(this.path, "utf8")) as Partial<RegistryFile>;
      if (data.schemaVersion !== 1 || !data.plugins || typeof data.plugins !== "object") return empty();
      return {
        schemaVersion: 1,
        plugins: data.plugins,
        marketplaces: Array.isArray(data.marketplaces) ? data.marketplaces : [],
        ...(data.migration && typeof data.migration === "object" ? { migration: data.migration } : {}),
      };
    } catch {
      return empty();
    }
  }

  write(value: RegistryFile): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
    renameSync(tmp, this.path);
  }

  update<T>(fn: (value: RegistryFile) => T): T {
    const value = this.read();
    const result = fn(value);
    this.write(value);
    return result;
  }
}

/** sha256 of every regular file below `root` (relative `/` paths). */
export function hashTree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(root)) return out;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out[relative(root, path).split("\\").join("/")] = createHash("sha256").update(readFileSync(path)).digest("hex");
    }
  };
  walk(root);
  return out;
}
