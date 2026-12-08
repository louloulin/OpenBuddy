// @vitest-environment node
import { describe, expect, it } from "vitest";
import { HOST_MODULES } from "./index";
import type { HostContext } from "../module";

// Factories only build closures; nothing on the context is touched until a command runs.
const ctx = { options: { shell: {} }, settings: {}, emit: () => {}, engine: {}, update: () => {}, servedCommands: () => [] } as unknown as HostContext;

describe("host modules (20261115-md §5.3)", () => {
  it("are the §5.3 modules and no two of them define the same command", () => {
    const modules = HOST_MODULES.map((create) => create(ctx));
    expect(modules.map((m) => m.id)).toEqual(["session", "turn", "model", "providers", "approvals", "extensions", "skills", "mcp", "notifications", "artifacts", "experts", "memory", "library", "knowledge", "knowledge-library", "automation", "projects", "data", "update", "logs", "host", "files", "worktrees", "apps", "plugins", "evolution", "discover"]);
    const owner = new Map<string, string>();
    const clashes: string[] = [];
    for (const { id, commands } of modules)
      for (const key of Object.keys(commands)) {
        if (owner.has(key)) clashes.push(`${key}: ${owner.get(key)} / ${id}`);
        owner.set(key, id);
      }
    expect(clashes).toEqual([]);
    // 92 + 15 experts commands (experts module, pii W2.1–W2.3) + settings_agent_get / settings_agent_set / agent_cycle_model (model, pii W0.4/W1.6) + session_search (session, pii W1.4) + agent_tree / agent_navigate (session), agent_bash / agent_bash_abort (turn), files_search (files) — 20261116-pii W1.1–W1.3.
    expect(owner.size).toBe(339); // +2 agent_goal_get / agent_goal_save (20261206 §5.4 #8：长期目标)；+1 security_audit_verify (20261206 §5.4 #1：审计哈希链校验)；此前 336 见下：+1 knowledge_assistant (20261206 UI-3：知识页内对话)；此前 335 见下：+13 knowledge_library_* (20261206 KB-6：Obsidian 式知识库)；+14 knowledge_vault_* / knowledge_proposal_* (20261206 KB-4：资料舱 8 + 编译提案 6)；此前 308 见下：+5 knowledge_* 访问控制 (20261206 KB-3：mounts_list / mount_grant / mount_revoke / access_status / session_privacy)；此前 303 见下：+13 knowledge_* (20261206 KB-1，知识空间与知识源)；此前 290 见下：+1 office_preview_pptx (20261206 OF-4，PPTX 结构预览)、+1 office_preview_docx (20261206 OF-3，DOCX 内置预览)、+1 artifact_edit_cells (20261206 OF-2，XLSX 单元格编辑)；此前 286 见下：+1 host_stats (20261202-buddy C5-11，资源监控)；此前 285 见下：+1 plugin_draft_create (2026-12-02，插件开发者面板草稿创建)；此前 284 见下：，+1 discover 模块新增命令， +3 memory_import_prompt / memory_import_apply / memory_remember_undo (B3-8/B3-9)，+9 plugin_draft* ×5 / recommend_dismiss / discover_feed / mcp_expose_get / mcp_expose_set (20261130-buddy B2-6/B2-8/B4-4/B4-6)， +2 session_toggles_get / session_toggles_set (20261130-buddy B1-11)， +2 skills_set_preferred / skills_import_claude (20261130-buddy B1-10)，+3 mcp_import_scan / mcp_import_apply / mcp_project_list (20261130-buddy B1-9)，+4 evolution_signal_record / evolution_signals_list / memory_profile_get / memory_profile_save (20261130-buddy B3-1/B3-2)，+5 evolution_candidates_list / evolution_candidate_decide / evolution_history_list / evolution_revert / evolution_distill_run (20261130-buddy B3-4–B3-7)，+5 plugins_* / marketplace_* (20261130-buddy B1-4)， +1 默认应用安装，+1 当前应用，+2 安装状态/回滚，+3 推荐/治理，+1 应用对账 apps_reconcile、+1 从文件安装应用包 apps_install_package（替代内置应用登记，20261130-upup-dynamic），+1 启动自检 agent_self_check (2026-11-28)，+1 deck_export (2026-11-30)
    expect([owner.get("agent_tree"), owner.get("agent_navigate"), owner.get("agent_handoff"), owner.get("agent_bash"), owner.get("agent_bash_abort"), owner.get("files_search")]).toEqual(["session", "session", "session", "turn", "turn", "files"]);
  });

  it("执行后端命令（BR-3 / BR-5）是桌面原生命令，不经宿主模块注册", async () => {
    const { COMMANDS } = await import("@openbuddy/protocol/commands");
    const { COMMAND_REGISTRY } = await import("@openbuddy/protocol/command-registry");
    const hostKeys = HOST_MODULES.flatMap((create) => Object.keys(create(ctx).commands));
    const backendCommands = [
      "browser_use_backends",
      "browser_use_set_policy",
      "browser_use_profiles_list",
      "browser_use_profiles_create",
      "browser_use_profiles_rename",
      "browser_use_profiles_delete",
      "browser_use_managed_launch",
      "browser_use_managed_stop",
    ] as const;
    // 协议表里能看到这 8 条，但宿主模块一条都不注册（实现方是桌面 native）。
    expect(COMMANDS).toEqual(expect.arrayContaining([...backendCommands]));
    expect(backendCommands.filter((key) => hostKeys.includes(key))).toEqual([]);
    for (const key of backendCommands) expect(COMMAND_REGISTRY[key].origin, key).toBe("desktop");
  });

  it("host_capabilities reports what the host serves plus what the embedding app serves", async () => {
    const { COMMANDS } = await import("@openbuddy/protocol/commands");
    const { EVENTS } = await import("@openbuddy/protocol/events");
    const hostKeys = HOST_MODULES.flatMap((create) => Object.keys(create(ctx).commands));
    const capabilities = async (options: Record<string, unknown>) => {
      const c = { ...ctx, options: { shell: {}, ...options }, servedCommands: () => hostKeys } as unknown as HostContext;
      const host = HOST_MODULES.map((create) => create(c)).find((m) => m.id === "host")!;
      return (await host.commands.host_capabilities({})) as { protocolVersion: number; platform: string; commands: string[]; events: string[]; features: string[] };
    };
    const bare = await capabilities({});
    expect(bare.protocolVersion).toBe(1);
    expect(bare.platform).toBe("unknown");
    expect(bare.commands).toEqual(COMMANDS.filter((c) => hostKeys.includes(c)));
    expect(bare.commands).toContain("host_capabilities");
    expect(bare.commands).not.toContain("dialog_open");
    expect(bare.events).toEqual(EVENTS.filter((e) => e.startsWith("agent://")));
    expect(bare.features).toEqual([]);
    const desktop = await capabilities({ platform: { kind: "desktop", commands: ["dialog_open"], events: ["window://resized"] } });
    expect(desktop.platform).toBe("desktop");
    expect(desktop.commands).toContain("dialog_open");
    expect(desktop.events).toContain("window://resized");
    expect(desktop.events).not.toContain("app://focus-session");
  });
});
