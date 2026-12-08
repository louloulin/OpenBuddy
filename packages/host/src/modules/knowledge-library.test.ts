// @vitest-environment node
/**
 * Obsidian 式知识库宿主命令（20261206 KB-6）。
 *
 * 覆盖：选库 → 挂载（KB-3）→ 读写 / 冲突 / 反链 / 检索 / 旧库导入，以及无痕零访问。
 */
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { knowledgeLibraryModule } from "./knowledge-library";
import { knowledgeModule } from "./knowledge";
import type { HostContext } from "../module";

let dir = "";
let vault = "";
let ctx: HostContext;

const host = () => knowledgeLibraryModule(ctx);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ob-kb6-host-"));
  vault = mkdtempSync(join(tmpdir(), "ob-kb6-vault-"));
  ctx = {
    options: { shell: {} },
    settings: { dir },
    emit: () => {},
    engine: {},
    update: () => {},
    servedCommands: () => [],
  } as unknown as HostContext;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(vault, { recursive: true, force: true });
});

const write = (rel: string, content: string) => writeFileSync(join(vault, rel), content, "utf8");

describe("knowledge-library 宿主模块（20261206 KB-6）", () => {
  it("未选库时状态为空；选库后能读到目录并自动挂载", async () => {
    const commands = host().commands;
    const before = (await commands.knowledge_library_status({})) as { exists: boolean };
    expect(before.exists).toBe(false);

    write("茅台.md", "# 贵州茅台\n\n渠道库存低。");
    const status = (await commands.knowledge_library_set_root({ path: vault })) as {
      exists: boolean;
      notes: number;
      mounted?: string;
    };
    expect(status.exists).toBe(true);
    expect(status.notes).toBe(1);
    // 选中的目录自动成为 owner 可读写的挂载（KB-3）。
    expect(status.mounted).toBeTruthy();
  });

  it("写 / 读 / 新建 / 删除 / 移动都落在用户目录里", async () => {
    const commands = host().commands;
    await commands.knowledge_library_set_root({ path: vault });

    const written = (await commands.knowledge_library_write({
      path: "研报/茅台.md",
      content: "# 茅台\n\n渠道库存降至 1.5 个月。",
    })) as { path: string };
    expect(written.path).toBe("研报/茅台");
    expect(existsSync(join(vault, "研报", "茅台.md"))).toBe(true);

    const doc = (await commands.knowledge_library_read({ path: "研报/茅台" })) as {
      title: string;
      body: string;
    };
    expect(doc.title).toBe("茅台");
    expect(doc.body).toContain("渠道库存");

    await commands.knowledge_library_create({ path: "渠道.md", content: "# 渠道\n" });
    expect(existsSync(join(vault, "渠道.md"))).toBe(true);
    await commands.knowledge_library_move({ from: "渠道.md", to: "归档/渠道.md" });
    expect(existsSync(join(vault, "归档", "渠道.md"))).toBe(true);
    await commands.knowledge_library_remove({ path: "归档/渠道.md" });
    expect(existsSync(join(vault, "归档", "渠道.md"))).toBe(false);
  });

  it("外部改动后带旧哈希写会返回冲突，不覆盖磁盘", async () => {
    const commands = host().commands;
    await commands.knowledge_library_set_root({ path: vault });
    write("a.md", "# A\n\n原始");
    const doc = (await commands.knowledge_library_read({ path: "a.md" })) as { hash: string };
    write("a.md", "# A\n\n外部改过了");
    const result = (await commands.knowledge_library_write({
      path: "a.md",
      content: "# A\n\n我的版本",
      expectedHash: doc.hash,
    })) as { conflict?: { actualHash: string } };
    expect(result.conflict).toBeTruthy();
    expect(readFileSync(join(vault, "a.md"), "utf8")).toContain("外部改过了");
  });

  it("反链与出链走 [[wikilink]]", async () => {
    const commands = host().commands;
    await commands.knowledge_library_set_root({ path: vault });
    write("茅台.md", "# 茅台\n\n见 [[渠道纪要]]。");
    write("渠道纪要.md", "# 渠道纪要\n\n库存 1.5 个月。");

    const backlinks = (await commands.knowledge_library_backlinks({ path: "渠道纪要" })) as Array<{ from: string }>;
    expect(backlinks.map((b) => b.from)).toEqual(["茅台"]);
    const outgoing = (await commands.knowledge_library_outgoing({ path: "茅台" })) as Array<{ resolved?: string }>;
    expect(outgoing[0].resolved).toBe("渠道纪要");
  });

  it("库内检索能命中正文", async () => {
    const commands = host().commands;
    await commands.knowledge_library_set_root({ path: vault });
    write("茅台.md", "# 茅台\n\n渠道库存降至 1.5 个月。");
    const hits = (await commands.knowledge_library_search({ query: "渠道库存" })) as Array<{ path: string }>;
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].path).toBe("茅台");
  });

  it("旧隐藏库导入到库内子目录", async () => {
    const legacy = knowledgeModule(ctx).commands;
    await legacy.knowledge_note_write({
      id: "view-600519",
      title: "旧笔记",
      kind: "view",
      body: "旧正文",
      source: { title: "旧研报", page: 3 },
    });
    const commands = host().commands;
    await commands.knowledge_library_set_root({ path: vault });
    const result = (await commands.knowledge_library_import_legacy({})) as { imported: string[]; folder: string };
    expect(result.folder).toBe("OpenBuddy 导入");
    expect(result.imported).toEqual(["OpenBuddy 导入/view-600519"]);
    expect(readFileSync(join(vault, "OpenBuddy 导入", "view-600519.md"), "utf8")).toContain("旧正文");
    // 旧库没被删。
    expect((await legacy.knowledge_notes_list({})) as unknown[]).toHaveLength(1);
  });

  it("无痕会话对库零访问", async () => {
    const commands = host().commands;
    await commands.knowledge_library_set_root({ path: vault });
    write("a.md", "# A\n");
    const legacy = knowledgeModule(ctx).commands;
    legacy.knowledge_session_privacy({ sessionId: "kb6-incognito", incognito: true });
    expect(() => commands.knowledge_library_tree({ sessionId: "kb6-incognito" })).toThrow(
      /incognito_session_has_no_knowledge_access/,
    );
    expect(() => commands.knowledge_library_read({ path: "a.md", sessionId: "kb6-incognito" })).toThrow(
      /incognito_session_has_no_knowledge_access/,
    );
  });

  it("未选库时读命令明确报错", async () => {
    const commands = host().commands;
    expect(() => commands.knowledge_library_tree({})).toThrow(/knowledge_library_no_root/);
  });
});

