import type { AppSettings } from "../settings/settings.js";
import type { PluginService } from "./service.js";

/**
 * 通用会话开关表 (20261130-buddy B1-11)：某个会话里关掉的技能 / 插件，存在 `sessionToggles[sessionId]`。
 * MCP 不在这里：它仍由 `sessionMcpDisabled` + 会话重载生效。技能与插件由引擎扩展按回合读取，所以下一回合即生效。
 */
interface ConfigStore {
  read(): AppSettings;
  write(value: AppSettings): void;
}

export type SessionToggleTarget = "skill" | "plugin";

export function sessionOffOf(config: ConfigStore, sessionId: string): { skills: string[]; plugins: string[] } {
  const entry = config.read().sessionToggles?.[sessionId];
  return { skills: [...(entry?.skills ?? [])], plugins: [...(entry?.plugins ?? [])] };
}

export function setSessionToggle(config: ConfigStore, sessionId: string, kind: SessionToggleTarget, name: string, enabled: boolean): void {
  const value = config.read();
  const current = value.sessionToggles?.[sessionId] ?? {};
  const key = kind === "skill" ? "skills" : "plugins";
  const set = new Set(current[key] ?? []);
  if (enabled) set.delete(name);
  else set.add(name);
  const next = { ...current, [key]: [...set] };
  const all = { ...(value.sessionToggles ?? {}) };
  if (!next.skills?.length && !next.plugins?.length) delete all[sessionId];
  else all[sessionId] = next;
  value.sessionToggles = all;
  config.write(value);
}

/** Directories whose skills belong to `pluginIds`: the plugin root plus every linked skill path. */
export function pluginSkillRoots(plugins: PluginService, pluginIds: readonly string[]): string[] {
  const out: string[] = [];
  for (const id of pluginIds) {
    const record = plugins.get(id);
    if (!record) continue;
    const root = plugins.rootOf(record);
    if (root) out.push(root);
    for (const skill of record.linked?.skills ?? []) out.push(skill.path);
  }
  return out;
}
