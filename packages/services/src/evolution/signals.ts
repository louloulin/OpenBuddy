import { appendFile, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  EVOLUTION_SIGNAL_KINDS,
  type EvolutionSignal,
  type EvolutionSignalInput,
  type EvolutionSignalKind,
  type EvolutionSignalRefs,
} from "@openbuddy/protocol/evolution";
import { redactText } from "../support/logger.js";

/**
 * 进化信号 (20261130-buddy §6.3 / B3-1)：`<appData>/evolution/signals/YYYY-MM-DD.jsonl`。
 *
 * - 只有主进程写：渲染端经 `evolution_signal_record`，引擎在回合结束时写 `turn` 记录。
 * - 每条只带 id 与计数；唯一的自由文本是踩的备注，脱敏后截断到 500 字。
 * - 反馈到达时若未带 refs，则继承同一 `sessionId + turnId` 的回合记录里的 refs（先查内存，
 *   再查最近 30 天的文件，重启后也能对上）。
 * - 30 天滚动：每天第一次写入时删除更早的文件。
 */
export const SIGNAL_RETENTION_DAYS = 30;
const MAX_TURNS_IN_MEMORY = 500;
const NOTE_MAX = 500;

const pad = (value: number) => String(value).padStart(2, "0");
/** Local calendar day, same convention as the structured logger and the workspace journal. */
export const dayKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

const emptyRefs = (): EvolutionSignalRefs => ({ skills: [], plugins: [], memories: [], lessons: [] });
const ids = (value: unknown, max = 64): string[] =>
  Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === "string" && !!v.trim()).map((v) => v.trim().slice(0, 512)))].slice(0, max) : [];

export function normalizeRefs(refs?: Partial<EvolutionSignalRefs> | null): EvolutionSignalRefs {
  const out = emptyRefs();
  if (!refs) return out;
  out.skills = ids(refs.skills);
  out.plugins = ids(refs.plugins);
  out.memories = ids(refs.memories);
  out.lessons = ids(refs.lessons);
  if (typeof refs.expertId === "string" && refs.expertId.trim()) out.expertId = refs.expertId.trim().slice(0, 256);
  return out;
}

const hasRefs = (refs?: Partial<EvolutionSignalRefs> | null) =>
  !!refs && (["skills", "plugins", "memories", "lessons"] as const).some((k) => Array.isArray(refs[k]) && refs[k]!.length > 0) || !!refs?.expertId;

export class SignalStore {
  readonly dir: string;
  private turns = new Map<string, EvolutionSignalRefs>();
  private queue: Promise<unknown> = Promise.resolve();
  private prunedDay?: string;

  constructor(appDataDir: string, private now: () => Date = () => new Date()) {
    this.dir = join(appDataDir, "evolution", "signals");
  }

  /** Append one signal. Feedback without refs inherits the turn's refs. */
  async record(input: EvolutionSignalInput): Promise<EvolutionSignal> {
    if (!(EVOLUTION_SIGNAL_KINDS as readonly string[]).includes(input.kind)) throw Error(`evolution_invalid_kind: 未知的信号类型 ${String(input.kind)}`);
    if (!input.sessionId?.trim()) throw Error("evolution_invalid_signal: 缺少 sessionId");
    const at = input.ts && !Number.isNaN(Date.parse(input.ts)) ? new Date(input.ts) : this.now();
    const signal: EvolutionSignal = {
      ts: at.toISOString(),
      sessionId: input.sessionId.trim(),
      ...(input.turnId ? { turnId: input.turnId } : {}),
      kind: input.kind,
      ...(input.value !== undefined && input.value !== null ? { value: input.value } : {}),
      refs: normalizeRefs(input.refs),
    };
    const reasons = ids(input.reasons, 8).map((r) => r.slice(0, 80));
    if (reasons.length) signal.reasons = reasons;
    if (typeof input.note === "string" && input.note.trim()) signal.note = redactText(input.note.trim()).slice(0, NOTE_MAX);
    if (input.counts) signal.counts = numbers(input.counts);
    if (input.model) signal.model = input.model.slice(0, 256);
    if (signal.kind === "turn") {
      if (signal.turnId) this.remember(signal.sessionId, signal.turnId, signal.refs);
    } else if (signal.turnId && !hasRefs(input.refs)) {
      const inherited = await this.refsFor(signal.sessionId, signal.turnId);
      if (inherited) signal.refs = inherited;
    }
    await this.append(at, signal);
    return signal;
  }

