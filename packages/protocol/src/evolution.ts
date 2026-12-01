/**
 * 自我进化 (20261130-buddy §6.3 / §6.4) wire types and payload rules.
 *
 * - 信号：`<appData>/evolution/signals/YYYY-MM-DD.jsonl`，主进程写，30 天滚动。显式信号（赞/踩及原因）
 *   由渲染端经 `evolution_signal_record` 上报；隐式信号只计数，不带正文。
 * - 回合记录（kind `turn`）由引擎在回合结束时写入，带本回合注入/使用的记忆、技能、插件、专家 id；
 *   之后同一回合的反馈会继承这组 refs，评估才能知道"哪条记忆参与了这次好/坏结果"。
 * - 记忆三层：`<appData>/memory/profile.md`（画像）、`<appData>/memory/MEMORY.md`（用户规则）、
 *   `<workspace>/.openbuddy/memory/`（工作区日志 + MEMORY.md）。
 *
 * Pure TS: no node/DOM imports. `commands.ts` spreads `EVOLUTION_COMMANDS`, `validate.ts` calls
 * `evolutionPayload`.
 */

export const EVOLUTION_SIGNAL_KINDS = [
  // 显式
  "feedback", "feedback_clear", "remember_request", "edit_resend", "memory_reverted",
  // 隐式（只计数）
  "turn", "regenerate", "abort", "approval_denied", "tool_failure",
  "artifact_saved", "artifact_exported", "artifact_copied", "followup_clicked",
] as const;
export type EvolutionSignalKind = (typeof EVOLUTION_SIGNAL_KINDS)[number];

/** What took part in a turn: ids only, never contents. */
export interface EvolutionSignalRefs {
  skills: string[];
  plugins: string[];
  /** Memory note ids, `<scope>:<relative path>` (e.g. `global:MEMORY.md`, `workspace:2026-11-30.md`). */
  memories: string[];
  lessons: string[];
  expertId?: string;
}

export interface EvolutionSignal {
  /** ISO time. */
  ts: string;
  sessionId: string;
  /** Renderer turn key (`t<user message timestamp>`); absent for session-level signals. */
  turnId?: string;
  kind: EvolutionSignalKind;
  /** `up` / `down` for feedback; a count or a short enum value otherwise. */
  value?: string | number | boolean;
  /** 👎 reasons (preset labels). */
  reasons?: string[];
  /** Optional free-text note on feedback, redacted and bounded. */
  note?: string;
  /** Implicit counters for the turn (tool calls, failures, duration ms, …). Numbers only. */
  counts?: Record<string, number>;
  refs: EvolutionSignalRefs;
  /** `provider/model`. */
  model?: string;
}

/** `evolution_signal_record` payload (renderer → host). */
export interface EvolutionSignalInput {
  sessionId: string;
  turnId?: string;
  kind: EvolutionSignalKind;
  value?: string | number | boolean;
  reasons?: string[];
  note?: string;
  counts?: Record<string, number>;
  /** Client time of the event (ISO); lets the offline queue keep the original order. */
  ts?: string;
  refs?: Partial<EvolutionSignalRefs>;
  model?: string;
}

/** 画像四段（对标 WorkBuddy 画像结构）。 */
export const PROFILE_SECTIONS = ["工作背景", "偏好与习惯", "当前关注", "近期动态"] as const;
export const PROFILE_MAX_CHARS = 1_500;
export const USER_RULES_MAX_CHARS = 4_000;
export const WORKSPACE_MEMORY_MAX_CHARS = 3_000;

export type ProfileSection = (typeof PROFILE_SECTIONS)[number];

export interface MemoryProfile {
  /** Raw Markdown of `profile.md` ("" when absent). */
  content: string;
  sections: Record<ProfileSection, string>;
  /** Whether the profile is injected into tasks (D-4: on by default). */
  enabled: boolean;
  updatedAt?: string;
}

