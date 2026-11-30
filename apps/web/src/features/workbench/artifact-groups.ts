import type { ArtifactInfo } from "@openbuddy/client/agent-client";
import type { TurnSummary } from "./outline";

/**
 * 产物按回合分组 (20261128-ui §10.6)。
 *
 * ArtifactInfo 只带 toolCallIds，不带回合 id；用 buildTurns 得到的回合索引把
 * 每个产物归到“最后一次改动它的回合”，没有归属的放进“其他产物”。这样产物 tab
 * 既能按回合分组，又不需要 ChatView 额外传结构（chat-turn 仍在改 ChatView）。
 */
export interface ArtifactGroup {
  key: string;
  label: string;
  /** 回合序号，用于排序；-1 表示不属于任何已知回合。 */
  order: number;
  items: ArtifactInfo[];
}

/** 版本数：同一文件被写了 N 次就是 vN（「应用」写入没有 toolCallId，按 1 计）。 */
export function versionCount(info: ArtifactInfo): number {
  return Math.max(1, info.toolCallIds.length);
}

export function groupArtifactsByTurn(artifacts: ArtifactInfo[], turns: TurnSummary[]): ArtifactGroup[] {  const turnOfTool = new Map<string, number>();
  turns.forEach((turn, index) => {
    for (const id of turn.toolCallIds) turnOfTool.set(id, index);
  });
  const groups = new Map<string, ArtifactGroup>();
  for (const info of artifacts) {
    let index = -1;
    for (const id of info.toolCallIds) {
      const hit = turnOfTool.get(id);
      if (hit !== undefined) index = Math.max(index, hit);
    }
    const key = index >= 0 ? turns[index].key : "untracked";
    const label = index >= 0 ? turns[index].question || `第 ${index + 1} 轮` : "其他产物";
    let group = groups.get(key);
    if (!group) {
      group = { key, label, order: index, items: [] };
      groups.set(key, group);
    }
    group.items.push(info);
  }
  // 新回合在前；不属于回合的放最后。
  return [...groups.values()].sort((a, b) => {
    if (a.order === b.order) return a.key.localeCompare(b.key);
    if (a.order < 0) return 1;
    if (b.order < 0) return -1;
    return b.order - a.order;
  });
}

/** 产物「定位到回合」的目标消息 id：最后一次改动它的回合的首条助手消息（退回用户消息）。 */
export function messageIdForArtifact(info: ArtifactInfo, turns: TurnSummary[]): string | null {
  let index = -1;
  turns.forEach((turn, i) => {
    if (turn.toolCallIds.some((id) => info.toolCallIds.includes(id))) index = Math.max(index, i);
  });
  if (index < 0) return null;
  return turns[index].assistantMessageId ?? turns[index].userMessageId ?? null;
}
