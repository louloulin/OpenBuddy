// @vitest-environment node
import { describe, expect, it } from "vitest";
import { validateCommandPayload } from "../src/validate.js";
import { COMMANDS } from "../src/commands.js";
import { EVOLUTION_COMMANDS } from "../src/evolution.js";

describe("evolution center payloads (20261130-buddy B3-4–B3-7)", () => {
  it("all new commands are in the contract", () => {
    for (const command of EVOLUTION_COMMANDS) expect(COMMANDS as readonly string[]).toContain(command);
  });

  it("validates candidate filters, decisions, history/revert and distill window", () => {
    expect(validateCommandPayload("evolution_candidates_list", {})).toMatchObject({});
    expect(validateCommandPayload("evolution_candidates_list", { kind: "lesson", status: "pending" })).toMatchObject({ kind: "lesson" });
    expect(() => validateCommandPayload("evolution_candidates_list", { kind: "other" })).toThrow(/invalid_payload: kind/);
    expect(() => validateCommandPayload("evolution_candidates_list", { status: "done" })).toThrow(/invalid_payload: status/);

    expect(validateCommandPayload("evolution_candidate_decide", { id: "lsn-1", decision: "accept" })).toMatchObject({ decision: "accept" });
    expect(() => validateCommandPayload("evolution_candidate_decide", { decision: "accept" })).toThrow(/invalid_payload: id/);
    expect(() => validateCommandPayload("evolution_candidate_decide", { id: "x", decision: "maybe" })).toThrow(/invalid_payload: decision/);

    expect(validateCommandPayload("evolution_history_list", { limit: 20 })).toMatchObject({ limit: 20 });
    expect(() => validateCommandPayload("evolution_history_list", { limit: 0 })).toThrow(/invalid_payload: limit/);
    expect(validateCommandPayload("evolution_revert", { id: "h1" })).toMatchObject({ id: "h1" });
    expect(() => validateCommandPayload("evolution_revert", {})).toThrow(/invalid_payload: id/);

    expect(validateCommandPayload("evolution_distill_run", { windowDays: 3 })).toMatchObject({ windowDays: 3 });
    expect(validateCommandPayload("evolution_distill_run", {})).toMatchObject({});
    expect(() => validateCommandPayload("evolution_distill_run", { windowDays: 31 })).toThrow(/invalid_payload: windowDays/);
    expect(() => validateCommandPayload("evolution_distill_run", { force: "yes" })).toThrow(/invalid_payload: force/);
  });
});

describe("evolution payloads (20261130-buddy B3-1/B3-2)", () => {
  it("are contract commands", () => {
    for (const command of EVOLUTION_COMMANDS) expect(COMMANDS as readonly string[]).toContain(command);
  });

  it("accepts feedback with reasons, refs and counts", () => {
    expect(validateCommandPayload("evolution_signal_record", {
      sessionId: "s1", turnId: "t1", kind: "feedback", value: "down", reasons: ["不准确"], note: "n",
      counts: { stars: 2 }, ts: new Date().toISOString(), refs: { memories: ["global:MEMORY.md"] },
    })).toMatchObject({ sessionId: "s1" });
    expect(validateCommandPayload("evolution_signals_list", { sessionId: "s1", days: 7 })).toMatchObject({ days: 7 });
    expect(validateCommandPayload("memory_profile_save", { enabled: false })).toMatchObject({ enabled: false });
    expect(() => validateCommandPayload("memory_profile_get", {})).not.toThrow();
  });

  it("rejects malformed signals", () => {
    const bad = (payload: Record<string, unknown>) => () => validateCommandPayload("evolution_signal_record", { sessionId: "s1", kind: "turn", ...payload });
    expect(bad({ kind: "nope" })).toThrow(/invalid_payload/);
    expect(bad({ kind: "feedback", value: "meh" })).toThrow(/invalid_payload/);
    expect(bad({ sessionId: "" })).toThrow(/invalid_payload/);
    expect(bad({ counts: { a: "1" } })).toThrow(/invalid_payload/);
    expect(bad({ refs: { memories: [1] } })).toThrow(/invalid_payload/);
    expect(bad({ reasons: new Array(9).fill("x") })).toThrow(/invalid_payload/);
    expect(() => validateCommandPayload("evolution_signals_list", { days: 31 })).toThrow(/invalid_payload/);
    expect(() => validateCommandPayload("memory_profile_save", { enabled: "yes" })).toThrow(/invalid_payload/);
  });
});
