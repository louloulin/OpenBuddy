import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";

/** What the runtime extension saw; attribution to a plugin happens here (B1-13). */
export type PluginUsageEvent =
  | { kind: "mcp"; toolName: string }
  | { kind: "skill"; path?: string; name?: string }
  | { kind: "command"; name: string }
  | { kind: "hook"; pluginId: string; event: string };

export interface PluginUsageCounter {
  count: number;
  lastUsedAt: number;
}

/** One plugin's counters: a total, one per component, plus a per-day count for the 活跃热力图 (§7.6). */
export interface PluginUsageEntry extends PluginUsageCounter {
  components: Record<string, PluginUsageCounter>;
  /** `YYYY-MM-DD` → 当天使用次数；旧文件没有这一项，读取时按空热力图处理。 */
  days?: Record<string, number>;
}

/** `<plugins>/usage.json`: per plugin a total plus one counter per component (`skills/x` / `commands/x` / `mcp/x` / `hooks/x`). */
export interface PluginUsageFile {
  version: 1;
  plugins: Record<string, PluginUsageEntry>;
}

/** The parts of a plugin the attribution index needs (built from `PluginService.list()` + manifests). */
export interface PluginUsageOwner {
  id: string;
  skills: Array<{ name: string; path: string }>;
  commandNames: string[];
  mcpServerNames: string[];
}

/** Pi exposes MCP tools as `mcp__<server>__<tool>` with characters outside `[A-Za-z0-9_]` turned into `_`. */
const mcpKey = (name: string) => name.replace(/[^A-Za-z0-9_]/g, "_");

const INDEX_TTL_MS = 2_000;

/** Heatmap retention: keep the last N calendar-day buckets (a year + margin). */
const DAYS_KEPT = 400;

const dayKey = (at: number) => new Date(at).toISOString().slice(0, 10);

/**
 * 使用遥测 (20261130-buddy B1-13)：运行时扩展上报"用到了什么"，这里归到插件与组成部分并计数。
 * 计数只存在本机 `<plugins>/usage.json`；写失败不影响会话。
 */
export class PluginUsageStore {
  private index: { at: number; owners: PluginUsageOwner[] } | undefined;

  constructor(
    readonly path: string,
    private readonly owners: () => PluginUsageOwner[],
    private readonly now: () => number = Date.now,
  ) {}

  read(): PluginUsageFile {
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as PluginUsageFile;
      if (parsed && parsed.version === 1 && parsed.plugins && typeof parsed.plugins === "object") return parsed;
    } catch {
      /* missing or damaged: start over */
    }
    return { version: 1, plugins: {} };
  }

  /** One plugin's counters (`plugins_usage_get`). */
  get(pluginId: string): PluginUsageFile["plugins"][string] | undefined {
    return this.read().plugins[pluginId];
  }

  /** Resolve the event to `(pluginId, component)`; undefined when no installed plugin owns it. */
  attribute(event: PluginUsageEvent): { pluginId: string; component: string } | undefined {
    if (event.kind === "hook") return { pluginId: event.pluginId, component: `hooks/${event.event}` };
    const owners = this.ownerIndex();
    if (event.kind === "mcp") {
      const match = /^mcp__(.+?)__.+$/.exec(event.toolName);
      if (!match) return undefined;
      const server = match[1];
      for (const owner of owners) {
        const name = owner.mcpServerNames.find((candidate) => candidate === server || mcpKey(candidate) === server);
        if (name) return { pluginId: owner.id, component: `mcp/${name}` };
      }
      return undefined;
    }
    if (event.kind === "command") {
      const name = event.name.replace(/^\//, "");
      // `/skill:<name>` is Pi's explicit skill invocation.
      if (name.startsWith("skill:")) return this.attribute({ kind: "skill", name: name.slice(6) });
      const owner = owners.find((candidate) => candidate.commandNames.includes(name));
      return owner ? { pluginId: owner.id, component: `commands/${name}` } : undefined;
    }
    if (event.path) {
      const file = resolve(event.path);
      for (const owner of owners)
        for (const skill of owner.skills) {
          const root = resolve(skill.path);
          const dir = /\.md$/i.test(root) ? dirname(root) : root;
          if (file === root || file === dir || file.startsWith(dir + sep)) return { pluginId: owner.id, component: `skills/${skill.name}` };
        }
      return undefined;
    }
    if (event.name) {
      const owner = owners.find((candidate) => candidate.skills.some((skill) => skill.name === event.name));
      return owner ? { pluginId: owner.id, component: `skills/${event.name}` } : undefined;
    }
    return undefined;
  }

  /** Count one use. Returns the attribution so callers can tag signals with the plugin. Never throws. */
  record(event: PluginUsageEvent): { pluginId: string; component: string } | undefined {
    let hit: { pluginId: string; component: string } | undefined;
    try {
      hit = this.attribute(event);
      if (!hit) return undefined;
      const file = this.read();
      const at = this.now();
      const entry = (file.plugins[hit.pluginId] ??= { count: 0, lastUsedAt: at, components: {} });
      entry.count++;
      entry.lastUsedAt = at;
      const day = dayKey(at);
      const days = (entry.days ??= {});
      days[day] = (days[day] ?? 0) + 1;
      const keys = Object.keys(days);
      if (keys.length > DAYS_KEPT) {
        for (const stale of keys.sort().slice(0, keys.length - DAYS_KEPT)) delete days[stale];
      }
      const component = (entry.components[hit.component] ??= { count: 0, lastUsedAt: at });
      component.count++;
      component.lastUsedAt = at;
      this.write(file);
    } catch {
      /* usage is best effort */
    }
    return hit;
  }

  /** Drop a plugin's counters (卸载). */
  forget(pluginId: string): void {
    const file = this.read();
    if (!(pluginId in file.plugins)) return;
    delete file.plugins[pluginId];
    this.write(file);
  }

  private ownerIndex(): PluginUsageOwner[] {
    const at = this.now();
    if (!this.index || at - this.index.at > INDEX_TTL_MS) this.index = { at, owners: this.owners() };
    return this.index.owners;
  }

  private write(file: PluginUsageFile): void {
    const dir = dirname(this.path);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(file, null, 2), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}
