// 市场 / 插件 (20261130-buddy B1-4): plugins_list / action, marketplace_list / action — served by the host `plugins` module; no session needed.
import { invoke } from "../../ipc";
import type {
  MarketplaceListResponse,
  PluginsListResponse,
} from "@openbuddy/protocol/dto";

// ---------- plugins + marketplace (x.ai/plugins/*, x.ai/marketplace/*) ----------

/** List installed plugins via `x.ai/plugins/list`. */
export async function pluginsList(sessionId?: string): Promise<PluginsListResponse> {
  return invoke<PluginsListResponse>("plugins_list", { sessionId: sessionId ?? null });
}

/** Execute a plugin action (enable/disable/install/etc). */
export async function pluginsAction(
  sessionId: string | undefined,
  action: unknown,
): Promise<unknown> {
  return invoke("plugins_action", { sessionId: sessionId || null, action });
}

/** List marketplace sources + plugins via `x.ai/marketplace/list`. */
export async function marketplaceList(sessionId?: string): Promise<MarketplaceListResponse> {
  return invoke<MarketplaceListResponse>("marketplace_list", { sessionId: sessionId ?? null });
}

/** Execute a marketplace action (install/uninstall/refresh/add_source/remove_source). */
export async function marketplaceAction(
  sessionId: string | undefined,
  action: unknown,
): Promise<unknown> {
  return invoke("marketplace_action", { sessionId: sessionId || null, action });
}

// ---------- 安装门禁预检 (20261130-buddy B1-7) ----------

/** One gate scan hit (mirrors services/plugins/scan.ts `ScanFinding`). */
export interface PluginScanFinding {
  file: string;
  line: number;
  rule: string;
  severity: "block" | "warn";
  excerpt: string;
}

/** `plugins_inspect` result: the plugin manifest plus the gate scan; nothing is written. */
export interface PluginInspectResult {
  manifest: { id?: string; name?: string; version?: string; description?: string } & Record<string, unknown>;
  findings: PluginScanFinding[];
}

/** Pre-install check of a plugin directory via `plugins_inspect`. */
export async function pluginsInspect(path: string): Promise<PluginInspectResult> {
  return invoke<PluginInspectResult>("plugins_inspect", { path });
}

/** Pre-install check of one marketplace entry (`plugins_inspect {sourceUrlOrPath, pluginRelativePath}`). */
export async function pluginsInspectFromSource(sourceUrlOrPath: string, pluginRelativePath: string): Promise<PluginInspectResult> {
  return invoke<PluginInspectResult>("plugins_inspect", { sourceUrlOrPath, pluginRelativePath });
}

/** Pre-install check of a local plugin `.zip` (`plugins_inspect {zipPath}`). */
export async function pluginsInspectZip(zipPath: string): Promise<PluginInspectResult> {
  return invoke<PluginInspectResult>("plugins_inspect", { zipPath });
}

/** Install a local plugin `.zip` (`plugins_action {type: "install_zip", zipPath, allowRisky?}`). */
export async function pluginsInstallZip(zipPath: string, allowRisky = false): Promise<unknown> {
  return invoke("plugins_action", { sessionId: null, action: { type: "install_zip", zipPath, allowRisky } });
}

/** One usage counter in `<plugins>/usage.json` (B1-13). */
export interface PluginUsageCounter {
  count: number;
  lastUsedAt: number;
}

/** A plugin's usage: total plus one counter per component (`skills/x` / `commands/x` / `mcp/x` / `hooks/x`). */
export interface PluginUsage extends PluginUsageCounter {
  components: Record<string, PluginUsageCounter>;
  /** `YYYY-MM-DD` → 当天使用次数，用于数字助理的活跃热力图 (§7.6)。 */
  days?: Record<string, number>;
}

/** 使用遥测 (B1-13): `plugins_usage_get {pluginId}`. Counts only live on this machine. */
export async function pluginsUsageGet(pluginId: string): Promise<{ pluginId: string; usage: PluginUsage }> {
  return invoke("plugins_usage_get", { pluginId });
}

/** 组件单项开关 (B1-13): `plugins_action {type: "set_component", pluginId, component, enabled}`. */
export async function pluginsSetComponent(pluginId: string, component: string, enabled: boolean): Promise<{ disabledComponents: string[] }> {
  return invoke("plugins_action", { sessionId: null, action: { type: "set_component", pluginId, component, enabled } });
}

