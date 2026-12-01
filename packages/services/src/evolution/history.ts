import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * 进化历史快照 (20261130-buddy §6.7 / B3-7)。
 *
 * 每一次会改变产物（画像、用户规则、经验、技能版本）的动作都落一份快照：
 * `<appData>/evolution/history/<at>-<id>.json`，保留 90 天。快照里带变更前后的**原文**，
 * 撤销就是把它写回去，因此「重置后恢复、内容逐字节一致」由快照本身保证。
 *
 * 本模块只做持久化；把快照写回哪里（记忆服务、经验文件、插件版本）由调用方 `EvolutionCenter` 决定。
 */
export const HISTORY_RETENTION_DAYS = 90;
export const HISTORY_MAX_ITEMS = 2_000;
/** Snapshots are bounded: a single note/lesson/profile is far below this. */
const SNAPSHOT_MAX = 128_000;

export type HistoryKind = "memory" | "lesson" | "skill" | "profile" | "rule";

export interface HistoryRecord {
  id: string;
  kind: HistoryKind;
  title: string;
  /** ISO time of the change. */
  at: string;
  /** What happened, in the user's words: 「新增经验」「晋升技能 1.0.0 → 1.0.1」. */
  action: string;
  revertible: boolean;
  /** Exact text before the change (`null` = the target did not exist). */
  before?: string | null;
  /** Exact text after the change. */
  after?: string | null;
  /** Where to write it back; kind-specific (file path, plugin/version, profile section). */
  meta?: Record<string, unknown>;
  reverted?: boolean;
}

const pad = (n: number) => String(n).padStart(2, "0");
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const historyDirOf = (appData: string) => join(appData, "evolution", "history");

const snap = (value: string | null | undefined): string | null | undefined =>
  value === undefined ? undefined : value === null ? null : value.length > SNAPSHOT_MAX ? `${value.slice(0, SNAPSHOT_MAX)}…` : value;

function normalize(record: HistoryRecord): HistoryRecord {
  return {
    ...record,
    title: record.title.replace(/\s+/g, " ").trim().slice(0, 200),
    action: record.action.replace(/\s+/g, " ").trim().slice(0, 200),
    ...(record.before !== undefined ? { before: snap(record.before) } : {}),
    ...(record.after !== undefined ? { after: snap(record.after) } : {}),
  };
}

export class HistoryStore {
  readonly dir: string;
  constructor(
    appData: string,
    private now: () => Date = () => new Date(),
  ) {
    this.dir = historyDirOf(appData);
  }

  /** Append one snapshot; prunes old items afterwards (best effort). */
  async append(record: Omit<HistoryRecord, "id" | "at"> & { at?: string; id?: string }): Promise<HistoryRecord> {
    const full = normalize({
      id: record.id ?? randomUUID(),
      at: record.at ?? this.now().toISOString(),
      kind: record.kind,
      title: record.title,
      action: record.action,
      revertible: record.revertible,
      ...(record.before !== undefined ? { before: record.before } : {}),
      ...(record.after !== undefined ? { after: record.after } : {}),
      ...(record.meta ? { meta: record.meta } : {}),
      ...(record.reverted ? { reverted: true } : {}),
    });
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await writeFile(join(this.dir, `${Date.parse(full.at)}-${full.id}.json`), JSON.stringify(full, null, 2), { mode: 0o600 });
    await this.prune().catch(() => undefined);
    return full;
  }

  /** Newest first. */
  async list(limit = 50): Promise<HistoryRecord[]> {
    const all = await this.readAll();
    return all.slice(0, Math.max(1, Math.min(limit, HISTORY_MAX_ITEMS)));
  }

  async get(id: string): Promise<HistoryRecord | undefined> {
    return (await this.readAll()).find((r) => r.id === id);
  }

  /** Mark a snapshot undone (the caller already wrote the previous content back). */
  async markReverted(id: string): Promise<HistoryRecord | undefined> {
    const record = await this.get(id);
    if (!record) return undefined;
    const next: HistoryRecord = { ...record, reverted: true, revertible: false, action: `${record.action} · 已撤销`.slice(0, 200) };
    const file = await this.fileOf(id, record.at);
    if (file) await writeFile(file, JSON.stringify(next, null, 2), { mode: 0o600 });
    return next;
  }

  /** 90-day retention: drop files older than the cutoff. */
  async prune(): Promise<void> {
    const cutoff = this.now().getTime() - HISTORY_RETENTION_DAYS * 86_400_000;
    for (const name of await readdir(this.dir).catch(() => [] as string[])) {
      const at = Number(name.split("-")[0]);
      if (Number.isFinite(at) && at < cutoff) await rm(join(this.dir, name), { force: true });
    }
  }

  private async fileOf(id: string, _at: string): Promise<string | undefined> {
    const names = await readdir(this.dir).catch(() => [] as string[]);
    const match = names.find((n) => n.endsWith(`-${id}.json`));
    return match ? join(this.dir, match) : undefined;
  }

  private async readAll(): Promise<HistoryRecord[]> {
    let names: string[];
    try {
      names = (await readdir(this.dir)).filter((n) => n.endsWith(".json")).sort().reverse();
    } catch {
      return [];
    }
    const cutoff = this.now().getTime() - HISTORY_RETENTION_DAYS * 86_400_000;
    const out: HistoryRecord[] = [];
    for (const name of names.slice(0, HISTORY_MAX_ITEMS)) {
      const at = Number(name.split("-")[0]);
      if (Number.isFinite(at) && at < cutoff) continue;
      try {
        const record = JSON.parse(await readFile(join(this.dir, name), "utf8")) as HistoryRecord;
        if (record && typeof record.id === "string" && typeof record.kind === "string" && typeof record.at === "string") out.push(record);
      } catch {
        /* torn file: skip */
      }
    }
    return out;
  }
}

export const historyDay = (record: HistoryRecord) => dayKey(new Date(record.at));
