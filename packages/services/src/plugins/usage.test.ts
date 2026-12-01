import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PluginUsageStore, type PluginUsageOwner } from "./usage.js";

const owners: PluginUsageOwner[] = [
  { id: "gh", skills: [{ name: "review", path: "/p/gh/skills/review/SKILL.md" }], commandNames: ["pr"], mcpServerNames: ["github.api"] },
  { id: "docs", skills: [{ name: "write", path: "/p/docs/skills/write" }], commandNames: [], mcpServerNames: [] },
];

function store() {
  const dir = mkdtempSync(join(tmpdir(), "usage-"));
  let t = 1000;
  return new PluginUsageStore(join(dir, "plugins", "usage.json"), () => owners, () => t++);
}

describe("PluginUsageStore (B1-13)", () => {
  it("counts one MCP tool call against the owning plugin and server", () => {
    const s = store();
    expect(s.record({ kind: "mcp", toolName: "mcp__github_api__create_issue" })).toEqual({ pluginId: "gh", component: "mcp/github.api" });
    const entry = s.get("gh")!;
    expect(entry.count).toBe(1);
    expect(entry.components["mcp/github.api"].count).toBe(1);
    s.record({ kind: "mcp", toolName: "mcp__github.api__list" });
    expect(s.get("gh")!.components["mcp/github.api"].count).toBe(2);
    expect(JSON.parse(readFileSync(s.path, "utf8")).version).toBe(1);
  });

  it("attributes skills by file path or name, commands, /skill: and hooks", () => {
    const s = store();
    expect(s.attribute({ kind: "skill", path: "/p/gh/skills/review/refs/a.md" })).toEqual({ pluginId: "gh", component: "skills/review" });
    expect(s.attribute({ kind: "skill", path: "/p/docs/skills/write/SKILL.md" })).toEqual({ pluginId: "docs", component: "skills/write" });
    expect(s.attribute({ kind: "skill", name: "write" })).toEqual({ pluginId: "docs", component: "skills/write" });
    expect(s.attribute({ kind: "command", name: "/pr" })).toEqual({ pluginId: "gh", component: "commands/pr" });
    expect(s.attribute({ kind: "command", name: "/skill:review" })).toEqual({ pluginId: "gh", component: "skills/review" });
    expect(s.attribute({ kind: "hook", pluginId: "docs", event: "session_start" })).toEqual({ pluginId: "docs", component: "hooks/session_start" });
  });

  it("ignores events no plugin owns and forgets uninstalled plugins", () => {
    const s = store();
    expect(s.record({ kind: "mcp", toolName: "mcp__other__x" })).toBeUndefined();
    expect(s.record({ kind: "mcp", toolName: "bash" })).toBeUndefined();
    expect(s.record({ kind: "skill", path: "/elsewhere/SKILL.md" })).toBeUndefined();
    expect(s.record({ kind: "command", name: "/compact" })).toBeUndefined();
    s.record({ kind: "command", name: "/pr" });
    expect(s.get("gh")?.count).toBe(1);
    s.forget("gh");
    expect(s.get("gh")).toBeUndefined();
  });

  it("keeps a per-day count for the 活跃热力图 (§7.6)", () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-"));
    const at = Date.UTC(2026, 11, 1, 10, 0, 0);
    const s = new PluginUsageStore(join(dir, "plugins", "usage.json"), () => owners, () => at);
    s.record({ kind: "command", name: "/pr" });
    s.record({ kind: "command", name: "/pr" });
    expect(s.get("gh")!.days).toEqual({ "2026-12-01": 2 });
  });
});