/** Split `profile.md` into the four sections (`## 工作背景` …); unknown headings are ignored. */
export function parseProfile(content: string): MemoryProfile["sections"] {
  const lines: Partial<Record<ProfileSection, string[]>> = {};
  let current: ProfileSection | undefined;
  for (const raw of content.split(/\r?\n/)) {
    const heading = /^#{1,3}\s+(.+?)\s*$/.exec(raw);
    if (heading) {
      current = PROFILE_SECTIONS.find((name) => heading[1].startsWith(name));
      continue;
    }
    if (current) (lines[current] ??= []).push(raw);
  }
  return Object.fromEntries(PROFILE_SECTIONS.map((name) => [name, (lines[name] ?? []).join("\n").trim()])) as MemoryProfile["sections"];
}

/** Inverse of {@link parseProfile}: rebuild `profile.md` from the four sections, skipping empty ones. */
export function serializeProfile(sections: Partial<Record<ProfileSection, string>>): string {
  const blocks = PROFILE_SECTIONS.flatMap((name) => {
    const body = (sections[name] ?? "").trim();
    return body ? [`## ${name}\n${body}`] : [];
  });
  return blocks.length ? `${blocks.join("\n\n")}\n` : "";
}

/** 进化中心 (B3-5)：候选的三种产物。 */
export const EVOLUTION_CANDIDATE_KINDS = ["memory", "lesson", "skill"] as const;
export type EvolutionCandidateKind = (typeof EVOLUTION_CANDIDATE_KINDS)[number];
export const EVOLUTION_CANDIDATE_STATUSES = ["pending", "accepted", "rejected"] as const;
export type EvolutionCandidateStatus = (typeof EVOLUTION_CANDIDATE_STATUSES)[number];

/** One item of the 待确认 / 经验 / 技能演进 tabs. Ids are opaque; `detail` is bounded preview text. */
export interface EvolutionCandidate {
  id: string;
  kind: EvolutionCandidateKind;
  title: string;
  summary?: string;
  detail?: string;
  /** Human readable provenance, e.g. 「来源会话：s1, s2」. */
  source?: string;
  /** ISO time. */
  createdAt: string;
  status: EvolutionCandidateStatus;
  /** Owning plugin id for `kind: "skill"`. */
  skillId?: string;
  /** `kind: "lesson"` 的适用范围（`global` / `workspace` / `expert:<id>` / `skill:<name>`）；数字助理记忆页据此过滤 (§7.6)。 */
  scope?: string;
}

/** One row of the 日志 tab. */
export type EvolutionHistoryKind = "memory" | "lesson" | "skill" | "profile" | "rule";
export interface EvolutionHistoryItem {
  id: string;
  kind: EvolutionHistoryKind;
  title: string;
  at: string;
  action: string;
  revertible: boolean;
}

export interface EvolutionDistillResult {
  /** Newly queued pending candidates. */
  created: number;
  candidates: EvolutionCandidate[];
}

export const EVOLUTION_COMMANDS = [
  "evolution_signal_record", "evolution_signals_list",
  "memory_profile_get", "memory_profile_save",
  // 进化中心 (B3-4/B3-5/B3-6/B3-7): 候选、采纳/拒绝、历史与撤销、手动蒸馏。
  "evolution_candidates_list", "evolution_candidate_decide",
  "evolution_history_list", "evolution_revert", "evolution_distill_run",
] as const;
export type EvolutionCommand = (typeof EVOLUTION_COMMANDS)[number];
export const isEvolutionCommand = (value: string): value is EvolutionCommand => (EVOLUTION_COMMANDS as readonly string[]).includes(value);

type Payload = Record<string, unknown>;
const fail = (key: string): never => {
  throw new Error(`invalid_payload: ${key}`);
};
const text = (value: unknown, key: string, max: number, optional = false) => {
  if (optional && (value === undefined || value === null)) return;
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) fail(key);
};
const list = (value: unknown, key: string, maxItems: number, maxLen: number) => {
  if (value === undefined || value === null) return;
  if (!Array.isArray(value) || value.length > maxItems) fail(key);
  for (const item of value as unknown[]) text(item, key, maxLen);
};

