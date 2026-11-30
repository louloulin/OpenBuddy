import { create } from "zustand";
import type { DecisionLogEntry } from "./decision-types";

// 类型定义在 decision-types（无循环依赖）；这里保持原有的对外导出不变。
export type { DecisionLogEntry, DecisionOutcome, DecisionVariant } from "./decision-types";

/**
 * §7.4 决策记录：待决事项答复后，消息流原位置收起为一行静态记录。
 *
 * 只保存呈现所需的摘要（哪类决定、结果、一句话对象），不保存命令原文或用户输入，
 * 避免把审批细节写进日志。记录按会话隔离，切换会话不会串。
 */

interface DecisionLogState {
  entries: DecisionLogEntry[];
  record: (entry: Omit<DecisionLogEntry, "id">) => void;
  reset: (sessionId?: string) => void;
}

let seq = 0;

export const useDecisionLog = create<DecisionLogState>((set) => ({
  entries: [],
  record: (entry) =>
    set((state) => ({
      // 同一请求只留一条（重复点击/重试不刷屏）。
      entries: [
        ...state.entries.filter((one) => !(one.sessionId === entry.sessionId && one.variant === entry.variant && one.toolCallId && one.toolCallId === entry.toolCallId)),
        { ...entry, id: `decision-${++seq}` },
      ].slice(-50),
    })),
  reset: (sessionId) =>
    set((state) => ({
      entries: sessionId ? state.entries.filter((entry) => entry.sessionId !== sessionId) : [],
    })),
}));

/** 某会话的全部记录（最多 50 条）。 */
export function selectDecisionEntries(sessionId: string | null) {
  return (state: DecisionLogState): DecisionLogEntry[] =>
    sessionId ? state.entries.filter((entry) => entry.sessionId === sessionId) : [];
}

/** 某次工具调用对应的已答复记录，供消息流原位置渲染。 */
export function selectDecisionEntryForTool(toolCallId: string) {
  return (state: DecisionLogState): DecisionLogEntry | undefined =>
    state.entries.find((entry) => entry.toolCallId === toolCallId);
}
