// @vitest-environment node
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { knowledgeModule } from "./knowledge";
import { KnowledgeToolService } from "@openbuddy/services/knowledge/tool";
import type { HostContext } from "../module";

let dir = "";
let ctx: HostContext;

const host = () => knowledgeModule(ctx);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ob-knowledge-host-"));
  ctx = { options: { shell: {} }, settings: { dir }, emit: () => {}, engine: {}, update: () => {}, servedCommands: () => [] } as unknown as HostContext;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("knowledge 宿主模块（20261206 KB-1）", () => {
  it("写一条笔记 → 落盘为真实 .md → 能列出来", async () => {
    const commands = host().commands;
    const meta = (await commands.knowledge_note_write({
      id: "view-600519",
      title: "贵州茅台三季报点评",
      kind: "view",
      body: "## 结论\n\n维持买入。",
      ticker: "600519.SH",
      stance: "bullish",
      asOf: "2026-10-30",
      tags: ["白酒"],
      entities: [{ kind: "instrument", id: "600519.SH" }],
      links: [{ kind: "supports", to: "report-1" }],
      source: { title: "三季报", page: 12 },
    })) as { id: string; kind: string; title: string };
    expect(meta.id).toBe("view-600519");
    expect(meta.kind).toBe("view");

    const list = (await commands.knowledge_notes_list({})) as Array<{ id: string; title: string }>;
    expect(list.map((n) => n.id)).toEqual(["view-600519"]);

    const note = (await commands.knowledge_note_read({ id: "view-600519" })) as { body: string; source?: { page?: number } };
    expect(note.body).toContain("维持买入。");
    expect(note.source?.page).toBe(12);
  });

  it("统计与索引重建", async () => {
    const commands = host().commands;
    await commands.knowledge_note_write({ id: "a", title: "A", kind: "instrument", body: "x" });
    await commands.knowledge_note_write({ id: "b", title: "B", kind: "view", body: "y", source: { title: "研报" } });
    const stats = (await commands.knowledge_stats({})) as { notes: number; unsourcedRatio: number };
    expect(stats.notes).toBe(2);
    expect(stats.unsourcedRatio).toBeCloseTo(0.5);
    const rebuilt = (await commands.knowledge_index_rebuild({})) as { notes: number; builtAt: string };
    expect(rebuilt.notes).toBe(2);
    expect(typeof rebuilt.builtAt).toBe("string");
  });

  it("检索笔记命中标题与正文（KB-2 块级命中）", async () => {
    const commands = host().commands;
    await commands.knowledge_note_write({ id: "n1", title: "白酒周报", kind: "report", body: "动销平稳" });
    const result = (await commands.knowledge_search({ query: "动销" })) as {
      hits: Array<{ noteId: string; snippet: string }>;
      mode: string;
    };
    expect(result.mode).toBe("fts");
    expect(result.hits.map((h) => h.noteId)).toEqual(["n1"]);
    expect(result.hits[0].snippet).toContain("动销");
  });

  it("检索支持标的 / 多空方向 / 章节过滤（KB-2）", async () => {
    const commands = host().commands;
    await commands.knowledge_note_write({
      id: "bull",
      title: "看多",
      kind: "view",
      body: "## 渠道\n\n渠道库存下降。",
      ticker: "600519.SH",
      stance: "bullish",
    });
    await commands.knowledge_note_write({
      id: "bear",
      title: "看空",
      kind: "view",
      body: "## 风险\n\n渠道库存下降。",
      ticker: "601088.SH",
      stance: "bearish",
    });
    const byTicker = (await commands.knowledge_search({ query: "渠道库存", tickers: ["600519.SH"] })) as {
      hits: Array<{ noteId: string }>;
    };
    expect(byTicker.hits.map((h) => h.noteId)).toEqual(["bull"]);
    const byStance = (await commands.knowledge_search({ query: "渠道库存", stances: ["bearish"] })) as {
      hits: Array<{ noteId: string; section: string }>;
    };
    expect(byStance.hits.map((h) => h.noteId)).toEqual(["bear"]);
    expect(byStance.hits[0].section).toBe("risk");
    const bySection = (await commands.knowledge_search({ query: "渠道库存", sections: ["channel"] })) as {
      hits: Array<{ noteId: string }>;
    };
    expect(bySection.hits.map((h) => h.noteId)).toEqual(["bull"]);
  });

  it("知识源：添加本地文件夹 → 可搜索 → 移除", async () => {
    const commands = host().commands;
    const folder = join(dir, "notes");
    mkdirSync(folder);
    writeFileSync(join(folder, "a.md"), "# 白酒周报\n\n动销平稳");
    // 路径会被规范化（/var → /private/var），id 与 library.json 一致。
    const canonical = realpathSync(folder);
    const source = (await commands.knowledge_sources_add({ path: folder })) as { id: string; path: string };
    expect(source.path).toBe(canonical);

    const sources = (await commands.knowledge_sources_list({})) as Array<{ id: string; label: string }>;
    expect(sources.map((s) => s.id)).toContain(canonical);

    const hits = (await commands.knowledge_sources_search({ query: "动销" })) as Array<{ title: string }>;
    expect(hits.map((h) => h.title)).toEqual(["a"]);

    expect(await commands.knowledge_sources_remove({ id: canonical })).toBe(true);
    expect((await commands.knowledge_sources_list({})) as Array<{ id: string }>).toEqual([]);
  });

  it("添加非文件夹被拒", async () => {
    const commands = host().commands;
    const file = join(dir, "a.md");
    writeFileSync(file, "x");
    expect(() => commands.knowledge_sources_add({ path: file })).toThrow(/knowledge_source_not_a_folder/);
  });

  it("反向链接", async () => {
    const commands = host().commands;
    await commands.knowledge_note_write({ id: "target", title: "T", kind: "report", body: "x" });
    await commands.knowledge_note_write({ id: "src", title: "S", kind: "view", body: "y", links: [{ kind: "refutes", to: "target" }] });
    expect(await commands.knowledge_note_backlinks({ id: "target" })).toEqual(["src"]);
  });
});

