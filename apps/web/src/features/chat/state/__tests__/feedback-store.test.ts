import { describe, it, expect, beforeEach, vi } from "vitest";

const record = vi.hoisted(() => vi.fn(async (signal: unknown) => signal));
vi.mock("@openbuddy/client/api/evolution", () => ({ evolutionSignalRecord: record }));

import { useFeedbackStore, normalizeStars, flushFeedbackOutbox, reportImplicitSignal, type FeedbackMap } from "../feedback-store";

/** 清空 store + localStorage,并在内存里重置初始 entries。 */
const resetStore = () => {
  record.mockReset();
  record.mockImplementation(async (signal: unknown) => signal);
  window.localStorage.removeItem("openbuddy.feedback");
  window.localStorage.removeItem("openbuddy.feedback.outbox");
  useFeedbackStore.setState({ entries: {} });
};

describe("feedback-store", () => {
  beforeEach(resetStore);

  it("setRating 写入复合 key", () => {
    useFeedbackStore.getState().setRating("s1", "m1", "up");
    const e = useFeedbackStore.getState().entries["s1:m1"];
    expect(e).toBeDefined();
    expect(e.rating).toBe("up");
    expect(typeof e.ts).toBe("number");
  });

  it("setRating 再点同向 → toggle 取消", () => {
    const s = useFeedbackStore.getState();
    s.setRating("s1", "m1", "up");
    expect(useFeedbackStore.getState().entries["s1:m1"]?.rating).toBe("up");
    s.setRating("s1", "m1", "up");
    expect(useFeedbackStore.getState().entries["s1:m1"]).toBeUndefined();
  });

  it("setRating 切换方向(up → down)", () => {
    const s = useFeedbackStore.getState();
    s.setRating("s1", "m1", "up");
    s.setRating("s1", "m1", "down");
    expect(useFeedbackStore.getState().entries["s1:m1"]?.rating).toBe("down");
  });

  it("不同会话/消息隔离", () => {
    const s = useFeedbackStore.getState();
    s.setRating("s1", "m1", "up");
    s.setRating("s1", "m2", "down");
    s.setRating("s2", "m1", "up");
    const e = useFeedbackStore.getState().entries;
    expect(e["s1:m1"]?.rating).toBe("up");
    expect(e["s1:m2"]?.rating).toBe("down");
    expect(e["s2:m1"]?.rating).toBe("up");
  });

  it("clearRating 移除指定条目", () => {
    const s = useFeedbackStore.getState();
    s.setRating("s1", "m1", "up");
    s.clearRating("s1", "m1");
    expect(useFeedbackStore.getState().entries["s1:m1"]).toBeUndefined();
  });

  it("clearRating 不存在的条目无副作用(目标条目仍在,localStorage 不变)", () => {
    const s = useFeedbackStore.getState();
    s.setRating("s1", "m1", "up");
    const rawBefore = window.localStorage.getItem("openbuddy.feedback");
    s.clearRating("s1", "nope");
    // 目标条目仍在。
    expect(useFeedbackStore.getState().entries["s1:m1"]).toBeDefined();
    // localStorage 内容不变(未被无谓重写)。
    expect(window.localStorage.getItem("openbuddy.feedback")).toBe(rawBefore);
  });

  it("getRating 返回条目或 null", () => {
    const s = useFeedbackStore.getState();
    s.setRating("s1", "m1", "down");
    expect(s.getRating("s1", "m1")?.rating).toBe("down");
    expect(s.getRating("s1", "missing")).toBeNull();
    expect(s.getRating("no", "m1")).toBeNull();
  });

  it("持久化到 localStorage(setRating / __replace / clearRating 均同步)", () => {
    // setRating 写入后 localStorage 应同步。
    useFeedbackStore.getState().setRating("s1", "m1", "up");
    let parsed = JSON.parse(window.localStorage.getItem("openbuddy.feedback")!);
    expect(parsed["s1:m1"].rating).toBe("up");

    // __replace 整体替换后 localStorage 同步。
    const fresh: FeedbackMap = { "s2:m2": { rating: "down", ts: 1 } };
    useFeedbackStore.getState().__replace(fresh);
    parsed = JSON.parse(window.localStorage.getItem("openbuddy.feedback")!);
    expect(parsed["s1:m1"]).toBeUndefined();
    expect(parsed["s2:m2"].rating).toBe("down");

    // clearRating 后 localStorage 同步移除。
    useFeedbackStore.getState().clearRating("s2", "m2");
    parsed = JSON.parse(window.localStorage.getItem("openbuddy.feedback")!);
    expect(parsed["s2:m2"]).toBeUndefined();
  });

  it("toggle 取消后 localStorage 同步移除", () => {
    const s = useFeedbackStore.getState();
    s.setRating("s1", "m1", "up");
    expect(JSON.parse(window.localStorage.getItem("openbuddy.feedback")!)["s1:m1"]).toBeDefined();
    s.setRating("s1", "m1", "up"); // 同向 → 取消
    expect(
      JSON.parse(window.localStorage.getItem("openbuddy.feedback")!)["s1:m1"],
    ).toBeUndefined();
  });
});

