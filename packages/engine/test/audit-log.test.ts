import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuditLog } from "../src/permissions/audit-log.js";

function setup(options: { now?: () => Date; retentionDays?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), "openbuddy-audit-chain-"));
  const dir = join(root, "security", "audit");
  return { root, dir, log: new AuditLog(dir, options) };
}

function segments(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => name.endsWith(".jsonl")).sort();
  } catch {
    return [];
  }
}

describe("审计日志哈希链 (§5.4 #1)", () => {
  it("追加后形成连续链，verify 通过", () => {
    const { dir, log } = setup();
    log.append({ ts: "2026-01-01T00:00:00.000Z", action: "tool-allow", tool: "read" });
    log.append({ ts: "2026-01-01T00:00:01.000Z", action: "tool-deny", tool: "write" });
    log.append({ ts: "2026-01-01T00:00:02.000Z", action: "policy-change", actor: "user" });

    const result = log.verify();
    expect(result.ok).toBe(true);
    expect(result.records).toBe(3);
    expect(result.firstSequence).toBe(1);
    expect(result.lastSequence).toBe(3);
    expect(result.files).toHaveLength(1);
    expect(Object.keys(result.fileSha256)).toEqual(segments(dir));

    const [latest, middle, first] = log.read(10);
    expect([latest.sequence, middle.sequence, first.sequence]).toEqual([3, 2, 1]);
    expect(first.prevHash).toBe("0".repeat(64));
    expect(middle.prevHash).toBe(first.hash);
    expect(latest.prevHash).toBe(middle.hash);
  });

  it("中间一行被改写时 verify 定位到具体行且拒绝", () => {
    const { dir, log } = setup();
    log.append({ ts: "2026-01-01T00:00:00.000Z", action: "tool-allow", tool: "read" });
    log.append({ ts: "2026-01-01T00:00:01.000Z", action: "tool-deny", tool: "write", reason: "原原因" });
    log.append({ ts: "2026-01-01T00:00:02.000Z", action: "tool-allow", tool: "edit" });

    const file = join(dir, segments(dir)[0]);
    const lines = readFileSync(file, "utf8").split("\n");
    lines[1] = lines[1].replace("原原因", "被篡改");
    writeFileSync(file, lines.join("\n"), "utf8");

    const result = log.verify();
    expect(result.ok).toBe(false);
    expect(result.brokenAt?.line).toBe(2);
    expect(result.brokenAt?.reason).toBe("hash-mismatch");
  });

  it("删除中间一行会触发 sequence 缺口", () => {
    const { dir, log } = setup();
    log.append({ ts: "2026-01-01T00:00:00.000Z", action: "tool-allow", tool: "read" });
    log.append({ ts: "2026-01-01T00:00:01.000Z", action: "tool-deny", tool: "write" });
    log.append({ ts: "2026-01-01T00:00:02.000Z", action: "tool-allow", tool: "edit" });

    const file = join(dir, segments(dir)[0]);
    const lines = readFileSync(file, "utf8").split("\n");
    lines.splice(1, 1);
    writeFileSync(file, lines.join("\n"), "utf8");

    const result = log.verify();
    expect(result.ok).toBe(false);
    expect(result.brokenAt?.reason).toBe("sequence-gap");
  });

  it("跨天写入按天分段，读取跨段且顺序正确", () => {
    let current = new Date("2026-01-01T10:00:00.000Z");
    const { dir, log } = setup({ now: () => current });
    log.append({ ts: "2026-01-01T10:00:00.000Z", action: "tool-allow", tool: "read" });
    current = new Date("2026-01-02T10:00:00.000Z");
    log.append({ ts: "2026-01-02T10:00:00.000Z", action: "tool-deny", tool: "write" });

    expect(segments(dir)).toEqual(["2026-01-01.jsonl", "2026-01-02.jsonl"]);
    const result = log.verify();
    expect(result.ok).toBe(true);
    expect(result.files).toHaveLength(2);
    expect(result.records).toBe(2);
    expect(log.read(10).map((record) => record.sequence)).toEqual([2, 1]);
    expect(log.read(1)).toHaveLength(1);
  });

  it("显式裁剪更早分段，写 checkpoint 后剩余链仍可校验", () => {
    let current = new Date("2026-01-01T10:00:00.000Z");
    const { dir, log } = setup({ now: () => current, retentionDays: 30 });
    log.append({ ts: "2026-01-01T10:00:00.000Z", action: "tool-allow", tool: "read" });
    log.append({ ts: "2026-01-01T10:00:01.000Z", action: "tool-deny", tool: "write" });
    current = new Date("2026-01-02T10:00:00.000Z");
    log.append({ ts: "2026-01-02T10:00:00.000Z", action: "tool-allow", tool: "edit" });
    current = new Date("2026-01-03T10:00:00.000Z");
    log.append({ ts: "2026-01-03T10:00:00.000Z", action: "tool-allow", tool: "read" });

    const pruned = log.prune(1);
    expect(pruned.prunedFiles).toEqual(["2026-01-01.jsonl"]);
    expect(segments(dir)).toEqual(["2026-01-02.jsonl", "2026-01-03.jsonl"]);
    expect(existsSync(join(dir, "checkpoint.json"))).toBe(true);
    expect(pruned.checkpoint?.prunedThroughSequence).toBe(2);

    const result = log.verify();
    expect(result.ok).toBe(true);
    expect(result.firstSequence).toBe(3);
    // 裁剪事件本身也进了审计链
    expect(log.read(5).some((record) => record.reason?.includes("裁剪"))).toBe(true);
  });

  it("写入跨天时自动按 retentionDays 裁剪", () => {
    let current = new Date("2026-01-01T10:00:00.000Z");
    const { dir, log } = setup({ now: () => current, retentionDays: 1 });
    log.append({ ts: "2026-01-01T10:00:00.000Z", action: "tool-allow", tool: "read" });
    log.append({ ts: "2026-01-01T10:00:01.000Z", action: "tool-deny", tool: "write" });
    current = new Date("2026-01-02T10:00:00.000Z");
    log.append({ ts: "2026-01-02T10:00:00.000Z", action: "tool-allow", tool: "edit" });
    current = new Date("2026-01-03T10:00:00.000Z");
    log.append({ ts: "2026-01-03T10:00:00.000Z", action: "tool-allow", tool: "read" });

    expect(segments(dir)).toEqual(["2026-01-02.jsonl", "2026-01-03.jsonl"]);
    expect(log.verify().ok).toBe(true);
  });

  it("旧单文件首次打开时按原顺序迁入链并改名留存", () => {
    const { root, dir } = setup();
    mkdirSync(join(root, "security"), { recursive: true });
    const legacy = join(root, "security", "audit.jsonl");
    writeFileSync(
      legacy,
      [
        JSON.stringify({ ts: "2025-12-01T00:00:00.000Z", action: "tool-allow", tool: "read" }),
        JSON.stringify({ ts: "2025-12-01T00:00:01.000Z", action: "policy-deny", tool: "write" }),
        "{坏行",
      ].join("\n"),
      "utf8",
    );

    const log = new AuditLog(dir);
    const records = log.read(10);
    expect(records.map((record) => record.sequence).sort((a, b) => a - b)).toEqual([1, 2]);
    expect(log.verify().ok).toBe(true);
    expect(existsSync(legacy)).toBe(false);
    expect(readdirSync(join(root, "security")).some((name) => name.startsWith("audit.jsonl.migrated-"))).toBe(true);
  });
});

describe("审计日志保留窗口", () => {
  it("retentionDays<=0 关闭自动裁剪", () => {
    let current = new Date("2026-01-01T10:00:00.000Z");
    const { dir, log } = setup({ now: () => current, retentionDays: 0 });
    log.append({ ts: "2026-01-01T10:00:00.000Z", action: "tool-allow", tool: "read" });
    current = new Date("2026-01-11T10:00:00.000Z");
    log.append({ ts: current.toISOString(), action: "tool-allow", tool: "read" });

    expect(segments(dir)).toEqual(["2026-01-01.jsonl", "2026-01-11.jsonl"]);
    expect(log.verify().records).toBe(2);
  });
});
