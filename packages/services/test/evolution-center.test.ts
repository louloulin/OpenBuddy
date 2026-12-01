// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EvolutionSignal } from "@openbuddy/protocol/evolution";
import { EvolutionCenter, mergeProfileSection } from "../src/evolution/candidates";
import { DISTILL_HOUR, distillDrafts, distillState, markDistillRun } from "../src/evolution/distill";
import { readLesson, serializeLesson, writeLesson } from "../src/evolution/lessons";
import { parseLesson } from "../src/evolution/lessons-recall";
import { auc, evaluateSkillAB } from "../src/evolution/skill-ab";
import { MemoryService } from "../src/memory/memory";
import type { Settings } from "../src/settings/settings";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(now = new Date(2026, 10, 30, 12, 0)) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "openbuddy-evo-"));
  dirs.push(root);
  const pi = join(root, "pi");
  mkdirSync(pi);
  const memory = new MemoryService({ dir: pi } as Settings, () => false, () => now);
  const center = new EvolutionCenter({ appData: root, memory, now: () => now });
  return { root, memory, center, now };
}

describe("lessons writer ↔ parseLesson (B3-4)", () => {
  it("serializes front matter that parseLesson reads back", () => {
    const text = serializeLesson({
      id: "lsn-20261130-01-accuracy",
      title: "避免：不准确",
      scope: "global",
      trigger: "用户说结果不准确",
      status: "active",
      sourceSessions: ["s1", "s2"],
      body: "先确认需求边界，再给结论。",
    });
    const lesson = parseLesson("lsn-20261130-01-accuracy", text);
    expect(lesson).toMatchObject({
      id: "lsn-20261130-01-accuracy",
      title: "避免：不准确",
      scope: "global",
      trigger: "用户说结果不准确",
      status: "active",
      sourceSessions: ["s1", "s2"],
    });
    expect(lesson?.body).toContain("先确认需求边界");
  });

  it("refuses lessons without a source session or body", () => {
    expect(() => serializeLesson({ id: "lsn-x", title: "t", scope: "global", status: "active", sourceSessions: [], body: "b" })).toThrow("source");
    expect(() => serializeLesson({ id: "lsn-x", title: "t", scope: "global", status: "active", sourceSessions: ["s1"], body: "  " })).toThrow("empty");
  });
});

describe("distillation from signals (B3-4)", () => {
  const now = new Date(2026, 10, 30, 12, 0);
  const signals: EvolutionSignal[] = [
    { ts: "2026-11-30T01:00:00.000Z", sessionId: "s1", turnId: "t1", kind: "turn", refs: { skills: [], plugins: [], memories: [], lessons: [] } },
    { ts: "2026-11-30T01:01:00.000Z", sessionId: "s1", turnId: "t1", kind: "feedback", value: "down", reasons: ["不准确"], refs: { skills: [], plugins: [], memories: [], lessons: [] } },
    { ts: "2026-11-30T02:00:00.000Z", sessionId: "s2", turnId: "t2", kind: "feedback", value: "down", reasons: ["不准确"], note: "数据来源没标", refs: { skills: [], plugins: [], memories: [], lessons: [] } },
  ];

  it("turns down-voted reasons into a lesson candidate with source sessions", () => {
    const drafts = distillDrafts(signals, { now });
    const lesson = drafts.find((d) => d.kind === "lesson" && d.data.kind === "lesson" && d.data.trigger === "不准确");
    expect(lesson).toBeTruthy();
    expect(lesson!.sourceSessions.sort()).toEqual(["s1", "s2"]);
    expect(lesson!.title).toBe("避免：不准确");
    expect(drafts.every((d) => d.sourceSessions.length >= 1)).toBe(true);
  });

  it("adds a profile candidate once there are ≥2 down votes", () => {
    const drafts = distillDrafts(signals, { now });
    const memory = drafts.find((d) => d.kind === "memory");
    expect(memory?.data).toMatchObject({ kind: "memory", target: "profile", section: "当前关注" });
  });

  it("extracts a retry-after-failure lesson when a turn recovers after a failure", () => {
    const failure: EvolutionSignal[] = [
      { ts: "2026-11-30T03:00:00.000Z", sessionId: "s3", turnId: "t3", kind: "tool_failure", value: 3, refs: { skills: [], plugins: [], memories: [], lessons: [] } },
      { ts: "2026-11-30T03:05:00.000Z", sessionId: "s3", turnId: "t4", kind: "turn", counts: { toolCalls: 2, toolFailures: 0 }, refs: { skills: [], plugins: [], memories: [], lessons: [] } },
    ];
    const drafts = distillDrafts(failure, { now });
    expect(drafts.some((d) => d.title === "工具连续失败后的处理" && d.sourceSessions.includes("s3"))).toBe(true);
  });
});

describe("nightly distill state / catch-up (B3-4)", () => {
  it("is due only after the distill hour and once per day; catch-up widens the window", () => {
    const { root } = setup();
    expect(distillState(root, new Date(2026, 10, 30, DISTILL_HOUR - 1, 0)).due).toBe(false);
    const first = distillState(root, new Date(2026, 10, 30, DISTILL_HOUR + 1, 0));
    expect(first).toMatchObject({ due: true, catchUpDays: 2 });

    markDistillRun(root, new Date(2026, 10, 30, 4, 0));
    expect(distillState(root, new Date(2026, 10, 30, 22, 0)).due).toBe(false);

    // Missed two nights (Nov 30 → Dec 3): the next morning's window covers them.
    const later = distillState(root, new Date(2026, 11, 3, 9, 0));
    expect(later.due).toBe(true);
    expect(later.catchUpDays).toBe(3);
  });
});