describe("知识访问控制（20261206 KB-3）", () => {
  it("内置空间对 owner 平面可读可写，挂载列表里能看到", async () => {
    const commands = host().commands;
    const mounts = (await commands.knowledge_mounts_list({})) as Array<{ id: string; owner: { read: boolean } }>;
    expect(mounts.some((m) => m.id === "space")).toBe(true);
    expect((await commands.knowledge_notes_list({})) as unknown[]).toHaveLength(0);
  });

  it("tool 平面默认无权，显式授权后可读、但写仍被拒", async () => {
    const commands = host().commands;
    const status = (await commands.knowledge_access_status({})) as {
      mounts: Array<{ id: string; tool: Record<string, { allowed: boolean; reason: string }> }>;
    };
    const space = status.mounts.find((m) => m.id === "space")!;
    expect(space.tool.read.allowed).toBe(false);
    expect(space.tool.write.allowed).toBe(false);

    const granted = (await commands.knowledge_mount_grant({ id: "space", plane: "tool", read: true })) as {
      tool: { read: boolean; write: boolean };
    };
    expect(granted.tool.read).toBe(true);
    expect(granted.tool.write).toBe(false);

    const after = (await commands.knowledge_access_status({})) as {
      mounts: Array<{ id: string; tool: Record<string, { allowed: boolean }> }>;
    };
    expect(after.mounts.find((m) => m.id === "space")!.tool.read.allowed).toBe(true);
    expect(after.mounts.find((m) => m.id === "space")!.tool.write.allowed).toBe(false);
  });

  it("内置笔记空间受保护，不可撤销", () => {
    const commands = host().commands;
    expect(() => commands.knowledge_mount_revoke({ id: "space" })).toThrow(/knowledge_mount_protected/);
    expect(() => commands.knowledge_mount_revoke({ id: "nope" })).toThrow(/knowledge_mount_not_found/);
  });

  it("撤销文件夹挂载后该源检索被拒，重新添加后恢复", async () => {
    const commands = host().commands;
    const folder = join(dir, "notes");
    mkdirSync(folder);
    writeFileSync(join(folder, "a.md"), "# 白酒周报\n\n动销平稳");
    const canonical = realpathSync(folder);
    await commands.knowledge_sources_add({ path: folder });
    expect(((await commands.knowledge_sources_search({ query: "动销" })) as unknown[]).length).toBe(1);

    expect(commands.knowledge_mount_revoke({ id: `folder:${canonical}` })).toBe(true);
    // 检索被拒（不是静默空结果）；async 处理器以 rejected promise 形式报错。
    await expect(commands.knowledge_sources_search({ query: "动销" })).rejects.toThrow(/knowledge_access_denied/);
    // 但管理列表仍可见，用户能把它加回来。
    expect(((await commands.knowledge_sources_list({})) as unknown[]).length).toBe(1);
    // 恢复：显式重新添加清除撤销记录。
    await commands.knowledge_sources_add({ path: folder });
    expect(((await commands.knowledge_sources_search({ query: "动销" })) as unknown[]).length).toBe(1);
  });

  it("无痕会话对知识零访问（连 owner 平面也拒）", async () => {
    const commands = host().commands;
    commands.knowledge_session_privacy({ sessionId: "s-incognito", incognito: true });
    expect(() => commands.knowledge_notes_list({ sessionId: "s-incognito" })).toThrow(
      /incognito_session_has_no_knowledge_access/,
    );
    // 其它会话不受影响。
    expect(commands.knowledge_notes_list({ sessionId: "s-other" }) as unknown[]).toHaveLength(0);
    commands.knowledge_session_privacy({ sessionId: "s-incognito", incognito: false });
    expect(commands.knowledge_notes_list({ sessionId: "s-incognito" }) as unknown[]).toHaveLength(0);
  });

  it("未知挂载项授权被拒", async () => {
    const commands = host().commands;
    expect(() => commands.knowledge_mount_grant({ id: "nope", plane: "tool", read: true })).toThrow(
      /knowledge_mount_not_found/,
    );
  });
});

