// @vitest-environment node
// B3-1: the engine turnId must equal the renderer TurnView turn key `t<user.meta.timestamp>`.
import { describe, expect, it } from "vitest";
import { turnIdOf } from "../src/builtin/evolution";

describe("evolution turnIdOf", () => {
  it("keys a run by its first user message timestamp", () => {
    expect(turnIdOf([
      { role: "user", content: "hi", timestamp: 1765000000123 },
      { role: "assistant", content: [], timestamp: 1765000000999 },
      { role: "user", content: "steer", timestamp: 1765000001000 },
    ])).toBe("t1765000000123");
  });

  it("returns undefined when the run has no timestamped user message", () => {
    expect(turnIdOf([{ role: "assistant", content: [] }])).toBeUndefined();
    expect(turnIdOf([])).toBeUndefined();
  });
});
