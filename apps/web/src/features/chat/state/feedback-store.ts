/**
 * 消息反馈 store —— 对齐 WorkBuddy `cb-chat-ui/message-feedback`。
 *
 * 按 `sessionId:messageId` 存反馈:thumbs up/down + 可选 1–5 星评分 + 文字备注,
 * 持久化到 localStorage(`openbuddy.feedback`)作界面缓存;每次变更同时作为进化信号交给
 * 本机主进程(`evolution_signal_record`,不发往任何远端),失败时进 outbox 下次补发。
 *
 * WorkBuddy 的 thumbs up/down 会弹出评分条 + 反馈弹窗(rating bar + 反馈文本);
 * 这里用 `stars`(1–5) + `note` 复刻该完整评分能力。
 */
import { create } from "zustand";
import { evolutionSignalRecord, type EvolutionSignalInput } from "@openbuddy/client/api/evolution";

export type FeedbackRating = "up" | "down";

export interface FeedbackEntry {
  rating: FeedbackRating;
  /** 1–5 星评分(可选;仅在用户展开评分条时填写)。 */
  stars?: number;
  /** 可选文字备注。 */
  note?: string;
  /** 👎 的原因(至少一个,20261115-ui U3.7)。 */
  reasons?: string[];
  ts: number;
}

/** 复合 key:`sessionId:messageId`。 */
export type FeedbackMap = Record<string, FeedbackEntry>;

const STORAGE_KEY = "openbuddy.feedback";
/** 上报失败（桥未就绪、主进程忙）的信号，下次上报时补发（20261130-buddy B3-1）。 */
const OUTBOX_KEY = "openbuddy.feedback.outbox";
const OUTBOX_MAX = 100;

function readOutbox(): EvolutionSignalInput[] {
  if (typeof window === "undefined") return [];
  try {
    const list = JSON.parse(window.localStorage.getItem(OUTBOX_KEY) ?? "[]");
    return Array.isArray(list) ? (list as EvolutionSignalInput[]) : [];
  } catch {
    return [];
  }
}

function writeOutbox(list: EvolutionSignalInput[]) {
  if (typeof window === "undefined") return;
  try {
    if (list.length) window.localStorage.setItem(OUTBOX_KEY, JSON.stringify(list.slice(-OUTBOX_MAX)));
    else window.localStorage.removeItem(OUTBOX_KEY);
  } catch {
    /* 静默降级 */
  }
}

let flushing: Promise<void> | null = null;

/** 把待发信号依次交给主进程；失败的留在队列里（按原顺序）。 */
export function flushFeedbackOutbox(): Promise<void> {
  if (flushing) return flushing;
  flushing = (async () => {
    const pending = readOutbox();
    const left: EvolutionSignalInput[] = [];
    for (const signal of pending) {
      if (left.length) {
        left.push(signal);
        continue;
      }
      try {
        await evolutionSignalRecord(signal);
      } catch {
        left.push(signal);
      }
    }
    // 发送期间新入队的信号保留在尾部。
    const added = readOutbox().slice(pending.length);
    writeOutbox([...left, ...added]);
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

/** 反馈落到本机主进程的信号库（`<appData>/evolution/signals/*.jsonl`）；localStorage 只作界面缓存。 */
function report(signal: EvolutionSignalInput) {
  writeOutbox([...readOutbox(), signal]);
  void flushFeedbackOutbox().catch(() => undefined);
}

/**
 * 隐式信号（20261130-buddy B3-1）：重新生成、编辑重发、复制、中止、点追问等。只带计数，不带正文；
 * 与赞/踩共用 outbox，桥未就绪时下次补发。
 */
export function reportImplicitSignal(
  kind: EvolutionSignalInput["kind"],
  sessionId: string | null | undefined,
  turnId?: string,
  extra: Pick<EvolutionSignalInput, "value" | "counts"> = {},
) {
  if (!sessionId) return;
  report({ kind, sessionId, ...(turnId ? { turnId } : {}), ...extra, ts: new Date().toISOString() });
}

function feedbackSignal(sessionId: string, messageId: string, entry: FeedbackEntry | null): EvolutionSignalInput {
  if (!entry) return { kind: "feedback_clear", sessionId, turnId: messageId, ts: new Date().toISOString() };
  return {
    kind: "feedback",
    sessionId,
    turnId: messageId,
    value: entry.rating,
    ...(entry.reasons?.length ? { reasons: entry.reasons } : {}),
    ...(entry.note ? { note: entry.note } : {}),
    ...(entry.stars ? { counts: { stars: entry.stars } } : {}),
    ts: new Date(entry.ts).toISOString(),
  };
}

function keyOf(sessionId: string, messageId: string): string {
  return `${sessionId}:${messageId}`;
}

/** 校验 stars 落在 1–5。 */
function clampStars(stars: number | undefined): number | undefined {
  if (stars == null) return undefined;
  if (!Number.isFinite(stars)) return undefined;
  return Math.max(1, Math.min(5, Math.round(stars)));
}

function load(): FeedbackMap {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? (obj as FeedbackMap) : {};
  } catch {
    return {};
  }
}

function save(map: FeedbackMap) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* quota / 隐私模式 — 静默降级为仅内存 */
  }
}

