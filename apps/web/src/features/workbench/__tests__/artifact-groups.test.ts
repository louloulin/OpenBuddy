import { describe, expect, it } from "vitest";
import type { ArtifactInfo } from "@openbuddy/client/agent-client";
import { groupArtifactsByTurn, messageIdForArtifact, versionCount } from "../artifact-groups";
import type { TurnSummary } from "../outline";

const art = (path: string, toolCallIds: string[]): ArtifactInfo => ({
  path, status: "created", toolCallIds, added: 1, removed: 0, firstAt: 1, lastAt: 1, exists: true,
});

const turn = (key: string, question: string, toolCallIds: string[], assistantMessageId?: string): TurnSummary => ({
  key, question, toolCallIds, toolCount: toolCallIds.length, status: "done", assistantMessageId,
});

describe("产物分组 (§10.6)", () => {
  it("版本数按同一文件的写入次数计，最少 1", () => {
    expect(versionCount(art("/a", []))).toBe(1);
    expect(versionCount(art("/a", ["t1", "t2", "t3"]))).toBe(3);
  });

  it("按最后一次改动归入回合，新回合在前，未归属放最后", () => {
    const turns = [turn("turn:u1", "做周报", ["t1"]), turn("turn:u2", "再改一下", ["t2"])];
    const groups = groupArtifactsByTurn([
      art("/old.md", ["t1"]),
      art("/new.md", ["t1", "t2"]),
      art("/loose.md", ["t9"]),
    ], turns);
    expect(groups.map((g) => g.label)).toEqual(["再改一下", "做周报", "其他产物"]);
    expect(groups[0].items.map((i) => i.path)).toEqual(["/new.md"]);
    expect(groups[1].items.map((i) => i.path)).toEqual(["/old.md"]);
    expect(groups[2].items.map((i) => i.path)).toEqual(["/loose.md"]);
  });

  it("解析产物定位消息：最后一次改动它的回合助手消息，未知则 null", () => {
    const turns = [turn("turn:u1", "一", ["t1"], "a1"), turn("turn:u2", "二", ["t2"], "a2")];
    expect(messageIdForArtifact(art("/x.md", ["t2"]), turns)).toBe("a2");
    expect(messageIdForArtifact(art("/y.md", ["t1", "t2"]), turns)).toBe("a2");
    expect(messageIdForArtifact(art("/z.md", ["t9"]), turns)).toBeNull();
  });
});
