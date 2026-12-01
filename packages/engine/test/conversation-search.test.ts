// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { SessionSearchIndex } from "../src/session-search";
import { formatConversationHits, parseConversationQuery, searchConversations } from "../src/builtin/conversation-search";
import type { EngineContext } from "../src/engine-context";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const user = (text: string, at: number) => ({ role: "user", content: text, timestamp: at }) as never;
const assistant = (text: string, at: number) => ({ role: "assistant", content: [{ type: "text", text }], api: "openai-completions", provider: "fixture", model: "fixture", usage, stopReason: "stop", timestamp: at }) as never;
const DAY = 86_400_000;
const NOW = Date.parse("2026-11-30T10:00:00Z");

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "openbuddy-convsearch-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const titles: Record<string, { title: string }> = {};
  const write = async (title: string, turns: Array<[string, string]>, daysAgo: number) => {
    const manager = SessionManager.create("/work/a", dir);
    const at = NOW - daysAgo * DAY;
    for (const [q, a] of turns) {
      manager.appendMessage(user(q, at));
      manager.appendMessage(assistant(a, at));
    }
    const id = manager.getSessionId();
    titles[id] = { title };
    const file = manager.getSessionFile()!;
    await utimes(file, new Date(at), new Date(at));
    return id;
  };
  const engine = {
    searchIndex: new SessionSearchIndex(dir),
    settings: { config: { read: () => ({ sessions: titles }) } },
    validCwd: async (cwd: string) => cwd,
  } as unknown as EngineContext;
  return { engine, write };
}

describe("ob_conversation_search (B3-3)", () => {
  it("turns relative dates into a time filter and strips filler words", () => {
    expect(parseConversationQuery("上周我们讨论的定价方案")).toEqual({ terms: "定价方案", days: 14 });
    expect(parseConversationQuery("最近3天 聊过的 周报")).toEqual({ terms: "周报", days: 4 });
    expect(parseConversationQuery("定价 方案")).toEqual({ terms: "定价 方案" });
  });

  it("finds last week's discussion and returns sessionId, title, snippet and time", async () => {
    const { engine, write } = await fixture();
    const pricing = await write("SaaS 定价讨论", [["我们来定一下定价方案，分三档", "好的，基础版 99 元，专业版 299 元，企业版面议"]], 8);
    await write("很久以前的定价方案", [["早期的定价方案草稿", "只有一个价格"]], 40);
    await write("周报", [["帮我写周报", "本周完成了三件事"]], 2);
    const current = await write("当前任务", [["上周我们讨论的定价方案是什么？", ""]], 0);

    const hits = await searchConversations(engine, { query: "上周我们讨论的定价方案", excludeSessionId: current, now: NOW });
    expect(hits.map((h) => h.sessionId)).toEqual([pricing]);
    expect(hits[0]).toMatchObject({ sessionId: pricing, title: "SaaS 定价讨论" });
    expect(hits[0].snippet).toContain("定价方案");
    expect(Date.parse(hits[0].updatedAt)).toBe(NOW - 8 * DAY);
    expect(formatConversationHits(hits)).toContain(`sessionId: ${pricing}`);

    // Without a time word both pricing sessions match; the current one is never returned.
    const all = await searchConversations(engine, { query: "定价方案", excludeSessionId: current, now: NOW });
    expect(all.map((h) => h.sessionId)).toContain(pricing);
    expect(all).toHaveLength(2);
  });

  it("falls back to any-keyword matches when no session has every keyword", async () => {
    const { engine, write } = await fixture();
    const a = await write("预算", [["明年的市场预算怎么分", "按季度拆分"]], 1);
    const hits = await searchConversations(engine, { query: "市场预算 招聘计划", now: NOW });
    expect(hits.map((h) => h.sessionId)).toEqual([a]);
    expect(await searchConversations(engine, { query: "完全不相关的词", now: NOW })).toEqual([]);
    expect(formatConversationHits([])).toContain("没有找到");
  });
});
