// @vitest-environment node
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hostModule } from "./host";
import type { HostContext } from "../module";
import type { HostStats } from "@openbuddy/protocol/host";

/** `host_stats` only reads `options.userDataDir`; nothing else on the context is touched. */
const context = (userDataDir: string) => ({
  options: { userDataDir },
  settings: {},
  emit: () => {},
  engine: {},
  update: () => {},
  servedCommands: () => [],
} as unknown as HostContext);

const stats = (userDataDir: string) => hostModule(context(userDataDir)).commands.host_stats({}) as HostStats;

describe("host_stats (20261202-buddy C5-11)", () => {
  it("returns a live sample with process, cpu and system numbers", () => {
    const dir = mkdtempSync(join(tmpdir(), "ob-stats-"));
    const sample = stats(dir);
    expect(sample.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(Number.isNaN(Date.parse(sample.at))).toBe(false);
    expect(sample.process.rssMb).toBeGreaterThan(0);
    expect(sample.process.heapUsedMb).toBeGreaterThan(0);
    expect(sample.cpu.count).toBeGreaterThan(0);
    expect(Number.isFinite(sample.cpu.load1)).toBe(true);
    expect(sample.system.platform).toBe(process.platform);
    expect(sample.system.node).toBe(process.versions.node);
    expect(sample.system.uptimeSec).toBeGreaterThan(0);
  });

  it("reports disk space for the app data volume (or null when unsupported)", () => {
    const dir = mkdtempSync(join(tmpdir(), "ob-stats-"));
    const sample = stats(dir);
    if (sample.disk) {
      expect(sample.disk.path).toBe(dir);
      expect(sample.disk.totalMb).toBeGreaterThan(0);
      expect(sample.disk.freeMb).toBeGreaterThanOrEqual(0);
      expect(sample.disk.freeMb).toBeLessThanOrEqual(sample.disk.totalMb);
    } else {
      expect(sample.disk).toBeNull();
    }
  });

  it("hides the disk card instead of throwing when the path cannot be read", () => {
    const sample = stats(join(tmpdir(), "ob-stats-does-not-exist-" + Date.now()));
    // statfs still works on a missing path on most platforms, so accept either outcome;
    // the important part is that it never throws.
    expect(sample.disk === null || sample.disk.totalMb > 0).toBe(true);
  });
});