describe("知识库与提案联动（KB-6 + KB-4）", () => {
  it("模型产出的提案批准后落在用户库里（不是隐藏笔记库）", async () => {
    const legacy = knowledgeModule(ctx).commands;
    const commands = host().commands;
    await commands.knowledge_library_set_root({ path: vault });

    // 模型工具产出的提案（经命令层创建）。
    const proposal = (await legacy.knowledge_proposal_create({
      draft: {
        id: "研报/结论",
        title: "渠道结论",
        kind: "view",
        body: "渠道库存降至 1.5 个月。",
        tags: ["白酒"],
        source: { title: "渠道调研", page: 12 },
        frontMatter: { ticker: "600519.SH", custom_key: "keep" },
      },
    })) as { id: string };
    const approved = (await legacy.knowledge_proposal_approve({ id: proposal.id })) as { status: string };
    expect(approved.status).toBe("approved");

    const file = join(vault, "研报", "结论.md");
    expect(existsSync(file)).toBe(true);
    const content = readFileSync(file, "utf8");
    expect(content).toContain("渠道库存降至 1.5 个月");
    expect(content).toContain('"page":12');
    expect(content).toContain("custom_key"); // 未知字段原样保留
    // 旧隐藏库没被写。
    expect((await legacy.knowledge_notes_list({})) as unknown[]).toHaveLength(0);
  });
});

describe("库授权撤销（KB-7）", () => {
  it("撤销库挂载后读 / 写 / 提案批准都被拒，恢复授权后恢复", async () => {
    const commands = host().commands;
    const legacy = knowledgeModule(ctx).commands;
    const status = (await commands.knowledge_library_set_root({ path: vault })) as { mounted?: string };
    writeFileSync(join(vault, "茅台.md"), "# 茅台\n\n渠道库存 1.5 个月。\n", "utf8");
    expect(status.mounted).toBeTruthy();

    const proposal = (await legacy.knowledge_proposal_create({
      draft: {
        id: "茅台",
        title: "茅台渠道结论",
        kind: "view",
        body: "渠道库存 1.5 个月。",
        tags: [],
        entities: [],
        links: [],
        source: { title: "渠道调研", page: 12 },
      },
    })) as { id: string };

    expect(await legacy.knowledge_mount_revoke({ id: status.mounted })).toBe(true);
    expect(() => commands.knowledge_library_tree({})).toThrow(/knowledge_access_denied/);
    expect(() => commands.knowledge_library_read({ path: "茅台" })).toThrow(/knowledge_access_denied/);
    expect(() => commands.knowledge_library_write({ path: "茅台", content: "# x" })).toThrow(/knowledge_access_denied/);
    expect(() => legacy.knowledge_proposal_approve({ id: proposal.id })).toThrow(/knowledge_access_denied/);
    // 批准被拒时文件保持原样。
    expect(readFileSync(join(vault, "茅台.md"), "utf8")).toContain("1.5 个月");

    // 重新选择同一个库 = 重新授权。
    await commands.knowledge_library_set_root({ path: vault });
    const approved = (await legacy.knowledge_proposal_approve({ id: proposal.id, overwrite: true })) as {
      status: string;
    };
    expect(approved.status).toBe("approved");
    expect(readFileSync(join(vault, "茅台.md"), "utf8")).toContain("渠道库存 1.5 个月。");
  });
});