describe("candidate decide + history revert (B3-7)", () => {
  it("accepting a lesson writes a file the recall path reads; revert removes it", async () => {
    const { root, center, now } = setup();
    const drafts = distillDrafts(
      [
        { ts: "2026-11-30T01:01:00.000Z", sessionId: "s1", turnId: "t1", kind: "feedback", value: "down", reasons: ["太啰嗦"], refs: { skills: [], plugins: [], memories: [], lessons: [] } },
      ],
      { now },
    );
    const created = await center.addCandidates(drafts);
    const lesson = created.find((c) => c.kind === "lesson")!;
    expect(await center.listCandidates({ status: "pending" })).toHaveLength(created.length);

    await center.decide(lesson.id, "accept");
    const file = await readLesson(root, lesson.id);
    expect(file).toBeTruthy();
    expect(parseLesson(lesson.id, file!)?.status).toBe("active");
    expect((await center.listCandidates({ kind: "lesson", status: "accepted" })).map((c) => c.id)).toContain(lesson.id);

    const history = await center.listHistory(50);
    const item = history.find((h) => h.kind === "lesson")!;
    expect(item.revertible).toBe(true);
    await center.revert(item.id);
    expect(await readLesson(root, lesson.id)).toBeUndefined();
    expect((await center.listHistory(50)).find((h) => h.id === item.id)?.revertible).toBe(false);
  });

  it("reverting an overwrite restores the exact previous bytes", async () => {
    const { root, center, now } = setup();
    const id = "lsn-20261130-09-existing";
    const before = serializeLesson({ id, title: "旧经验", scope: "global", trigger: "t", status: "active", sourceSessions: ["s0"], body: "旧内容" });
    await writeLesson(root, { id, title: "旧经验", scope: "global", trigger: "t", status: "active", sourceSessions: ["s0"], body: "旧内容" });

    // A distillation candidate that happens to target the same lesson id.
    const draft = distillDrafts(
      [{ ts: "2026-11-30T01:01:00.000Z", sessionId: "s1", turnId: "t1", kind: "feedback", value: "down", reasons: ["新问题"], refs: { skills: [], plugins: [], memories: [], lessons: [] } }],
      { now },
    ).find((d) => d.kind === "lesson")!;
    await center.addCandidates([{ ...draft, id }]);
    await center.decide(id, "accept");
    expect(await readLesson(root, id)).not.toBe(before);

    const item = (await center.listHistory(50)).find((h) => h.kind === "lesson")!;
    await center.revert(item.id);
    expect(await readLesson(root, id)).toBe(before); // byte-for-byte
  });

  it("accepting a profile candidate appends to 「当前关注」 and reverts cleanly", async () => {
    const { memory, center, now } = setup();
    const drafts = distillDrafts(
      [
        { ts: "2026-11-30T01:01:00.000Z", sessionId: "s1", turnId: "t1", kind: "feedback", value: "down", reasons: ["太笼统"], refs: { skills: [], plugins: [], memories: [], lessons: [] } },
        { ts: "2026-11-30T01:02:00.000Z", sessionId: "s2", turnId: "t2", kind: "feedback", value: "down", reasons: ["太笼统"], refs: { skills: [], plugins: [], memories: [], lessons: [] } },
      ],
      { now },
    );
    const created = await center.addCandidates(drafts);
    const memoryCandidate = created.find((c) => c.kind === "memory")!;
    await center.decide(memoryCandidate.id, "accept");
    const profile = await memory.profile();
    expect(profile.content).toContain("## 当前关注");
    expect(profile.sections["当前关注"]).toContain("太笼统");

    const item = (await center.listHistory(50)).find((h) => h.kind === "profile")!;
    await center.revert(item.id);
    expect((await memory.profile()).content).toBe("");
  });

  it("mergeProfileSection is idempotent and creates a missing heading", () => {
    const once = mergeProfileSection("## 偏好与习惯\n- 简洁\n", "当前关注", "看财报");
    expect(once).toContain("## 当前关注");
    expect(mergeProfileSection(once, "当前关注", "看财报")).toBe(once);
  });
});

describe("skill A/B gate (B3-6)", () => {
  it("promotes only with ≥8 samples, winRate ≥ 0.55 and AUC ≥ 0.60", () => {
    // Satisfied turns score higher on the patch than dissatisfied ones.
    const strong = Array.from({ length: 8 }, (_, i) => {
      const label = (i % 2) as 0 | 1;
      return { baseline: 0.4, candidate: label ? 0.9 : 0.5, label };
    });
    const strongResult = evaluateSkillAB(strong);
    expect(strongResult).toMatchObject({ samples: 8, promote: true });
    expect(strongResult.winRate).toBe(1);
    expect(strongResult.auc).toBeGreaterThanOrEqual(0.6);

    const weak = Array.from({ length: 8 }, (_, i) => ({ baseline: 0.8, candidate: 0.4, label: (i % 2) as 0 | 1 }));
    expect(evaluateSkillAB(weak).promote).toBe(false);

    const tooFew = Array.from({ length: 5 }, () => ({ baseline: 0.4, candidate: 0.9, label: 1 as const }));
    expect(evaluateSkillAB(tooFew)).toMatchObject({ samples: 5, promote: false });
    expect(evaluateSkillAB(tooFew).reason).toContain("不足");
  });

  it("AUC handles ties as 0.5 and single-class as uninformative", () => {
    expect(auc([0.5, 0.5], [1, 0])).toBe(0.5);
    expect(auc([0.9, 0.8], [1, 1])).toBe(0.5);
    expect(auc([0.9, 0.1], [1, 0])).toBe(1);
  });
});
