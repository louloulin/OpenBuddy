import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  PROFILE_SECTIONS,
  type EvolutionCandidate,
  type EvolutionCandidateKind,
  type EvolutionCandidateStatus,
  type EvolutionHistoryItem,
} from "@openbuddy/protocol/evolution";
import { PROFILE_FILE, RULES_FILE, type MemoryService } from "../memory/memory.js";
import type { PluginService } from "../plugins/service.js";
import { promoteSkillVersion } from "../plugins/versions.js";
import { HistoryStore } from "./history.js";
import { deleteLesson, lessonFileOf, readLesson, serializeLesson, writeLesson, writeLessonRaw } from "./lessons.js";
import type { ABResult } from "./skill-ab.js";

/**
 * 进化中心的服务端 (20261130-buddy B3-4 / B3-5 / B3-6 / B3-7)。
 *
 * 候选存放在 `<appData>/evolution/candidates.json`（保留采纳 / 拒绝过的，避免蒸馏重复产出）；
 * 采纳时**立即应用**并写一份历史快照，撤销时按快照逐字节写回：
 * - `lesson` → `<appData>/evolution/lessons/<id>.md`（front matter 与 `parseLesson` 对齐）；
 * - `memory`（profile）→ 合并进画像的某一段；
 * - `memory`（rules）→ 追加一条用户规则；
 * - `skill` → `promoteSkillVersion` 生成插件新版本（用户改过的技能拒绝覆盖）。
 *
 * 公开返回给渲染端的是 `EvolutionCandidate` / `EvolutionHistoryItem`（不含正文与内部数据）。
 */
export type ProfileSection = (typeof PROFILE_SECTIONS)[number];

export type CandidateData =
  | { kind: "lesson"; scope: string; trigger: string; sourceSessions: string[]; body: string }
  | { kind: "memory"; target: "profile"; section: ProfileSection; text: string }
  | { kind: "memory"; target: "rules"; text: string }
  | { kind: "skill"; pluginId: string; skill: string; skillPath: string; newContent: string; diff?: string; eval?: ABResult };

/** A candidate produced by distillation (or a skill A/B run) before it is stored. */
export interface CandidateDraft {
  id: string;
  kind: EvolutionCandidateKind;
  title: string;
  summary?: string;
  detail?: string;
  source?: string;
  sourceSessions: string[];
  data: CandidateData;
}

export interface CandidateRecord extends EvolutionCandidate {
  data: CandidateData;
  sourceSessions: string[];
  decidedAt?: string;
}

interface CandidateFile {
  schemaVersion: 1;
  candidates: CandidateRecord[];
}

const MAX_CANDIDATES = 500;
const candidatesPath = (appData: string) => join(appData, "evolution", "candidates.json");
const oneLine = (text: string, max: number) => text.replace(/\s+/g, " ").trim().slice(0, max);

export interface EvolutionCenterOptions {
  appData: string;
  memory: MemoryService;
  /** Lazy: the plugin service is created on first use by the runtime. */
  plugins?: () => PluginService | undefined;
  now?: () => Date;
}

export class EvolutionCenter {
  private queue: Promise<unknown> = Promise.resolve();
  readonly history: HistoryStore;
  private readonly appData: string;
  private readonly memory: MemoryService;
  private readonly plugins?: () => PluginService | undefined;
  private readonly now: () => Date;

  constructor(options: EvolutionCenterOptions) {
    this.appData = options.appData;
    this.memory = options.memory;
    this.plugins = options.plugins;
    this.now = options.now ?? (() => new Date());
    this.history = new HistoryStore(options.appData, this.now);
  }

