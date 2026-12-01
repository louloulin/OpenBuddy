// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SignalStore, dayKey } from "../src/evolution/signals";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(now = new Date(2026, 10, 30, 12, 0)) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "openbuddy-signals-"));
  dirs.push(root);
  return { root, store: new SignalStore(root, () => now), now };
}

const lines = (file: string) => readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));

describe("evolution signals (20261130-buddy B3-1)", () => {
  it("a 👎 after a turn lands in signals/*.jsonl with sessionId, turnId and the turn's refs", async () => {
    const { root, store, now } = setup();
    await store.record({
      sessionId: "s1",
      turnId: "t100",
      kind: "turn",
      counts: { toolCalls: 3, toolFailures: 0 },
      refs: { memories: ["global:MEMORY.md", "workspace:2026-11-30.md"], skills: ["report-writer"], expertId: "analyst" },
    });
    await store.record({ sessionId: "s1", turnId: "t100", kind: "feedback", value: "down", reasons: ["不准确"] });

    const file = join(root, "evolution", "signals", `${dayKey(now)}.jsonl`);
    const records = lines(file);
    expect(records).toHaveLength(2);
    const feedback = records.find((r) => r.kind === "feedback");
    expect(feedback).toMatchObject({
      sessionId: "s1",
      turnId: "t100",
      value: "down",
      reasons: ["不准确"],
      refs: { memories: ["global:MEMORY.md", "workspace:2026-11-30.md"], skills: ["report-writer"], plugins: [], lessons: [], expertId: "analyst" },
    });
  });

  it("inherits refs from disk when the turn was recorded by an earlier process", async () => {
    const { root } = setup();
    const now = new Date(2026, 10, 30, 12, 0);
    await new SignalStore(root, () => now).record({ sessionId: "s1", turnId: "t1", kind: "turn", refs: { memories: ["global:profile.md"] } });
    const fresh = new SignalStore(root, () => now);
    const signal = await fresh.record({ sessionId: "s1", turnId: "t1", kind: "feedback", value: "up" });
    expect(signal.refs.memories).toEqual(["global:profile.md"]);
  });

  it("explicit refs on feedback are kept, and notes are bounded", async () => {
    const { store } = setup();
    await store.record({ sessionId: "s1", turnId: "t1", kind: "turn", refs: { memories: ["global:MEMORY.md"] } });
    const signal = await store.record({ sessionId: "s1", turnId: "t1", kind: "feedback", value: "down", note: "x".repeat(2000), refs: { skills: ["a"] } });
    expect(signal.refs).toMatchObject({ skills: ["a"], memories: [] });
    expect(signal.note!.length).toBeLessThanOrEqual(500);
  });

  it("lists by session and turn, oldest first", async () => {
    const { store } = setup();
    await store.record({ sessionId: "s1", turnId: "t1", kind: "turn" });
    await store.record({ sessionId: "s2", turnId: "t1", kind: "abort" });
    await store.record({ sessionId: "s1", turnId: "t2", kind: "regenerate" });
    expect((await store.list({ sessionId: "s1" })).map((s) => s.kind)).toEqual(["turn", "regenerate"]);
    expect((await store.list({ sessionId: "s1", turnId: "t2" })).map((s) => s.kind)).toEqual(["regenerate"]);
  });

  it("drops signal files older than 30 days", async () => {
    const { root, store, now } = setup();
    const dir = join(root, "evolution", "signals");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "2026-09-01.jsonl"), "{}\n");
    writeFileSync(join(dir, "2026-11-20.jsonl"), "{}\n");
    await store.record({ sessionId: "s1", kind: "abort" });
    expect(existsSync(join(dir, "2026-09-01.jsonl"))).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(["2026-11-20.jsonl", `${dayKey(now)}.jsonl`]);
  });

  it("rejects unknown kinds and a missing sessionId", async () => {
    const { store } = setup();
    await expect(store.record({ sessionId: "s1", kind: "nope" as never })).rejects.toThrow("evolution_invalid_kind");
    await expect(store.record({ sessionId: " ", kind: "abort" })).rejects.toThrow("evolution_invalid_signal");
  });
});