  /** What the engine noted for one turn (memory first, then the recent files). */
  async refsFor(sessionId: string, turnId: string): Promise<EvolutionSignalRefs | undefined> {
    const cached = this.turns.get(`${sessionId}\n${turnId}`);
    if (cached) return cached;
    const turn = (await this.list({ sessionId, turnId })).filter((s) => s.kind === "turn").pop();
    if (turn) this.remember(sessionId, turnId, turn.refs);
    return turn?.refs;
  }

  /** Signals of the last `days` days (oldest first), optionally for one session / turn. */
  async list(filter: { sessionId?: string; turnId?: string; days?: number } = {}): Promise<EvolutionSignal[]> {
    const days = Math.min(Math.max(filter.days ?? SIGNAL_RETENTION_DAYS, 1), SIGNAL_RETENTION_DAYS);
    const oldest = dayKey(new Date(this.now().getTime() - (days - 1) * 86_400_000));
    let names: string[];
    try {
      names = (await readdir(this.dir)).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n) && n.slice(0, 10) >= oldest).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    await this.queue.catch(() => undefined);
    const out: EvolutionSignal[] = [];
    for (const name of names) {
      let text = "";
      try {
        text = await readFile(join(this.dir, name), "utf8");
      } catch {
        continue;
      }
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          const signal = JSON.parse(line) as EvolutionSignal;
          if (filter.sessionId && signal.sessionId !== filter.sessionId) continue;
          if (filter.turnId && signal.turnId !== filter.turnId) continue;
          out.push(signal);
        } catch {
          /* torn line after a crash: skip */
        }
      }
    }
    return out;
  }

  private remember(sessionId: string, turnId: string, refs: EvolutionSignalRefs) {
    const key = `${sessionId}\n${turnId}`;
    this.turns.delete(key);
    this.turns.set(key, refs);
    while (this.turns.size > MAX_TURNS_IN_MEMORY) this.turns.delete(this.turns.keys().next().value as string);
  }

  /** Appends are serialized so concurrent records never interleave inside a line. */
  private append(at: Date, signal: EvolutionSignal): Promise<void> {
    const run = this.queue.catch(() => undefined).then(async () => {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      await appendFile(join(this.dir, `${dayKey(at)}.jsonl`), `${JSON.stringify(signal)}\n`, { mode: 0o600 });
      await this.prune();
    });
    this.queue = run;
    return run;
  }

  private async prune() {
    const today = dayKey(this.now());
    if (this.prunedDay === today) return;
    this.prunedDay = today;
    const cutoff = dayKey(new Date(this.now().getTime() - SIGNAL_RETENTION_DAYS * 86_400_000));
    for (const name of await readdir(this.dir).catch(() => [] as string[])) {
      if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name) && name.slice(0, 10) < cutoff) await rm(join(this.dir, name), { force: true });
    }
  }
}

function numbers(counts: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(counts).slice(0, 20)) if (typeof value === "number" && Number.isFinite(value)) out[key.slice(0, 40)] = value;
  return out;
}

const stores = new Map<string, SignalStore>();
/** One store per app data directory, shared by the host module and the engine built-in. */
export function signalStore(appDataDir: string): SignalStore {
  let store = stores.get(appDataDir);
  if (!store) stores.set(appDataDir, (store = new SignalStore(appDataDir)));
  return store;
}

export type { EvolutionSignalKind };
