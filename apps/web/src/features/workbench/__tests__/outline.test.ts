import { describe, expect, it } from "vitest";
import { buildOutline, buildTurns } from "../outline";
import type { ChatMessage } from "@openbuddy/chat-core/transcript";

const tc = (id: string) => ({ toolCallId: id, title: "write", kind: "write", status: "completed" as const, content: [] });

const messages: ChatMessage[] = [
  { id: "u1", role: "user", complete: true, parts: [{ kind: "text", text: "做一份周报" }] },
  { id: "a1", role: "assistant", complete: true, meta: { stopReason: "stop" }, parts: [
    { kind: "tool_call", toolCall: tc("t1") },
    { kind: "tool_call", toolCall: tc("t2") },
  ] },
  { id: "u2", role: "user", complete: true, parts: [{ kind: "text", text: "再改一下" }] },
  { id: "a2", role: "assistant", complete: false, parts: [] },
];

describe("大纲与回合摘要 (§10.6)", () => {
  it("按用户提问切分回合，收集工具调用与状态", () => {
    const turns = buildTurns(messages);
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({ userMessageId: "u1", toolCount: 2, status: "done", toolCallIds: ["t1", "t2"] });
    expect(turns[1]).toMatchObject({ userMessageId: "u2", toolCount: 0, status: "running" });
  });

  it("错误回合标记为 error", () => {
    const turns = buildTurns([
      { id: "u", role: "user", complete: true, parts: [{ kind: "text", text: "x" }] },
      { id: "a", role: "assistant", complete: true, meta: { stopReason: "error", errorMessage: "boom" }, parts: [] },
    ]);
    expect(turns[0].status).toBe("error");
  });

  it("大纲给出提问导航与活动组，带跳转目标", () => {
    const outline = buildOutline(messages);
    expect(outline.questions.map((q) => q.title)).toEqual(["做一份周报", "再改一下"]);
    expect(outline.questions[0].messageId).toBe("u1");
    expect(outline.turns[0].detail).toBe("2 个步骤");
    expect(outline.turns[1].detail).toBe("无工具调用");
    // 活动组跳到该轮首条助手消息。
    expect(outline.turns[0].messageId).toBe("a1");
  });
});