describe("feedback-store — setDetailed(完整评分)", () => {
  beforeEach(resetStore);

  it("写入 rating + stars + note", () => {
    useFeedbackStore.getState().setDetailed("s1", "m1", {
      rating: "up",
      stars: 5,
      note: "很有帮助",
    });
    const e = useFeedbackStore.getState().entries["s1:m1"];
    expect(e.rating).toBe("up");
    expect(e.stars).toBe(5);
    expect(e.note).toBe("很有帮助");
  });

  it("stars 被 clamp 到 1–5", () => {
    useFeedbackStore.getState().setDetailed("s1", "m1", { rating: "down", stars: 9 });
    expect(useFeedbackStore.getState().entries["s1:m1"].stars).toBe(5);
    useFeedbackStore.getState().setDetailed("s1", "m1", { rating: "down", stars: 0 });
    expect(useFeedbackStore.getState().entries["s1:m1"].stars).toBe(1);
  });

  it("stars 四舍五入", () => {
    useFeedbackStore.getState().setDetailed("s1", "m1", { rating: "up", stars: 3.6 });
    expect(useFeedbackStore.getState().entries["s1:m1"].stars).toBe(4);
  });

  it("stars 缺省(undefined)保留为 undefined", () => {
    useFeedbackStore.getState().setDetailed("s1", "m1", { rating: "up" });
    expect(useFeedbackStore.getState().entries["s1:m1"].stars).toBeUndefined();
  });

  it("空白 note 不写入(undefined)", () => {
    useFeedbackStore.getState().setDetailed("s1", "m1", { rating: "up", note: "   " });
    expect(useFeedbackStore.getState().entries["s1:m1"].note).toBeUndefined();
  });

  it("持久化到 localStorage", () => {
    useFeedbackStore.getState().setDetailed("s1", "m1", { rating: "down", stars: 2, note: "x" });
    const parsed = JSON.parse(window.localStorage.getItem("openbuddy.feedback")!);
    expect(parsed["s1:m1"].stars).toBe(2);
    expect(parsed["s1:m1"].note).toBe("x");
  });
});

describe("feedback-store 上报主进程 (B3-1)", () => {
  beforeEach(resetStore);

  it("👎 带原因 → evolution_signal_record(feedback, sessionId, turnId)", async () => {
    useFeedbackStore.getState().setDetailed("s1", "t100", { rating: "down", reasons: ["不准确"], note: "n", stars: 2 });
    await flushFeedbackOutbox();
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "feedback", sessionId: "s1", turnId: "t100", value: "down", reasons: ["不准确"], note: "n", counts: { stars: 2 } }),
    );
    expect(window.localStorage.getItem("openbuddy.feedback.outbox")).toBeNull();
  });

  it("取消反馈 → feedback_clear", async () => {
    const s = useFeedbackStore.getState();
    s.setRating("s1", "t1", "up");
    await flushFeedbackOutbox();
    s.setRating("s1", "t1", "up");
    await flushFeedbackOutbox();
    expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "feedback_clear", sessionId: "s1", turnId: "t1" }));
  });

  it("主进程不可用时进 outbox，恢复后按顺序补发", async () => {
    record.mockRejectedValue(new Error("bridge unavailable"));
    useFeedbackStore.getState().setRating("s1", "t1", "down");
    useFeedbackStore.getState().setRating("s1", "t2", "up");
    await flushFeedbackOutbox();
    expect(JSON.parse(window.localStorage.getItem("openbuddy.feedback.outbox")!)).toHaveLength(2);

    record.mockReset();
    record.mockImplementation(async (signal: unknown) => signal);
    await flushFeedbackOutbox();
    expect(record.mock.calls.map(([sig]) => (sig as { turnId: string }).turnId)).toEqual(["t1", "t2"]);
    expect(window.localStorage.getItem("openbuddy.feedback.outbox")).toBeNull();
  });
});

describe("normalizeStars", () => {
  it("1–5 内四舍五入保留", () => {
    expect(normalizeStars(1)).toBe(1);
    expect(normalizeStars(5)).toBe(5);
    expect(normalizeStars(2.4)).toBe(2);
    expect(normalizeStars(2.5)).toBe(3);
  });
  it("超出范围 clamp", () => {
    expect(normalizeStars(0)).toBe(1);
    expect(normalizeStars(-3)).toBe(1);
    expect(normalizeStars(99)).toBe(5);
  });
  it("undefined / 非有限值 返回 undefined", () => {
    expect(normalizeStars(undefined)).toBeUndefined();
    expect(normalizeStars(NaN)).toBeUndefined();
    expect(normalizeStars(Infinity)).toBeUndefined();
  });

  it("reportImplicitSignal 上报隐式信号（不带正文），无会话时忽略", async () => {
    resetStore();
    await flushFeedbackOutbox();
    record.mockClear();
    reportImplicitSignal("regenerate", "s1", "t123");
    reportImplicitSignal("artifact_copied", "s1", "t123", { value: "markdown" });
    reportImplicitSignal("abort", null);
    await flushFeedbackOutbox();
    await flushFeedbackOutbox();
    expect(record).toHaveBeenCalledTimes(2);
    expect(record.mock.calls[0][0]).toMatchObject({ kind: "regenerate", sessionId: "s1", turnId: "t123" });
    expect(record.mock.calls[1][0]).toMatchObject({ kind: "artifact_copied", value: "markdown" });
    expect(Object.keys(record.mock.calls[0][0] as object)).not.toContain("text");
  });
});
