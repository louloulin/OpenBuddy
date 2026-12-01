import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EvolutionSignal } from "@openbuddy/protocol/evolution";
import type { CandidateDraft } from "./candidates.js";
import { dayKey, signalStore } from "./signals.js";

/**
 * 夜间蒸馏 (20261130-buddy §6.4 / B3-4)：从信号里提取「经验」与「画像」候选。
 *
 * 输入只有信号（id 与计数，最多带一段脱敏后的踩备注），所以这里是确定性的启发式提取，
 * 不调用模型、不读对话正文：
 * - **踩 + 原因**：按原因分组，得到「避免：<原因>」经验，合并同组来源会话；
 * - **失败→纠正**：某会话连续工具失败后又有成功的回合，得到一条「先核对再重试」经验；
 * - **画像**：踩 ≥ 2 条时，把高频原因汇成「当前关注」的一条候选。
 *
 * 每条候选都必须带至少一个来源会话（§6 的硬性要求），否则丢弃。真正的措辞润色留给未来接入
 * 辅助模型；结构（scope / trigger / source_sessions / status）在这里就固定好，写盘时再按
 * `parseLesson` 能读的格式序列化。
 */
export interface DistillOptions {
  now: Date;
  max?: number;
}

const MAX_DRAFTS = 20;
const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const compactDay = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
/** ASCII-only slug for lesson ids (the reader requires a safe filename). */
const slug = (text: string, max = 32) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max);

const lessonId = (day: string, seq: number, suffix?: string) =>
  [`lsn`, day, String(seq).padStart(2, "0"), suffix].filter(Boolean).join("-");

interface DownFeedback {
  sessionId: string;
  turnId?: string;
  reason: string;
  note?: string;
  ts: string;
}

/** Latest feedback per turn (later 👍/👎/clear wins), keeping only 👎. */
function downFeedback(signals: EvolutionSignal[]): DownFeedback[] {
  const latest = new Map<string, EvolutionSignal | null>();
  for (const signal of signals) {
    if (signal.kind === "feedback" && (signal.value === "up" || signal.value === "down")) latest.set(`${signal.sessionId}\n${signal.turnId ?? signal.ts}`, signal);
    else if (signal.kind === "feedback_clear") latest.set(`${signal.sessionId}\n${signal.turnId ?? ""}`, null);
  }
  const out: DownFeedback[] = [];
  for (const signal of latest.values()) {
    if (!signal || signal.value !== "down") continue;
    const reason = (signal.reasons?.find((r) => r.trim()) ?? signal.note ?? "").trim();
    out.push({
      sessionId: signal.sessionId,
      ...(signal.turnId ? { turnId: signal.turnId } : {}),
      reason: truncate(reason || "未说明原因", 80),
      ...(signal.note ? { note: truncate(signal.note, 200) } : {}),
      ts: signal.ts,
    });
  }
  return out;
}

/** Sessions where a run of tool failures was followed by a later successful turn (失败→纠正→成功). */
function failureThenSuccess(signals: EvolutionSignal[]): string[] {
  const bySession = new Map<string, EvolutionSignal[]>();
  for (const signal of signals) {
    if (signal.kind !== "turn" && signal.kind !== "tool_failure") continue;
    const list = bySession.get(signal.sessionId);
    if (list) list.push(signal);
    else bySession.set(signal.sessionId, [signal]);
  }
  const out: string[] = [];
  for (const [sessionId, list] of bySession) {
    list.sort((a, b) => a.ts.localeCompare(b.ts));
    let sawFailure = false;
    for (const signal of list) {
      if (signal.kind === "tool_failure") sawFailure = true;
      else if (sawFailure && (signal.counts?.toolFailures ?? 0) === 0 && (signal.counts?.toolCalls ?? 0) > 0) {
        out.push(sessionId);
        break;
      }
    }
  }
  return [...new Set(out)];
}

