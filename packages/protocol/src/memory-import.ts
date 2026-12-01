/**
 * 记忆导入与撤销 (20261130-buddy B3-8 / B3-9) wire types and payload rules.
 *
 * - `memory_import_prompt`：给出一段让用户在 ChatGPT / Claude / WorkBuddy 里执行的提示词，
 *   对方会按画像四段输出它对用户的了解。
 * - `memory_import_apply`：用户把对方的输出粘贴回来，解析后并入 `<appData>/memory/profile.md`。
 * - `memory_remember_undo`：撤销一次模型记下的用户规则（按写入的那一行精确删除）。
 *
 * Pure TS: no node/DOM imports. `commands.ts` spreads `MEMORY_IMPORT_COMMANDS`, `validate.ts`
 * calls `memoryImportPayload`.
 */
import { PROFILE_SECTIONS, type MemoryProfile } from "./evolution.js";

export const MEMORY_IMPORT_SOURCES = ["chatgpt", "claude", "workbuddy"] as const;
export type MemoryImportSource = (typeof MEMORY_IMPORT_SOURCES)[number];
export type ProfileSection = (typeof PROFILE_SECTIONS)[number];

export const MEMORY_IMPORT_MAX_CHARS = 50_000;

export interface MemoryImportPromptResult {
  source: MemoryImportSource;
  prompt: string;
}

export interface MemoryImportApplyInput {
  source: MemoryImportSource;
  text: string;
  /** `merge`（默认）逐段追加去重；`replace` 只替换导出里出现的段落。 */
  mode?: "merge" | "replace";
}

export interface MemoryImportResult {
  source: MemoryImportSource;
  profile: MemoryProfile;
  /** Sections that changed. Empty when nothing usable was found. */
  updated: ProfileSection[];
  /** Lines dropped by the save gates (secrets, e-mails, local paths, duplicates, over budget). */
  skipped: number;
}

export interface MemoryRememberUndoInput {
  /** The exact line `ob_remember` wrote (its tool result `details.line`). */
  line: string;
}

export const MEMORY_IMPORT_COMMANDS = ["memory_import_prompt", "memory_import_apply", "memory_remember_undo"] as const;
export type MemoryImportCommand = (typeof MEMORY_IMPORT_COMMANDS)[number];
export const isMemoryImportCommand = (value: string): value is MemoryImportCommand =>
  (MEMORY_IMPORT_COMMANDS as readonly string[]).includes(value);

const fail = (key: string): never => {
  throw new Error(`invalid_payload: ${key}`);
};

export function memoryImportPayload(command: MemoryImportCommand, payload: Record<string, unknown>) {
  if (command === "memory_remember_undo") {
    const line = payload.line;
    if (typeof line !== "string" || !line.trim() || line.length > 4_000 || line.includes("\0")) fail("line");
    return;
  }
  if (!(MEMORY_IMPORT_SOURCES as readonly string[]).includes(String(payload.source))) fail("source");
  if (command === "memory_import_prompt") return;
  const text = payload.text;
  if (typeof text !== "string" || !text.trim() || text.length > MEMORY_IMPORT_MAX_CHARS || text.includes("\0")) fail("text");
  if (payload.mode !== undefined && payload.mode !== null && payload.mode !== "merge" && payload.mode !== "replace") fail("mode");
}