describe("资料舱与编译提案（20261206 KB-4）", () => {
  const proposalDraft = (over: Record<string, unknown> = {}) => ({
    id: "view-600519",
    title: "贵州茅台：渠道库存回落",
    kind: "view",
    body: "## 渠道\n\n渠道库存降至 1.5 个月。",
    ticker: "600519.SH",
    stance: "bullish",
    asOf: "2026-12-01",
    tags: ["白酒"],
    entities: [{ kind: "instrument", id: "600519.SH" }],
    links: [],
    source: { title: "渠道调研", page: 12 },
    ...over,
  });

  it("导入文本资料：可列表 / 读原文 / 统计", async () => {
    const commands = host().commands;
    const imported = (await commands.knowledge_vault_import({
      title: "茅台年报",
      content: "渠道库存降至 1.5 个月。",
    })) as { source: { id: string }; created: boolean; version: number };
    expect(imported.created).toBe(true);
    expect(imported.version).toBe(1);

    const list = (await commands.knowledge_vault_list({})) as Array<{ id: string; title: string; untrusted: boolean }>;
    expect(list.map((s) => s.title)).toEqual(["茅台年报"]);
    expect(list[0].untrusted).toBe(true);

    const read = (await commands.knowledge_vault_read({ id: imported.source.id })) as { content: string; version: number };
    expect(read.content).toContain("渠道库存");
    expect(read.version).toBe(1);

    const stats = (await commands.knowledge_vault_stats({})) as { sources: number; versions: number; pendingProposals: number; unsourcedRatio: number };
    expect(stats.sources).toBe(1);
    expect(stats.versions).toBe(1);
    expect(stats.pendingProposals).toBe(0);
    expect(stats.unsourcedRatio).toBe(0);
  });

  it("导入文件 → 修改后刷新产生 v2，diff 能看到变化", async () => {
    const commands = host().commands;
    const file = join(dir, "report.md");
    writeFileSync(file, "# 研报\n\n渠道库存 2.0 个月。");
    const first = (await commands.knowledge_vault_import({ path: file })) as { source: { id: string; origin: { kind: string } }; version: number };
    expect(first.version).toBe(1);
    expect(first.source.origin.kind).toBe("file");

    writeFileSync(file, "# 研报\n\n渠道库存 1.5 个月。");
    const refreshed = (await commands.knowledge_vault_refresh({ id: first.source.id })) as { version: number; created: boolean };
    expect(refreshed.created).toBe(true);
    expect(refreshed.version).toBe(2);

    const { diff } = (await commands.knowledge_vault_diff({ id: first.source.id })) as { diff: string };
    expect(diff).toContain("-渠道库存 2.0 个月。");
    expect(diff).toContain("+渠道库存 1.5 个月。");

    // 内容没变再刷新：不制造空版本。
    const same = (await commands.knowledge_vault_refresh({ id: first.source.id })) as { created: boolean; version: number };
    expect(same.created).toBe(false);
    expect(same.version).toBe(2);
  });

  it("提案创建不写笔记；批准后才落盘并带来源页码", async () => {
    const commands = host().commands;
    const vault = (await commands.knowledge_vault_import({ title: "渠道调研", content: "渠道库存降至 1.5 个月。" })) as {
      source: { id: string; latestVersion: number };
    };
    const proposal = (await commands.knowledge_proposal_create({
      draft: proposalDraft(),
      sourceId: vault.source.id,
      sourceVersion: vault.source.latestVersion,
    })) as { id: string; status: string };

    // 批准前：笔记空间为空。
    expect((await commands.knowledge_notes_list({})) as unknown[]).toHaveLength(0);
    const preview = (await commands.knowledge_proposal_preview({ id: proposal.id })) as {
      noteId: string;
      exists: boolean;
      content: string;
      sourceExcerpt?: string;
    };
    expect(preview.exists).toBe(false);
    expect(preview.content).toContain('"page":12');
    expect(preview.sourceExcerpt).toContain("渠道库存");

    const approved = (await commands.knowledge_proposal_approve({ id: proposal.id })) as { status: string; noteId: string };
    expect(approved.status).toBe("approved");
    expect(approved.noteId).toBe("view-600519");

    const notes = (await commands.knowledge_notes_list({})) as Array<{ id: string; source?: { page?: number } }>;
    expect(notes.map((n) => n.id)).toEqual(["view-600519"]);
    expect(notes[0].source?.page).toBe(12);
    const stats = (await commands.knowledge_vault_stats({})) as { approvedProposals: number; unsourcedRatio: number };
    expect(stats.approvedProposals).toBe(1);
    expect(stats.unsourcedRatio).toBe(0);
  });

  it("缺来源的提案被拒；拒绝提案不写笔记", async () => {
    const commands = host().commands;
    expect(() =>
      commands.knowledge_proposal_create({ draft: proposalDraft({ source: { title: "研报" } }) }),
    ).toThrow(/knowledge_proposal_missing_source/);

    const readable = (await commands.knowledge_proposal_create({ draft: proposalDraft() })) as { id: string };
    const rejected = (await commands.knowledge_proposal_reject({ id: readable.id, note: "证据不足" })) as { status: string };
    expect(rejected.status).toBe("rejected");
    expect((await commands.knowledge_notes_list({})) as unknown[]).toHaveLength(0);
    expect((await commands.knowledge_proposals_list({ status: "rejected" })) as unknown[]).toHaveLength(1);
  });

  it("同名笔记存在时批准默认拒绝，显式覆盖才写入", async () => {
    const commands = host().commands;
    await commands.knowledge_note_write({ id: "view-600519", title: "旧笔记", kind: "view", body: "旧内容" });
    const proposal = (await commands.knowledge_proposal_create({ draft: proposalDraft() })) as { id: string };
    expect(() => commands.knowledge_proposal_approve({ id: proposal.id })).toThrow(/knowledge_proposal_note_exists/);
    // 未覆盖：旧内容保留，提案仍是 pending。
    const before = (await commands.knowledge_note_read({ id: "view-600519" })) as { body: string };
    expect(before.body).toContain("旧内容");
    const pending = (await commands.knowledge_proposals_list({ status: "pending" })) as unknown[];
    expect(pending).toHaveLength(1);

    const approved = (await commands.knowledge_proposal_approve({ id: proposal.id, overwrite: true })) as { status: string };
    expect(approved.status).toBe("approved");
    const after = (await commands.knowledge_note_read({ id: "view-600519" })) as { body: string };
    expect(after.body).toContain("渠道库存降至 1.5 个月");
  });

  it("KB-5：编辑提案基于的笔记被改动后批准被拒（stale），预览同步标记", async () => {
    const commands = host().commands;
    await commands.knowledge_mount_grant({ id: "space", plane: "tool", read: true, write: true });
    await commands.knowledge_note_write({
      id: "view-edit",
      title: "可编辑笔记",
      kind: "view",
      body: "## 渠道\n\n渠道库存 2.0 个月。",
      source: { title: "渠道调研", page: 3 },
    });
    // 真实模型工具服务生成编辑提案（带 baseHash）。
    const tool = new KnowledgeToolService(ctx.settings);
    const result = await tool.execute(
      { action: "edit", noteId: "view-edit", find: "2.0 个月", replace: "1.5 个月" },
      { sessionId: "s-edit" },
    );
    expect(result.isError).toBeFalsy();
    const proposalId = result.details.proposalId!;

    // 外部（用户手改）改掉笔记 → baseHash 失配。
    await commands.knowledge_note_write({
      id: "view-edit",
      title: "可编辑笔记",
      kind: "view",
      body: "## 渠道\n\n渠道库存 3.0 个月。",
      source: { title: "渠道调研", page: 3 },
    });
    const preview = (await commands.knowledge_proposal_preview({ id: proposalId })) as { stale?: boolean };
    expect(preview.stale).toBe(true);
    expect(() => commands.knowledge_proposal_approve({ id: proposalId })).toThrow(/knowledge_proposal_stale/);
    expect(((await commands.knowledge_note_read({ id: "view-edit" })) as { body: string }).body).toContain("3.0 个月");
  });

  it("资料舱与提案也受 KB-3 访问闸门约束（无痕零访问）", async () => {
    const commands = host().commands;
    await commands.knowledge_vault_import({ title: "T", content: "x" });
    commands.knowledge_session_privacy({ sessionId: "kb4-incognito", incognito: true });
    expect(() => commands.knowledge_vault_list({ sessionId: "kb4-incognito" })).toThrow(
      /incognito_session_has_no_knowledge_access/,
    );
    expect(() => commands.knowledge_proposals_list({ sessionId: "kb4-incognito" })).toThrow(
      /incognito_session_has_no_knowledge_access/,
    );
  });
});