  async listCandidates(filter: { kind?: EvolutionCandidateKind; status?: EvolutionCandidateStatus } = {}): Promise<EvolutionCandidate[]> {
    const records = await this.read();
    return records
      .filter((r) => (!filter.kind || r.kind === filter.kind) && (!filter.status || r.status === filter.status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
      .map(project);
  }

  /** Queue new drafts; skips ones equal to an existing candidate (same kind + title + scope/target). */
  async addCandidates(drafts: CandidateDraft[]): Promise<EvolutionCandidate[]> {
    const run = this.queue.catch(() => undefined).then(async () => {
      const records = await this.read();
      const keys = new Set(records.map(dedupeKey));
      const created: CandidateRecord[] = [];
      const at = this.now().toISOString();
      for (const draft of drafts) {
        if (!draft.sourceSessions.length) continue;
        const record: CandidateRecord = {
          id: draft.id,
          kind: draft.kind,
          title: oneLine(draft.title, 120),
          ...(draft.summary ? { summary: oneLine(draft.summary, 200) } : {}),
          ...(draft.detail ? { detail: draft.detail.slice(0, 4_000) } : {}),
          ...(draft.source ? { source: oneLine(draft.source, 400) } : {}),
          createdAt: at,
          status: "pending",
          ...(draft.data.kind === "skill" ? { skillId: draft.data.pluginId } : {}),
          sourceSessions: [...new Set(draft.sourceSessions)].slice(0, 32),
          data: draft.data,
        };
        const key = dedupeKey(record);
        if (keys.has(key)) continue;
        keys.add(key);
        created.push(record);
      }
      if (created.length) {
        const merged = [...records, ...created].slice(-MAX_CANDIDATES);
        await this.write(merged);
      }
      return created.map(project);
    });
    this.queue = run;
    return run;
  }

  async decide(id: string, decision: "accept" | "reject"): Promise<{ ok: boolean }> {
    const run = this.queue.catch(() => undefined).then(async () => {
      const records = await this.read();
      const index = records.findIndex((r) => r.id === id);
      if (index < 0) throw Error("evolution_candidate_not_found: 找不到这条候选");
      const record = records[index];
      if (record.status !== "pending") return { ok: false };
      if (decision === "accept") await this.apply(record);
      const decided: CandidateRecord = { ...record, status: decision === "accept" ? "accepted" : "rejected", decidedAt: this.now().toISOString() };
      records[index] = decided;
      await this.write(records);
      return { ok: true };
    });
    this.queue = run;
    return run;
  }

  async listHistory(limit = 50): Promise<EvolutionHistoryItem[]> {
    const rows = await this.history.list(limit);
    return rows.map((record) => ({
      id: record.id,
      kind: record.kind,
      title: record.title,
      at: record.at,
      action: record.action,
      revertible: record.revertible && !record.reverted,
    }));
  }

  async revert(id: string): Promise<{ ok: boolean }> {
    const record = await this.history.get(id);
    if (!record || record.reverted || !record.revertible) return { ok: false };
    switch (record.kind) {
      case "lesson": {
        const lessonId = typeof record.meta?.lessonId === "string" ? record.meta.lessonId : undefined;
        if (!lessonId) return { ok: false };
        if (record.before === null || record.before === undefined) await deleteLesson(this.appData, lessonId);
        else await writeLessonRaw(this.appData, lessonId, record.before);
        break;
      }
      case "profile":
        await this.memory.saveProfile({ content: record.before ?? "" });
        break;
      case "rule":
        await this.memory.save("global", RULES_FILE, record.before ?? "");
        break;
      case "skill": {
        const service = this.plugins?.();
        const pluginId = typeof record.meta?.pluginId === "string" ? record.meta.pluginId : undefined;
        const fromVersion = typeof record.meta?.fromVersion === "string" ? record.meta.fromVersion : undefined;
        if (!service || !pluginId || !fromVersion) return { ok: false };
        service.rollback(pluginId, fromVersion);
        break;
      }
      default:
        return { ok: false };
    }
    await this.history.markReverted(id);
    return { ok: true };
  }

  // ---------- apply ----------

  private async apply(record: CandidateRecord): Promise<void> {
    const data = record.data;
    if (data.kind === "lesson") await this.applyLesson(record, data);
    else if (data.kind === "memory" && data.target === "profile") await this.applyProfile(record, data.section, data.text);
    else if (data.kind === "memory" && data.target === "rules") await this.applyRule(record, data.text);
    else if (data.kind === "skill") await this.applySkill(record, data);
  }

  private async applyLesson(record: CandidateRecord, data: Extract<CandidateData, { kind: "lesson" }>): Promise<void> {
    const before = (await readLesson(this.appData, record.id)) ?? null;
    const after = serializeLesson({
      id: record.id,
      title: record.title,
      scope: data.scope,
      trigger: data.trigger,
      status: "active",
      sourceSessions: data.sourceSessions.length ? data.sourceSessions : record.sourceSessions,
      body: data.body,
    });
    await writeLesson(this.appData, {
      id: record.id,
      title: record.title,
      scope: data.scope,
      trigger: data.trigger,
      status: "active",
      sourceSessions: data.sourceSessions.length ? data.sourceSessions : record.sourceSessions,
      body: data.body,
    });
    await this.history.append({
      kind: "lesson",
      title: record.title,
      action: before ? "更新经验" : "新增经验",
      revertible: true,
      before,
      after,
      meta: { lessonId: record.id, file: lessonFileOf(this.appData, record.id) },
    });
  }

  private async applyProfile(record: CandidateRecord, section: ProfileSection, text: string): Promise<void> {
    const before = (await this.memory.profile()).content;
    const after = mergeProfileSection(before, section, text);
    if (after === before) return;
    await this.memory.saveProfile({ content: after });
    await this.history.append({
      kind: "profile",
      title: record.title,
      action: `更新画像 · ${section}`,
      revertible: true,
      before,
      after,
      meta: { file: PROFILE_FILE, section },
    });
  }

  private async applyRule(record: CandidateRecord, text: string): Promise<void> {
    let before = "";
    try {
      before = await this.memory.get("global", RULES_FILE);
    } catch {
      before = "";
    }
    const bullet = `- ${oneLine(text, 400)}`;
    const after = `${before.trimEnd()}${before.trim() ? "\n" : ""}${bullet}\n`;
    if (after === before) return;
    await this.memory.save("global", RULES_FILE, after);
    await this.history.append({ kind: "rule", title: record.title, action: "追加用户规则", revertible: true, before, after, meta: { file: RULES_FILE } });
  }

  private async applySkill(record: CandidateRecord, data: Extract<CandidateData, { kind: "skill" }>): Promise<void> {
    const service = this.plugins?.();
    if (!service) throw Error("evolution_plugins_unavailable: 插件服务尚未就绪，稍后再试");
    if (!data.eval?.promote) throw Error(`evolution_skill_not_promoted: ${data.eval?.reason ?? "未达到晋升门槛"}`);
    const result = promoteSkillVersion(service, { pluginId: data.pluginId, skillPath: data.skillPath, content: data.newContent, reason: record.title });
    await this.history.append({
      kind: "skill",
      title: record.title,
      action: `晋升技能 ${result.fromVersion} → ${result.toVersion}`,
      revertible: true,
      before: null,
      after: null,
      meta: { pluginId: result.pluginId, fromVersion: result.fromVersion, toVersion: result.toVersion, skillPath: result.skillPath },
    });
  }

  // ---------- storage ----------

  private async read(): Promise<CandidateRecord[]> {
    try {
      const value = JSON.parse(await readFile(candidatesPath(this.appData), "utf8")) as Partial<CandidateFile>;
      if (value?.schemaVersion === 1 && Array.isArray(value.candidates)) return value.candidates.filter(isRecord);
    } catch {
      /* first run / corrupt */
    }
    return [];
  }

  private async write(records: CandidateRecord[]): Promise<void> {
    const file = candidatesPath(this.appData);
    await mkdir(join(this.appData, "evolution"), { recursive: true, mode: 0o700 });
    await writeFile(file, JSON.stringify({ schemaVersion: 1, candidates: records } satisfies CandidateFile, null, 2), { mode: 0o600 });
  }
}

function isRecord(value: unknown): value is CandidateRecord {
  const r = value as Partial<CandidateRecord>;
  return !!r && typeof r.id === "string" && typeof r.kind === "string" && typeof r.status === "string" && !!r.data;
}

function project(record: CandidateRecord): EvolutionCandidate {
  return {
    id: record.id,
    kind: record.kind,
    title: record.title,
    ...(record.summary ? { summary: record.summary } : {}),
    ...(record.detail ? { detail: record.detail } : {}),
    ...(record.source ? { source: record.source } : {}),
    createdAt: record.createdAt,
    status: record.status,
    ...(record.skillId ? { skillId: record.skillId } : {}),
    ...(record.data.kind === "lesson" ? { scope: record.data.scope } : {}),
  };
}

function dedupeKey(record: CandidateRecord): string {
  const data = record.data;
  const scope = data.kind === "lesson" ? data.scope : data.kind === "memory" ? data.target : data.pluginId;
  return `${record.kind}|${scope}|${record.title}`;
}

/** Append `text` as a bullet under `## <section>`, creating the heading when needed. */
export function mergeProfileSection(content: string, section: ProfileSection, text: string): string {
  const bullet = `- ${oneLine(text, 400)}`;
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean && content.includes(clean)) return content;
  const lines = content.split(/\r?\n/);
  const head = lines.findIndex((line) => {
    const m = /^#{1,3}\s+(.+?)\s*$/.exec(line);
    return !!m && m[1].startsWith(section);
  });
  if (head < 0) {
    const base = content.trimEnd();
    return `${base ? `${base}\n\n` : ""}## ${section}\n${bullet}\n`;
  }
  let end = lines.length;
  for (let i = head + 1; i < lines.length; i++) {
    if (/^#{1,3}\s+/.test(lines[i])) {
      end = i;
      break;
    }
  }
  const sectionLines = lines.slice(head + 1, end);
  while (sectionLines.length && !sectionLines[sectionLines.length - 1].trim()) sectionLines.pop();
  sectionLines.push(bullet);
  const out = [...lines.slice(0, head + 1), ...sectionLines, "", ...lines.slice(end)];
  return `${out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}