interface FeedbackState {
  /** 复合 key → 反馈条目。 */
  entries: FeedbackMap;
  /** 设置反馈(toggle:再点同向 rating 会取消)。 */
  setRating: (sessionId: string, messageId: string, rating: FeedbackRating) => void;
  /** 设置完整评分(rating + stars + note)。 */
  setDetailed: (
    sessionId: string,
    messageId: string,
    data: { rating: FeedbackRating; stars?: number; note?: string; reasons?: string[] },
  ) => void;
  /** 显式清除一条反馈。 */
  clearRating: (sessionId: string, messageId: string) => void;
  /** 读取一条反馈(无则 null)。 */
  getRating: (sessionId: string, messageId: string) => FeedbackEntry | null;
  /** 测试/重置用:直接替换整个 map。 */
  __replace: (map: FeedbackMap) => void;
}

export const useFeedbackStore = create<FeedbackState>((set, get) => ({
  entries: load(),
  setRating: (sessionId, messageId, rating) =>
    set((s) => {
      const k = keyOf(sessionId, messageId);
      const prev = s.entries[k];
      // toggle:再点同向 → 取消。
      if (prev && prev.rating === rating) {
        const next = { ...s.entries };
        delete next[k];
        save(next);
        report(feedbackSignal(sessionId, messageId, null));
        return { entries: next };
      }
      const entry: FeedbackEntry = { rating, ts: Date.now() };
      const next: FeedbackMap = { ...s.entries, [k]: entry };
      save(next);
      report(feedbackSignal(sessionId, messageId, entry));
      return { entries: next };
    }),
  setDetailed: (sessionId, messageId, data) =>
    set((s) => {
      const k = keyOf(sessionId, messageId);
      const entry: FeedbackEntry = {
        rating: data.rating,
        stars: clampStars(data.stars),
        note: data.note?.trim() || undefined,
        reasons: data.reasons?.length ? [...data.reasons] : undefined,
        ts: Date.now(),
      };
      const next: FeedbackMap = { ...s.entries, [k]: entry };
      save(next);
      report(feedbackSignal(sessionId, messageId, entry));
      return { entries: next };
    }),
  clearRating: (sessionId, messageId) =>
    set((s) => {
      const k = keyOf(sessionId, messageId);
      if (!(k in s.entries)) return s;
      const next = { ...s.entries };
      delete next[k];
      save(next);
      report(feedbackSignal(sessionId, messageId, null));
      return { entries: next };
    }),
  getRating: (sessionId, messageId) => {
    return get().entries[keyOf(sessionId, messageId)] ?? null;
  },
  __replace: (map) => {
    save(map);
    set({ entries: map });
  },
}));

/** stars 校验纯函数(供 UI 与测试共用)。 */
export function normalizeStars(stars: number | undefined): number | undefined {
  return clampStars(stars);
}
