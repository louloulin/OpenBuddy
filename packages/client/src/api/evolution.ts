// `evolution` module (20261130-buddy B3-1 / B3-2): signals and the user profile.
import type { EvolutionSignal, EvolutionSignalInput, MemoryProfile } from "@openbuddy/protocol/evolution";
import type { MemoryImportApplyInput, MemoryImportPromptResult, MemoryImportResult, MemoryImportSource } from "@openbuddy/protocol/memory-import";
import { invoke } from "../ipc";

export type { EvolutionSignal, EvolutionSignalInput, MemoryProfile };

/** Record one evolution signal (👍/👎 with reasons, implicit counters). Refs default to the turn's. */
export async function evolutionSignalRecord(signal: EvolutionSignalInput): Promise<EvolutionSignal> {
  return invoke<EvolutionSignal>("evolution_signal_record", signal as unknown as Record<string, unknown>);
}

/** Recent signals (≤ 30 days), optionally for one session / turn. */
export async function evolutionSignalsList(filter: { sessionId?: string; turnId?: string; days?: number } = {}): Promise<EvolutionSignal[]> {
  return invoke<EvolutionSignal[]>("evolution_signals_list", filter);
}

/** `<appData>/memory/profile.md` with its four sections and the auto-apply switch. */
export async function memoryProfileGet(): Promise<MemoryProfile> {
  return invoke<MemoryProfile>("memory_profile_get");
}

/** Edit the profile and/or turn its injection on or off. */
export async function memoryProfileSave(input: { content?: string; enabled?: boolean }): Promise<MemoryProfile> {
  return invoke<MemoryProfile>("memory_profile_save", input);
}

// 记忆导入与撤销 (B3-8 / B3-9).
export type { MemoryImportSource, MemoryImportApplyInput, MemoryImportResult, MemoryImportPromptResult } from "@openbuddy/protocol/memory-import";

/** The prompt the user runs in ChatGPT / Claude / WorkBuddy to export what it knows about them. */
export async function memoryImportPrompt(source: MemoryImportSource): Promise<MemoryImportPromptResult> {
  return invoke<MemoryImportPromptResult>("memory_import_prompt", { source });
}

/** Parse the pasted export and merge it into the profile's four sections. */
export async function memoryImportApply(input: MemoryImportApplyInput): Promise<MemoryImportResult> {
  return invoke<MemoryImportResult>("memory_import_apply", input as unknown as Record<string, unknown>);
}

/** Undo one 「已记住」: remove the exact line `ob_remember` wrote (tool result `details.line`). */
export async function memoryRememberUndo(line: string): Promise<{ removed: boolean }> {
  return invoke<{ removed: boolean }>("memory_remember_undo", { line });
}

// 进化中心 (B3-5)：候选（待确认 / 经验 / 技能演进）与进化日志；类型与宿主共用 protocol。
// 旧版本宿主 / 浏览器预览没有这些命令时，列表包装返回空数组，界面显示空状态而不是报错。
import type {
  EvolutionCandidate,
  EvolutionCandidateKind,
  EvolutionCandidateStatus,
  EvolutionDistillResult,
  EvolutionHistoryItem,
} from "@openbuddy/protocol/evolution";

export type {
  EvolutionCandidate,
  EvolutionCandidateKind,
  EvolutionCandidateStatus,
  EvolutionDistillResult,
  EvolutionHistoryItem,
  EvolutionHistoryKind,
} from "@openbuddy/protocol/evolution";

const itemsOf = <T>(value: unknown): T[] => {
  if (Array.isArray(value)) return value as T[];
  if (value && typeof value === "object" && Array.isArray((value as { items?: unknown }).items)) return (value as { items: T[] }).items;
  return [];
};

/** Candidates from the evolution pipeline; [] when the host does not provide the command yet. */
export async function evolutionCandidatesList(filter: { kind?: EvolutionCandidateKind; status?: EvolutionCandidateStatus } = {}): Promise<EvolutionCandidate[]> {
  try {
    return itemsOf<EvolutionCandidate>(await invoke("evolution_candidates_list", filter));
  } catch {
    return [];
  }
}

/** Accept or reject one candidate (accept applies it immediately and writes a history snapshot). */
export async function evolutionCandidateDecide(id: string, decision: "accept" | "reject"): Promise<{ ok: boolean }> {
  return invoke<{ ok: boolean }>("evolution_candidate_decide", { id, decision });
}

/** Applied evolution changes, newest first; [] when unavailable. */
export async function evolutionHistoryList(limit = 50): Promise<EvolutionHistoryItem[]> {
  try {
    return itemsOf<EvolutionHistoryItem>(await invoke("evolution_history_list", { limit }));
  } catch {
    return [];
  }
}

/** Undo one applied change (restores the byte-exact snapshot). */
export async function evolutionRevert(id: string): Promise<{ ok: boolean }> {
  return invoke<{ ok: boolean }>("evolution_revert", { id });
}

/** 立即整理：手动触发一次夜间蒸馏，把新候选放进「待确认」。 */
export async function evolutionDistillRun(input: { windowDays?: number; force?: boolean } = {}): Promise<EvolutionDistillResult> {
  return invoke<EvolutionDistillResult>("evolution_distill_run", input);
}