/** Bounded, id-only payloads; signal contents never carry message text beyond the short feedback note. */
export function evolutionPayload(command: EvolutionCommand, payload: Payload) {
  if (command === "memory_profile_get") return;
  if (command === "memory_profile_save") {
    if (payload.content !== undefined && (typeof payload.content !== "string" || payload.content.length > 20_000)) fail("content");
    if (payload.enabled !== undefined && typeof payload.enabled !== "boolean") fail("enabled");
    return;
  }
  if (command === "evolution_signals_list") {
    text(payload.sessionId, "sessionId", 256, true);
    text(payload.turnId, "turnId", 128, true);
    if (payload.days !== undefined && (typeof payload.days !== "number" || !Number.isInteger(payload.days) || payload.days < 1 || payload.days > 30)) fail("days");
    return;
  }
  if (command === "evolution_candidates_list") {
    if (payload.kind !== undefined && payload.kind !== null && !(EVOLUTION_CANDIDATE_KINDS as readonly string[]).includes(String(payload.kind))) fail("kind");
    if (payload.status !== undefined && payload.status !== null && !(EVOLUTION_CANDIDATE_STATUSES as readonly string[]).includes(String(payload.status))) fail("status");
    return;
  }
  if (command === "evolution_candidate_decide") {
    text(payload.id, "id", 256);
    if (payload.decision !== "accept" && payload.decision !== "reject") fail("decision");
    return;
  }
  if (command === "evolution_history_list") {
    if (payload.limit !== undefined && payload.limit !== null && (typeof payload.limit !== "number" || !Number.isInteger(payload.limit) || payload.limit < 1 || payload.limit > 200)) fail("limit");
    return;
  }
  if (command === "evolution_revert") {
    text(payload.id, "id", 256);
    return;
  }
  if (command === "evolution_distill_run") {
    if (payload.windowDays !== undefined && payload.windowDays !== null && (typeof payload.windowDays !== "number" || !Number.isInteger(payload.windowDays) || payload.windowDays < 1 || payload.windowDays > 30)) fail("windowDays");
    if (payload.force !== undefined && payload.force !== null && typeof payload.force !== "boolean") fail("force");
    return;
  }
  // evolution_signal_record
  text(payload.sessionId, "sessionId", 256);
  text(payload.turnId, "turnId", 128, true);
  if (!(EVOLUTION_SIGNAL_KINDS as readonly string[]).includes(String(payload.kind))) fail("kind");
  const value = payload.value;
  if (value !== undefined && value !== null && !["string", "number", "boolean"].includes(typeof value)) fail("value");
  if (typeof value === "string" && value.length > 64) fail("value");
  if (payload.kind === "feedback" && value !== "up" && value !== "down") fail("value");
  list(payload.reasons, "reasons", 8, 80);
  if (payload.note !== undefined && payload.note !== null && (typeof payload.note !== "string" || payload.note.length > 2000)) fail("note");
  text(payload.ts, "ts", 40, true);
  text(payload.model, "model", 256, true);
  if (payload.counts !== undefined && payload.counts !== null) {
    const counts = payload.counts;
    if (typeof counts !== "object" || Array.isArray(counts)) fail("counts");
    const entries = Object.entries(counts as Payload);
    if (entries.length > 20 || entries.some(([k, v]) => k.length > 40 || typeof v !== "number" || !Number.isFinite(v))) fail("counts");
  }
  if (payload.refs !== undefined && payload.refs !== null) {
    const refs = payload.refs;
    if (typeof refs !== "object" || Array.isArray(refs)) fail("refs");
    const r = refs as Payload;
    for (const key of ["skills", "plugins", "memories", "lessons"]) list(r[key], `refs.${key}`, 64, 512);
    text(r.expertId, "refs.expertId", 256, true);
  }
}
