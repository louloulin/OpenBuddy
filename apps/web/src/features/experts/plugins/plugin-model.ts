import type { PluginEntry } from "@openbuddy/protocol/dto";
import type { PluginEntryDetails } from "@openbuddy/client/agent-client";

/** A `plugins_list` entry plus the optional registry fields (§7.1.8). */
export type PluginRow = PluginEntry & PluginEntryDetails;

/** 已安装按来源分组 (§7.1.11)，顺序即展示顺序。 */
export type PluginGroup = "builtin" | "market" | "local" | "mine" | "agent" | "imported";

export const GROUP_LABEL: Record<PluginGroup, string> = {
  builtin: "内置",
  market: "市场",
  local: "本地",
  mine: "我创建的",
  agent: "智能体创建的",
  imported: "导入的",
};
export const GROUP_ORDER: PluginGroup[] = ["builtin", "market", "local", "mine", "agent", "imported"];

/** 随应用分发的内置插件包：origin 标了 builtin，或 id 用 openbuddy-* / builtin-* 前缀（与技能 tier 判定一致）。 */
export const isBuiltinPlugin = (p: { id?: string; origin?: { kind?: string } }) =>
  p.origin?.kind === "builtin" || (!!p.id && (p.id.startsWith("openbuddy-") || p.id.startsWith("builtin-")));

/** Which source group a plugin belongs to; hosts without `origin` fall back to `marketplaceSource`. */
export function pluginGroup(p: PluginRow): PluginGroup {
  if (isBuiltinPlugin(p)) return "builtin";
  if (p.agentCreated) return "agent";
  switch (p.origin?.kind) {
    case "builtin": return "builtin";
    case "marketplace": return "market";
    case "user": return "mine";
    case "agent": return "agent";
    case "import":
    case "migrated": return "imported";
    case "dir":
    case "zip": return "local";
  }
  return p.marketplaceSource ? "market" : "local";
}

export function groupPlugins(list: PluginRow[]): { group: PluginGroup; items: PluginRow[] }[] {
  return GROUP_ORDER.map((group) => ({ group, items: list.filter((p) => pluginGroup(p) === group) })).filter((g) => g.items.length > 0);
}

/** MCP / hooks only run once trusted, so the trust switch is meaningful only for these. */
export const hasExecutable = (p: PluginRow) => (p.mcpServerCount ?? 0) + (p.hookCount ?? 0) > 0;

export function sourceText(p: PluginRow): string {
  const group = GROUP_LABEL[pluginGroup(p)];
  const where = p.origin?.marketplace || p.marketplaceSource || p.origin?.importSource;
  return where ? `${group} · ${where}` : group;
}

export const formatTime = (ms?: number) => (ms ? new Date(ms).toLocaleString("zh-CN", { hour12: false }) : "—");
