/**
 * 外部会话导入 (20261202-buddy C5-10)：风险判定与本地导入历史。
 *
 * 只处理展示与本地记录：真正的扫描/写入仍走宿主的 `data_import_scan` /
 * `data_import_apply`。历史写在 localStorage，最多保留 10 条，只记数量不记正文。
 */

export type ImportFormat = "chatgpt" | "claude" | "workbuddy" | "unknown";

export interface ScannedConversation {
  id: string;
  title: string;
  messageCount: number;
  updatedAt?: string;
}

export interface ImportScan {
  format: ImportFormat;
  conversations: ScannedConversation[];
}

export type ImportRisk = "large" | "conflict" | "unknown";

export const RISK_LABEL: Record<ImportRisk, string> = {
  large: "超大会话",
  conflict: "同名冲突",
  unknown: "格式未知",
};

export const SLACK_MESSAGES = 200;

/** Duplicate titles in one export: importing both would create two files with similar names. */
export function duplicateTitles(conversations: ScannedConversation[]): Set<string> {
  const seen = new Map<string, number>();
  for (const conversation of conversations) {
    const key = conversation.title.trim();
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return new Set([...seen].filter(([, count]) => count > 1).map(([title]) => title));
}

export function conversationRisk(
  conversation: ScannedConversation,
  context: { format: ImportFormat; duplicates: Set<string> },
): ImportRisk[] {
  const risks: ImportRisk[] = [];
  if (conversation.messageCount > SLACK_MESSAGES) risks.push("large");
  if (context.duplicates.has(conversation.title.trim())) risks.push("conflict");
  if (context.format === "unknown") risks.push("unknown");
  return risks;
}

export interface ImportHistoryEntry {
  /** ISO timestamp of the import. */
  at: string;
  format: ImportFormat;
  total: number;
  written: number;
  skipped: number;
  sourceName: string;
}

export const IMPORT_HISTORY_KEY = "openbuddy.importHistory";
export const IMPORT_HISTORY_LIMIT = 10;

export function sourceName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function isEntry(value: unknown): value is ImportHistoryEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<ImportHistoryEntry>;
  return typeof entry.at === "string"
    && typeof entry.format === "string"
    && typeof entry.total === "number"
    && typeof entry.written === "number"
    && typeof entry.skipped === "number"
    && typeof entry.sourceName === "string";
}

export function loadImportHistory(): ImportHistoryEntry[] {
  try {
    const raw = localStorage.getItem(IMPORT_HISTORY_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isEntry).slice(0, IMPORT_HISTORY_LIMIT) : [];
  } catch {
    return [];
  }
}

/** Prepend an import and keep the newest 10; returns the new list. */
export function pushImportHistory(entry: ImportHistoryEntry): ImportHistoryEntry[] {
  const next = [entry, ...loadImportHistory()].slice(0, IMPORT_HISTORY_LIMIT);
  try {
    localStorage.setItem(IMPORT_HISTORY_KEY, JSON.stringify(next));
  } catch {
    /* storage may be unavailable */
  }
  return next;
}

export function clearImportHistory(): void {
  try {
    localStorage.removeItem(IMPORT_HISTORY_KEY);
  } catch {
    /* ignore */
  }
}
