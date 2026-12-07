/**
 * 知识访问控制（20261206 KB-3）。
 *
 * 三条硬规则：默认拒绝 + 显式挂载、读写分级、无痕会话零访问；外加 owner / tool 双平面。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeAccess, KNOWLEDGE_SPACE_MOUNT_ID } from "../src/knowledge/access";

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ob-kb3-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const access = () => new KnowledgeAccess(dir);

describe("知识访问控制", () => {
  it("内置笔记空间自动挂载：owner 可读可写", () => {
    const a = access();
    const mount = a.get(KNOWLEDGE_SPACE_MOUNT_ID);
    expect(mount).toBeTruthy();
    expect(mount?.owner.read).toBe(true);
    expect(mount?.owner.write).toBe(true);
    expect(a.authorize({ plane: "owner", action: "read" }).allowed).toBe(true);
    expect(a.authorize({ plane: "owner", action: "write" }).allowed).toBe(true);
  });

  it("tool 平面默认无权（默认拒绝 + 显式授权）", () => {
    const a = access();
    const decision = a.authorize({ plane: "tool", action: "read" });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("knowledge_read_not_granted");
  });

  it("未挂载的文件夹一律拒绝", () => {
    const a = access();
    const decision = a.authorize({ plane: "owner", action: "read", target: "/tmp/never-mounted" });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("knowledge_not_mounted");
  });

  it("挂载文件夹后 owner 可用、tool 仍无权", () => {
    const a = access();
    const folder = join(dir, "notes");
    const mount = a.mountFolder(folder, "notes")!;
    expect(mount.owner.read).toBe(true);
    expect(mount.tool.read).toBe(false);
    expect(a.authorize({ plane: "owner", action: "read", target: folder }).allowed).toBe(true);
    expect(a.authorize({ plane: "tool", action: "read", target: folder }).allowed).toBe(false);
  });

  it("显式提升 tool 平面只读后可读，但写仍被拒（读写分级）", () => {
    const a = access();
    const folder = join(dir, "notes");
    const mount = a.mountFolder(folder, "notes")!;
    a.grant(mount.id, "tool", { read: true });
    expect(a.authorize({ plane: "tool", action: "read", target: mount.id }).allowed).toBe(true);
    const write = a.authorize({ plane: "tool", action: "write", target: mount.id });
    expect(write.allowed).toBe(false);
    expect(write.reason).toBe("knowledge_write_not_granted");
  });

  it("写蕴含读", () => {
    const a = access();
    const folder = join(dir, "notes");
    const mount = a.mountFolder(folder, "notes")!;
    a.grant(mount.id, "tool", { write: true });
    expect(a.authorize({ plane: "tool", action: "read", target: mount.id }).allowed).toBe(true);
    expect(a.authorize({ plane: "tool", action: "write", target: mount.id }).allowed).toBe(true);
  });

  it("撤销挂载后立刻拒绝", () => {
    const a = access();
    const folder = join(dir, "notes");
    const mount = a.mountFolder(folder, "notes")!;
    expect(a.unmount(mount.id)).toBe(true);
    expect(a.authorize({ plane: "owner", action: "read", target: mount.id }).allowed).toBe(false);
    expect(a.unmount(mount.id)).toBe(false);
  });

  it("内置笔记空间不可撤销", () => {
    const a = access();
    expect(a.isProtected(KNOWLEDGE_SPACE_MOUNT_ID)).toBe(true);
    expect(a.unmount(KNOWLEDGE_SPACE_MOUNT_ID)).toBe(false);
    expect(a.get(KNOWLEDGE_SPACE_MOUNT_ID)).toBeTruthy();
  });

  it("撤销的文件夹不会被启动恢复逻辑复活（auto 挂载跳过）", () => {
    const folder = join(dir, "notes");
    const mount = access().mountFolder(folder, "notes")!;
    access().unmount(mount.id);
    // 模拟应用重启：新实例只做 auto 恢复。
    const reopened = new KnowledgeAccess(dir);
    expect(reopened.mountFolder(folder, "notes", { auto: true })).toBeUndefined();
    expect(reopened.authorize({ plane: "owner", action: "read", target: folder }).allowed).toBe(false);
    // 显式添加（用户主动）清除撤销记录。
    const explicit = reopened.mountFolder(folder, "notes");
    expect(explicit).toBeTruthy();
    expect(reopened.authorize({ plane: "owner", action: "read", target: folder }).allowed).toBe(true);
  });

  it("无痕会话对任何挂载零访问（owner 也不例外）", () => {
    const a = access();
    a.setSessionIncognito("s1", true);
    const decision = a.authorize({ plane: "owner", action: "read", sessionId: "s1" });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("incognito_session_has_no_knowledge_access");
    expect(a.authorize({ plane: "owner", action: "read", sessionId: "s2" }).allowed).toBe(true);
  });

  it("取消无痕后恢复访问", () => {
    const a = access();
    a.setSessionIncognito("s1", true);
    a.setSessionIncognito("s1", false);
    expect(a.authorize({ plane: "owner", action: "read", sessionId: "s1" }).allowed).toBe(true);
  });

  it("授权持久化：重建后仍在", () => {
    const folder = join(dir, "notes");
    const mount = access().mountFolder(folder, "notes")!;
    access().grant(mount.id, "tool", { read: true });
    const reopened = new KnowledgeAccess(dir);
    expect(reopened.authorize({ plane: "tool", action: "read", target: mount.id }).allowed).toBe(true);
  });

  it("状态文件损坏时按空状态重来（不崩、不放行）", () => {
    const a = access();
    a.mountFolder(join(dir, "notes"), "notes");
    writeFileSync(join(dir, "knowledge-access.json"), "{ broken", "utf8");
    const reopened = new KnowledgeAccess(dir);
    // 损坏 → 授权丢失 → 一律拒绝（fail closed），并把状态文件重写成合法内容。
    expect(reopened.list().some((m) => m.kind === "folder")).toBe(false);
    expect(reopened.authorize({ plane: "owner", action: "read", target: join(dir, "notes") }).allowed).toBe(false);
    expect(readFileSync(join(dir, "knowledge-access.json"), "utf8")).not.toContain("broken");
  });
});
