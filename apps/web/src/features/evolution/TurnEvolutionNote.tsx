import { useEffect, useMemo, useState } from "react";
import { evolutionSignalsList, memoryRememberUndo } from "@openbuddy/client/agent-client";
import type { ChatMessage } from "@openbuddy/chat-core/transcript";
import { useLocale } from "@/shared/i18n";
import "./evolution.css";

/** 写入记忆的工具名（宿主内置，只在这里识别，不出现在界面文案里）。 */
const REMEMBER_TOOL = "ob_remember";
const MAX_LISTED = 3;

/** 本回合成功写入的记忆行（details.line），用于「已记住 N 条 · 撤销」。 */
export function rememberedLines(messages: ChatMessage[]): string[] {
  const lines: string[] = [];
  for (const m of messages) {
    for (const part of m.parts ?? []) {
      if (part.kind !== "tool_call") continue;
      const tc = part.toolCall;
      if (tc.kind !== REMEMBER_TOOL || tc.status !== "completed") continue;
      const line = (tc.details as { line?: unknown } | undefined)?.line;
      if (typeof line === "string" && line.trim()) lines.push(line);
    }
  }
  return lines;
}

const listText = (items: string[]) =>
  items.slice(0, MAX_LISTED).join(" / ") + (items.length > MAX_LISTED ? ` +${items.length - MAX_LISTED}` : "");

/**
 * 对话内呈现 (20261130-buddy B3-9)：回合结束后显示「已记住 N 条 · 撤销」和「用到经验 / 记忆：…」。
 * 用到的经验来自该回合 kind=turn 信号的 refs（turnId 与 TurnView 的 turnKey 一致）。
 */
export function TurnEvolutionNote({
  messages,
  sessionId,
  turnKey,
  running,
  onToast,
}: {
  messages: ChatMessage[];
  sessionId: string;
  turnKey: string;
  running?: boolean;
  onToast?: (message: string) => void;
}) {
  const { t } = useLocale();
  const lines = useMemo(() => rememberedLines(messages), [messages]);
  const [undone, setUndone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [used, setUsed] = useState<{ lessons: string[]; memories: string[] }>({ lessons: [], memories: [] });

  useEffect(() => {
    if (running) return;
    let alive = true;
    void evolutionSignalsList({ sessionId, turnId: turnKey })
      .then((list) => {
        if (!alive || !Array.isArray(list)) return;
        const lessons = new Set<string>();
        const memories = new Set<string>();
        for (const s of list) {
          if (s.kind !== "turn") continue;
          s.refs?.lessons?.forEach((x) => lessons.add(x));
          s.refs?.memories?.forEach((x) => memories.add(x));
        }
        setUsed({ lessons: [...lessons], memories: [...memories] });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [running, sessionId, turnKey]);

  const undo = async () => {
    setBusy(true);
    try {
      const results = await Promise.all(lines.map((line) => memoryRememberUndo(line)));
      if (results.some((r) => r.removed)) setUndone(true);
      else onToast?.(t("evoTurn.undoFailed"));
    } catch {
      onToast?.(t("evoTurn.undoFailed"));
    } finally {
      setBusy(false);
    }
  };

  if (running) return null;
  if (!lines.length && !used.lessons.length && !used.memories.length) return null;
  return (
    <div className="evo-turn" data-testid="turn-evolution-note">
      {lines.length > 0 && (
        <span className="evo-turn-note" data-testid="turn-remembered">
          {t("evoTurn.remembered", { n: lines.length })}
          <span aria-hidden="true">·</span>
          <button type="button" className="evo-turn-note__undo" disabled={busy || undone} onClick={() => void undo()} data-testid="turn-remembered-undo">
            {undone ? t("evoTurn.undone") : t("evoTurn.undo")}
          </button>
        </span>
      )}
      {used.lessons.length > 0 && (
        <span className="evo-turn-used" data-testid="turn-used-lessons">{t("evoTurn.usedLessons", { list: listText(used.lessons) })}</span>
      )}
      {used.memories.length > 0 && (
        <span className="evo-turn-used" data-testid="turn-used-memories">{t("evoTurn.usedMemories", { list: listText(used.memories) })}</span>
      )}
    </div>
  );
}