export function distillDrafts(signals: EvolutionSignal[], { now, max = MAX_DRAFTS }: DistillOptions): CandidateDraft[] {
  const day = compactDay(now);
  const drafts: CandidateDraft[] = [];
  const down = downFeedback(signals);

  // Group 👎 by reason; merge the source sessions.
  const groups = new Map<string, { reason: string; notes: string[]; sessions: Set<string> }>();
  for (const item of down) {
    const key = item.reason.toLowerCase();
    const group = groups.get(key) ?? { reason: item.reason, notes: [], sessions: new Set<string>() };
    group.sessions.add(item.sessionId);
    if (item.note) group.notes.push(item.note);
    groups.set(key, group);
  }
  let seq = 0;
  const ordered = [...groups.values()].sort((a, b) => b.sessions.size - a.sessions.size || a.reason.localeCompare(b.reason));
  for (const group of ordered) {
    const sessions = [...group.sessions].slice(0, 32);
    if (!sessions.length) continue;
    const note = group.notes[0];
    const id = lessonId(day, ++seq, slug(group.reason, 24));
    const body = [
      `用户对「${group.reason}」给过 ${sessions.length} 次负面反馈。`,
      note ? `备注：${note}` : "",
      "处理这类请求时，先澄清需求和边界，给出结论再展开；不确定的点先确认，不要直接假定。",
    ]
      .filter(Boolean)
      .join(" ");
    drafts.push({
      id,
      kind: "lesson",
      title: `避免：${group.reason}`,
      summary: group.reason,
      detail: body,
      source: `来源会话：${sessions.join(", ")}`,
      sourceSessions: sessions,
      data: { kind: "lesson", scope: "global", trigger: group.reason, sourceSessions: sessions, body },
    });
  }

  // 失败→纠正→成功：一条通用经验，来源是出现过「连续失败后成功」的会话。
  const recovered = failureThenSuccess(signals);
  if (recovered.length) {
    const sessions = recovered.slice(0, 32);
    const body = "工具连续失败后，先核对路径、参数与权限，再换一种做法重试，而不是重复同一次调用。";
    drafts.push({
      id: lessonId(day, ++seq, "retry-after-failure"),
      kind: "lesson",
      title: "工具连续失败后的处理",
      summary: "先核对再重试，不要重复同一次调用",
      detail: body,
      source: `来源会话：${sessions.join(", ")}`,
      sourceSessions: sessions,
      data: { kind: "lesson", scope: "global", trigger: "工具连续失败", sourceSessions: sessions, body },
    });
  }

  // 画像候选：踩 ≥ 2 条时把高频原因汇进「当前关注」。
  if (down.length >= 2) {
    const top = ordered.slice(0, 3).map((g) => g.reason);
    const sessions = [...new Set(down.map((d) => d.sessionId))].slice(0, 32);
    const text = `用户近期在以下方面给过负面反馈：${top.join("、")}。回复相关请求时先澄清需求、先给结论。`;
    drafts.push({
      id: `mem-${day}-01`,
      kind: "memory",
      title: `近期关注：${top[0]}`,
      summary: `根据 ${down.length} 条负面反馈更新画像「当前关注」`,
      detail: text,
      source: `来源：${sessions.length} 个会话的 ${down.length} 条反馈`,
      sourceSessions: sessions,
      data: { kind: "memory", target: "profile", section: "当前关注", text },
    });
  }

  return drafts.filter((d) => d.sourceSessions.length > 0).slice(0, Math.max(1, max));
}

export interface DistillRunOptions extends DistillOptions {
  appData: string;
  windowDays?: number;
}

/** Gather the window's signals and turn them into candidate drafts (no persistence here). */
export async function collectDistillDrafts({ appData, now, windowDays = 2, max }: DistillRunOptions): Promise<CandidateDraft[]> {
  const store = signalStore(appData);
  const signals = await store.list({ days: Math.min(Math.max(windowDays, 1), 30) });
  return distillDrafts(signals, { now, ...(max ? { max } : {}) });
}

// ---------- 夜间调度状态（错过补跑） ----------

/** 夜间蒸馏的钟点（本地时间）。 */
export const DISTILL_HOUR = 3;

interface EvolutionSettingsFile {
  [key: string]: unknown;
  distillLastDay?: string;
}

const settingsFile = (appData: string) => join(appData, "evolution", "settings.json");

function readSettings(appData: string): EvolutionSettingsFile {
  try {
    const value = JSON.parse(readFileSync(settingsFile(appData), "utf8")) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as EvolutionSettingsFile) : {};
  } catch {
    return {};
  }
}

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/**
 * 今晚是否该蒸馏：过了 03:00 且今天还没跑过。`catchUpDays` 是距离上次运行的天数（至少 2、至多 30），
 * 用来在错过多晚后一次补齐——调度器把窗口传给 `evolution_distill_run` 即可。
 */
export function distillState(appData: string, now: Date): { due: boolean; lastDay?: string; catchUpDays: number } {
  const lastDay = typeof readSettings(appData).distillLastDay === "string" ? (readSettings(appData).distillLastDay as string) : undefined;
  const today = dayKey(now);
  const due = now.getHours() >= DISTILL_HOUR && lastDay !== today;
  if (!lastDay) return { due, catchUpDays: 2 };
  const parsed = new Date(`${lastDay}T00:00:00`);
  const span = Number.isFinite(parsed.getTime()) ? Math.round((dayStart(now) - dayStart(parsed)) / 86_400_000) : 2;
  return { due, lastDay, catchUpDays: Math.min(30, Math.max(2, span)) };
}

/** Record that distillation ran today; keeps other settings keys (e.g. `profileEnabled`). */
export function markDistillRun(appData: string, now: Date): void {
  const settings = { ...readSettings(appData), distillLastDay: dayKey(now) };
  mkdirSync(join(appData, "evolution"), { recursive: true, mode: 0o700 });
  writeFileSync(settingsFile(appData), JSON.stringify(settings, null, 2), { mode: 0o600 });
}
