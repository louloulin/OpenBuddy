// @vitest-environment node
// The transcript reducer runs without a DOM or a store (20261115-md R7).
import { describe, expect, it } from "vitest";
import type { PiMessage, SessionUpdate } from "@openbuddy/protocol/dto";
import { empty, reduce, reduceTranscript, transcriptFromMessages } from "../transcript-reducer";

describe("transcript reducer (node, no store)", () => {
  it("builds a finished transcript from engine history", () => {
    const history: PiMessage[] = [
      { role: "user", content: "你好", timestamp: 1 },
      { role: "assistant", content: [{ type: "text", text: "在的" }], timestamp: 2 },
    ];
    const t = transcriptFromMessages(history);
    expect(t.messages.map(m => [m.role, m.parts, m.complete])).toEqual([
      ["user", [{ kind: "text", text: "你好" }], true],
      ["assistant", [{ kind: "text", text: "在的", contentIndex: 0 }], true],
    ]);
    expect(t.busy).toBe(false);
  });

  it("assembles streamed deltas and settles the turn", () => {
    const events: SessionUpdate[] = [
      { type: "agent_start" },
      { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "你" } },
      { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "好" } },
    ];
    const live = events.reduce(reduceTranscript, empty());
    expect(live.busy).toBe(true);
    expect(live.messages).toHaveLength(1);
    expect(live.messages[0].parts).toEqual([{ kind: "text", text: "你好", contentIndex: 0 }]);
    const settled = reduceTranscript(live, { type: "agent_settled" });
    expect(settled.busy).toBe(false);
    expect(settled.messages[0].complete).toBe(true);
    expect(reduceTranscript).toBe(reduce);
  });

  it("keeps an AI2UI action part when the engine echoes the prompt as a user message", () => {
    // §8: submit pushes an action capsule optimistically; the engine then echoes the
    // prompt text as a user message. Replacing the pending copy must not drop the chip.
    const actionPart = { kind: "ai2ui_action" as const, action: { surfaceId: "s", name: "筛选条件" }, text: "提交了『筛选条件』：region=east" };
    const optimistic = empty();
    optimistic.messages = [
      { id: "u1", role: "user", complete: true, parts: [actionPart], meta: { pending: true, timestamp: 1 } },
    ];
    const echoed = reduce(optimistic, {
      type: "message_end",
      message: { role: "user", content: "用户在 AI2UI 卡片上完成了操作。\n用户可见摘要：提交了『筛选条件』：region=east", timestamp: 2 },
    });
    expect(echoed.messages).toHaveLength(1);
    expect(echoed.messages[0].id).toBe("u1");
    expect(echoed.messages[0].parts).toEqual([actionPart]);
  });

  it("adopts the engine timestamp on echo so the renderer turn key matches the engine turnId", () => {
    // B3-1: engine evolution reports turnId `t<首条 user 消息 timestamp>`; TurnView keys turns by
    // `t<user.meta.timestamp>`. The optimistic copy must take the engine timestamp once echoed.
    const optimistic = empty();
    optimistic.messages = [{ id: "u1", role: "user", complete: true, parts: [{ kind: "text", text: "hi" }], meta: { pending: true, timestamp: 1 } }];
    const echoed = reduce(optimistic, { type: "message_end", message: { role: "user", content: "hi", timestamp: 1765000000123 } });
    expect(echoed.messages[0].meta?.pending).toBeFalsy();
    expect(`t${echoed.messages[0].meta?.timestamp}`).toBe("t1765000000123");
  });
});
