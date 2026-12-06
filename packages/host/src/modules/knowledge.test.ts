// @vitest-environment node
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { knowledgeModule } from "./knowledge";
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
