import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EvolutionSignal } from "@openbuddy/protocol/evolution";
import { signalStore } from "../src/evolution/signals.js";
import { FEATURED_WORKFLOWS, buildWeeklyReport, discoverFeed, frequentPractices } from "../src/evolution/weekly.js";

const refs = (over: Partial<EvolutionSignal["refs"]> = {}): EvolutionSignal["refs"] => ({ skills: [], plugins: [], memories: [], lessons: [], ...over });
const sig = (over: Partial<EvolutionSignal>): EvolutionSignal => ({ ts: new Date().toISOString(), sessionId: "s1", kind: "turn", refs: refs(), ...over });

let appData: string;
beforeEach(() => {
  appData = mkdtempSync(join(tmpdir(), "ob-weekly-"));
});
afterEach(() => rmSync(appData, { recursive: true, force: true }));

describe("buildWeeklyReport", () => {
  const window = { from: "2026-11-24", to: "2026-11-30" };

  it("returns undefined when there are no turns, feedback or highlights", () => {
    expect(buildWeeklyReport([], window)).toBeUndefined();
    expect(buildWeeklyReport([sig({ kind: "regenerate" })], window)).toBeUndefined();
  });

  it("counts turns, top refs, implicit signals and the latest feedback per turn", () => {
    const report = buildWeeklyReport(
      [
        sig({ turnId: "t1", refs: refs({ skills: ["pdf", "pdf"], plugins: ["office"], expertId: "writer" }) }),
        sig({ turnId: "t2", refs: refs({ skills: ["pdf", "xlsx"] }) }),
        sig({ kind: "feedback", turnId: "t1", value: "up" }),
        sig({ kind: "feedback", turnId: "t1", value: "down" }),
        sig({ kind: "feedback", turnId: "t2", value: "up" }),
        sig({ kind: "feedback_clear", turnId: "t2" }),
        sig({ kind: "regenerate" }),
        sig({ kind: "tool_failure", value: 3 }),
      ],
      window,
      [{ kind: "lesson", title: "先确认表头" }],
    );
    expect(report).toMatchObject({
      ...window,
      turns: 2,
      feedbackUp: 0,
      feedbackDown: 1,
      topSkills: [{ id: "pdf", count: 2 }, { id: "xlsx", count: 1 }],
      topPlugins: [{ id: "office", count: 1 }],
      topExperts: [{ id: "writer", count: 1 }],
      implicit: { regenerate: 1, tool_failure: 3 },
      highlights: [{ kind: "lesson", title: "先确认表头" }],
    });
  });
});

describe("frequentPractices", () => {
  it("keeps items used at least twice, most used first", () => {
    const list = frequentPractices([
      sig({ refs: refs({ skills: ["pdf"], expertId: "writer" }) }),
      sig({ refs: refs({ skills: ["pdf"], plugins: ["office"] }) }),
      sig({ refs: refs({ skills: ["pdf"], expertId: "writer" }) }),
      sig({ kind: "feedback", value: "up", refs: refs({ skills: ["pdf"] }) }),
    ]);
    expect(list).toEqual([
      { kind: "skill", id: "pdf", count: 3 },
      { kind: "expert", id: "writer", count: 2 },
    ]);
  });
});

describe("discoverFeed", () => {
  it("serves only the featured workflows when there is no evolution data", async () => {
    const feed = await discoverFeed(appData);
    expect(feed.weekly).toBeUndefined();
    expect(feed.featured).toEqual(FEATURED_WORKFLOWS);
    expect(feed.frequent).toEqual([]);
  });

  it("builds the weekly report from recorded signals and recent lessons", async () => {
    const store = signalStore(appData);
    await store.record({ sessionId: "s1", turnId: "t1", kind: "turn", refs: { skills: ["pdf"] } });
    await store.record({ sessionId: "s1", turnId: "t1", kind: "feedback", value: "up" });
    await store.record({ sessionId: "s2", turnId: "t1", kind: "turn", refs: { skills: ["pdf"] } });
    mkdirSync(join(appData, "evolution", "lessons"), { recursive: true });
    writeFileSync(join(appData, "evolution", "lessons", "a.md"), "---\ntitle: 表格先看表头\nstatus: active\ntrigger: 分析表格\n---\n正文\n");
    writeFileSync(join(appData, "evolution", "lessons", "b.md"), "---\ntitle: 已退役\nstatus: retired\n---\n正文\n");
    const feed = await discoverFeed(appData);
    expect(feed.weekly).toMatchObject({ turns: 2, feedbackUp: 1, feedbackDown: 0, topSkills: [{ id: "pdf", count: 2 }] });
    expect(feed.weekly?.highlights).toEqual([{ kind: "lesson", title: "表格先看表头", detail: "分析表格" }]);
    expect(feed.frequent).toEqual([{ kind: "skill", id: "pdf", count: 2 }]);
  });
});
