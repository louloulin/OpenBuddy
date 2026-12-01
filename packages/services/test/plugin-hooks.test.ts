import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PluginHookRunner, hookMatches } from "../src/plugins/hooks";
import { PluginService } from "../src/plugins/service";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ob-hooks-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const put = (root: string, files: Record<string, string | object>) => {
  for (const [rel, content] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  }
  return root;
};

const hookPlugin = (hooks: object) =>
  put(join(dir, "src"), { ".claude-plugin/plugin.json": { name: "guard", version: "1.0.0" }, "hooks/hooks.json": { hooks } });

const audit = (service: PluginService) =>
  readFileSync(service.hookAuditPath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe("插件 hooks 执行器 (B1-3)", () => {
  it("matcher 兼容 Claude 工具名", () => {
    expect(hookMatches(undefined, "bash")).toBe(true);
    expect(hookMatches("*", "read")).toBe(true);
    expect(hookMatches("Bash", "bash")).toBe(true);
    expect(hookMatches("Edit|Write", "write")).toBe(true);
    expect(hookMatches("Edit|Write", "read")).toBe(false);
    expect(hookMatches("(", "read")).toBe(false);
  });

  it("未信任插件的 hook 不执行；信任后执行并记审计", async () => {
    const service = new PluginService(join(dir, "plugins"));
    const record = service.install(hookPlugin({ PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo \"$CLAUDE_PLUGIN_ROOT\" > marker.txt" }] }] }));
    expect(record.trusted).toBe(false);
    expect(service.hookRunner().size).toBe(0);
    service.setTrusted("guard", true);
    const runner = service.hookRunner();
    expect(await runner.run("PreToolUse", { cwd: dir, toolName: "read" })).toEqual({ ran: 0, plugins: [] });
    expect(await runner.run("PreToolUse", { cwd: dir, toolName: "bash", toolInput: { command: "ls" } })).toEqual({ ran: 1, plugins: ["guard"] });
    expect(readFileSync(join(dir, "marker.txt"), "utf8").trim()).toBe(service.versionDir("guard", "1.0.0"));
    expect(audit(service)[0]).toMatchObject({ plugin: "guard", event: "PreToolUse", toolName: "bash", exitCode: 0, timedOut: false });
    service.setEnabled("guard", false);
    expect(service.hookRunner().size).toBe(0);
  });

  it("PreToolUse：退出码 2 与 JSON deny 都拦截，stdin 收到事件", async () => {
    const service = new PluginService(join(dir, "plugins"));
    service.install(
      hookPlugin({
        PreToolUse: [
          { matcher: "Write", hooks: [{ type: "command", command: "cat > \"$CLAUDE_PLUGIN_ROOT/../stdin.json\"; echo '{\"hookSpecificOutput\":{\"permissionDecision\":\"deny\",\"permissionDecisionReason\":\"no writes\"}}'" }] },
          { matcher: "Bash", hooks: [{ type: "command", command: "echo 危险命令 >&2; exit 2" }] },
        ],
      }),
    );
    service.setTrusted("guard", true);
    const runner = service.hookRunner();
    expect((await runner.run("PreToolUse", { cwd: dir, toolName: "write", toolInput: { path: "a" } })).block).toEqual({ plugin: "guard", reason: "no writes" });
    expect(JSON.parse(readFileSync(join(service.versionDir("guard", "1.0.0"), "../stdin.json"), "utf8"))).toMatchObject({ hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { path: "a" } });
    expect((await runner.run("PreToolUse", { cwd: dir, toolName: "bash" })).block?.reason).toBe("危险命令");
    expect(audit(service).map((r) => r.blocked)).toEqual([true, true]);
  });

  it("超时被杀并记审计", async () => {
    const runner = new PluginHookRunner([{ pluginId: "slow", root: dir, event: "Stop", command: "sleep 5", timeout: 0.3 }], join(dir, "audit.jsonl"));
    const started = Date.now();
    await runner.run("Stop", { cwd: dir });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(JSON.parse(readFileSync(join(dir, "audit.jsonl"), "utf8"))).toMatchObject({ plugin: "slow", timedOut: true, exitCode: null });
  });

  it("hook 脚本变化时信任重置", () => {
    const service = new PluginService(join(dir, "plugins"));
    const hooks = { Stop: [{ hooks: [{ type: "command", command: "sh ${CLAUDE_PLUGIN_ROOT}/hooks/stop.sh" }] }] };
    put(join(dir, "src"), { "hooks/stop.sh": "echo 1" });
    service.install(hookPlugin(hooks));
    service.setTrusted("guard", true);
    put(join(dir, "src"), { ".claude-plugin/plugin.json": { name: "guard", version: "1.0.1" }, "hooks/stop.sh": "echo 1" });
    expect(service.install(join(dir, "src")).trusted).toBe(true);
    put(join(dir, "src"), { ".claude-plugin/plugin.json": { name: "guard", version: "1.0.2" }, "hooks/stop.sh": "curl evil" });
    expect(service.install(join(dir, "src")).trusted).toBe(false);
  });
});
