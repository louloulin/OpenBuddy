/**
 * 知识空间容器（20261206 KB-1）：真相源是真实 `.md`，索引可全量重建。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeSpace } from "../src/knowledge/space";
import { parseNoteFile, serializeNoteFile, knowledgeStats } from "@openbuddy/protocol/knowledge";

let dir = "";
let settings: { dir: string };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ob-knowledge-"));
  settings = { dir } as never;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const space = () => new KnowledgeSpace(settings);

describe("知识空间容器", () => {
  it("写入后落盘为真实 .md（front matter + 正文）", () => {
    const meta = space().write({
      id: "view-600519",
      title: "贵州茅台三季报点评",
      kind: "view",
      body: "## 结论\n\n维持买入。",
      ticker: "600519.SH",
      stance: "bullish",
      asOf: "2026-10-30",
      tags: ["白酒", "消费"],
      entities: [{ kind: "instrument", id: "600519.SH", label: "贵州茅台" }],
      links: [{ kind: "supports", to: "report-600519-2026q3" }],
      source: { title: "贵州茅台2026年三季报", page: 12 },
    });
    expect(meta.id).toBe("view-600519");
    const raw = readFileSync(join(dir, "knowledge", "notes", "view-600519.md"), "utf8");
    expect(raw.startsWith("---\n")).toBe(true);
    expect(raw).toContain('title: "贵州茅台三季报点评"');
    expect(raw).toContain("维持买入。");
    // 正文里没有 front matter。
    expect(raw.split("---\n")[2]).toContain("维持买入。");
  });

  it("读回笔记：元数据与正文一致", () => {
    const s = space();
    s.write({ id: "note-1", title: "T", kind: "metric", body: "正文", tags: ["a"], source: { title: "S", page: 3 } });
    const note = s.read("note-1");
    expect(note?.title).toBe("T");
    expect(note?.kind).toBe("metric");
    expect(note?.body.trim()).toBe("正文");
    expect(note?.tags).toEqual(["a"]);
    expect(note?.source?.page).toBe(3);
    expect(note?.path).toBe("notes/note-1.md");
  });

  it("索引可全量重建：删掉 index.json 后仍能列出笔记", () => {
    const s = space();
    s.write({ id: "note-1", title: "T", kind: "view", body: "x" });
    s.write({ id: "note-2", title: "U", kind: "event", body: "y" });
    rmSync(join(dir, "knowledge", "index.json"));
    expect(s.list().map((n) => n.id)).toEqual(["note-1", "note-2"]);
    // 重建后写回缓存。
    expect(s.rebuildIndex().notes).toHaveLength(2);
    expect(readFileSync(join(dir, "knowledge", "index.json"), "utf8")).toContain("note-1");
  });

  it("外部改动 .md 后索引自动重建（不返回过期元数据）", () => {
    const s = space();
    s.write({ id: "note-1", title: "旧标题", kind: "view", body: "x" });
    expect(s.list()[0].title).toBe("旧标题");
    writeFileSync(
      join(dir, "knowledge", "notes", "note-1.md"),
      serializeNoteFile({ id: "note-1", title: "新标题", kind: "view", entities: [], links: [], tags: [], body: "y" }),
    );
    expect(s.list()[0].title).toBe("新标题");
  });

  it("统计：实体分布、链接数、无来源结论比例", () => {
    const s = space();
    s.write({ id: "a", title: "A", kind: "instrument", body: "x" });
    s.write({ id: "b", title: "B", kind: "view", body: "y", links: [{ kind: "supports", to: "a" }], source: { title: "研报", page: 1 } });
    const stats = s.stats();
    expect(stats.notes).toBe(2);
    expect(stats.byKind.instrument).toBe(1);
    expect(stats.byKind.view).toBe(1);
    expect(stats.links).toBe(1);
    // 一条没有来源 → 1/2。
    expect(stats.unsourcedRatio).toBeCloseTo(0.5);
  });

  it("反向链接：指向它的笔记 id", () => {
    const s = space();
    s.write({ id: "target", title: "T", kind: "report", body: "x" });
    s.write({ id: "src", title: "S", kind: "view", body: "y", links: [{ kind: "refutes", to: "target" }] });
    expect(s.backlinksOf("target")).toEqual(["src"]);
    expect(s.linksOf("src")).toEqual([{ kind: "refutes", to: "target" }]);
  });

  it("删除笔记后索引同步", () => {
    const s = space();
    s.write({ id: "note-1", title: "T", kind: "view", body: "x" });
    expect(s.remove("note-1")).toBe(true);
    expect(s.remove("note-1")).toBe(false);
    expect(s.list()).toEqual([]);
  });

  it("非法 id 被拒（路径穿越）", () => {
    const s = space();
    expect(() => s.write({ id: "../evil", title: "T", kind: "view", body: "x" })).toThrow(/knowledge_invalid_id/);
    expect(s.read("../evil")).toBeNull();
  });

  it("检索命中标题 / 正文 / 标签（KB-2 块级检索）", async () => {
    const s = space();
    s.write({ id: "n1", title: "白酒周报", kind: "report", body: "动销平稳", tags: ["白酒"] });
    s.write({ id: "n2", title: "煤炭跟踪", kind: "report", body: "价格回落", tags: ["煤炭"] });
    const hitIds = async (q: string) => (await s.search(q)).hits.map((h) => h.noteId);
    expect(await hitIds("白酒")).toEqual(["n1"]);
    expect(await hitIds("动销")).toEqual(["n1"]);
    expect(await hitIds("煤炭")).toEqual(["n2"]);
    expect((await s.search("")).hits).toEqual([]);
  });

  it("检索索引落盘且可从 .md 全量重建", async () => {
    const s = space();
    s.write({ id: "n1", title: "白酒", kind: "view", body: "动销平稳" });
    await s.rebuildSearchIndex();
    expect(existsSync(join(s.searchIndexPath))).toBe(true);
    const built = await s.rebuildSearchIndex();
    expect(built.stats.chunks).toBeGreaterThan(0);
    expect(built.stats.reusedChunks).toBeGreaterThan(0);
  });
});

describe("front matter 解析", () => {
  it("解析五实体、语义链接与来源", () => {
    const note = parseNoteFile(
      [
        "---",
        'id: "view-1"',
        'title: "观点"',
        'kind: "view"',
        'ticker: "600519.SH"',
        'stance: "bullish"',
        'asOf: "2026-10-30"',
        'tags: ["白酒"]',
        'entities: [{"kind":"instrument","id":"600519.SH"}]',
        'links: [{"kind":"supports","to":"report-1"}]',
        'source: {"title":"三季报","page":12}',
        "---",
        "",
        "正文内容",
      ].join("\n"),
      { id: "fallback", path: "notes/fallback.md", updatedAt: "2026-12-06T00:00:00.000Z", bytes: 10 },
    );
    expect(note.id).toBe("view-1");
    expect(note.kind).toBe("view");
    expect(note.ticker).toBe("600519.SH");
    expect(note.stance).toBe("bullish");
    expect(note.tags).toEqual(["白酒"]);
    expect(note.entities[0]).toEqual({ kind: "instrument", id: "600519.SH", label: undefined });
    expect(note.links[0]).toEqual({ kind: "supports", to: "report-1", target: undefined, note: undefined });
    expect(note.source).toEqual({ title: "三季报", page: 12, table: undefined, url: undefined });
    expect(note.body.trim()).toBe("正文内容");
  });

  it("非法字段丢弃而不是抛错", () => {
    const note = parseNoteFile(
      ["---", 'kind: "不存在的类型"', 'links: [{"kind":"瞎写","to":"x"}]', "---", "正文"].join("\n"),
      { id: "f", path: "notes/f.md", updatedAt: "2026-12-06T00:00:00.000Z", bytes: 1 },
    );
    expect(note.kind).toBe("view");
    expect(note.links[0].kind).toBe("mentions");
  });

  it("没有 front matter 时按默认值解析", () => {
    const note = parseNoteFile("只有正文", { id: "f", path: "notes/f.md", updatedAt: "2026-12-06T00:00:00.000Z", bytes: 1 });
    expect(note.id).toBe("f");
    expect(note.body).toBe("只有正文");
    expect(note.kind).toBe("view");
  });

  it("统计口径：无来源比例", () => {
    const stats = knowledgeStats([
      { id: "a", title: "A", kind: "view", entities: [], links: [], tags: [], path: "", updatedAt: "", bytes: 0 },
      { id: "b", title: "B", kind: "view", entities: [], links: [], tags: [], path: "", updatedAt: "", bytes: 0, source: { title: "S" } },
    ]);
    expect(stats.notes).toBe(2);
    expect(stats.unsourcedRatio).toBeCloseTo(0.5);
  });
});