/** 迁移状态 (B1-2 / B1-12)：`plugins_list` 附带的 `migration`。 */
export interface PluginMigrationStatus {
  done: boolean;
  /** 旧加载器仍在代为服务已迁移的条目。 */
  legacyActive: boolean;
  at?: number;
  failure?: { at: number; step: string; error: string; backup: string };
}

/** Read the `migration` field the host attaches to `plugins_list`. */
export function migrationOf(response: unknown): PluginMigrationStatus | undefined {
  const value = (response as { migration?: unknown } | null)?.migration;
  return value && typeof value === "object" ? (value as PluginMigrationStatus) : undefined;
}

/** 改用新加载方式 (B1-12): `plugins_action {type: "retire_legacy"}`. */
export async function pluginsRetireLegacy(): Promise<{ migration: PluginMigrationStatus }> {
  return invoke("plugins_action", { sessionId: null, action: { type: "retire_legacy" } });
}

/** 重试迁移 (B1-12): `plugins_action {type: "retry_migration"}`. */
export async function pluginsRetryMigration(): Promise<{ migration: PluginMigrationStatus }> {
  return invoke("plugins_action", { sessionId: null, action: { type: "retry_migration" } });
}

/** 分享导出结果 (B4-2): `ok: false` 时 `reasons` 说明为什么不能分享。 */
export type PluginExportResult =
  | { ok: true; pluginId: string; path?: string; bytes: number; findings: PluginScanFinding[] }
  | { ok: false; pluginId: string; reasons: string[]; findings: PluginScanFinding[] };

/** 分享 (B4-2): `plugins_export {pluginId, destPath}` — 门禁通过才写出带签名的 zip。 */
export async function pluginsExport(pluginId: string, destPath?: string): Promise<PluginExportResult> {
  return invoke("plugins_export", { pluginId, ...(destPath ? { destPath } : {}) });
}

/** 从 npm 安装 (B1-5): `plugins_action {type: "install_npm", spec}` — 只读下载，不执行包内脚本。 */
export async function pluginsInstallNpm(spec: string, allowRisky = false): Promise<unknown> {
  return invoke("plugins_action", { sessionId: null, action: { type: "install_npm", spec, allowRisky } });
}

/** 从 git 安装单个插件 (B1-5): https / ssh / `owner/repo` 三种写法。 */
export async function pluginsInstallGit(url: string, allowRisky = false): Promise<unknown> {
  return invoke("plugins_action", { sessionId: null, action: { type: "install_git", url, allowRisky } });
}

/** 自动更新 (B4-1): 可信来源里已安装的插件有新版本时更新，用户改过的文件保留。 */
export async function pluginsAutoUpdate(): Promise<{
  updated: Array<{ id: string; from: string; to: string; keptEdits: string[] }>;
  skipped: Array<{ id: string; reason: string }>;
}> {
  return invoke("plugins_action", { sessionId: null, action: { type: "auto_update" } });
}

/**
 * Optional fields a registry-backed `plugins_list` entry may carry beyond `PluginEntry`
 * (20261130-buddy §7.1.8). All optional: the plugin page shows placeholders when a host omits them.
 */
export interface PluginEntryDetails {
  /** Where it came from: marketplace / dir / zip / migrated / user / import / builtin / agent. */
  origin?: { kind?: string; path?: string; marketplace?: string; relativePath?: string; importSource?: string };
  author?: string;
  /** Installed versions, oldest first. */
  versions?: string[];
  installedAt?: number;
  updatedAt?: number;
  findings?: PluginScanFinding[];
  commandNames?: string[];
  mcpServerNames?: string[];
  /** Hook event names the plugin registers (`SessionStart` / `PreToolUse` / …). */
  hookEvents?: string[];
  /** Components switched off inside the plugin (`skills/<name>` / `commands/<name>` / `mcp/<name>` / `hooks/<event>`). */
  disabledComponents?: string[];
  /** Created by the agent (plugin-creator, §7.3). */
  agentCreated?: boolean;
  /** Usage counters, when the host records them. */
  usage?: { runs?: number; lastUsedAt?: number };
}
