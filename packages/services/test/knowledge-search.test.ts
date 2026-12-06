/**
 * 检索管线（20261206 KB-2）。
 *
 * 覆盖：CJK bigram 分词、研报语义章节分块、BM25 排序、过滤（标的 / 多空方向 / 实体类型 /
 * 语义章节）、时间衰减、RRF 融合、MMR 去冗余、按内容哈希增量重建。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { KnowledgeNote, KnowledgeNoteMeta } from "@openbuddy/protocol/knowledge";
import { KnowledgeSpace } from "../src/knowledge/space";
import { classifySection, chunkNote, MAX_CHUNK_CHARS } from "../src/knowledge/chunking";
import { tokenize } from "../src/knowledge/tokenize";
import {
  bm25Scores,
  buildSearchIndex,
  decayFactor,
  emptySearchIndex,
  reciprocalRankFusion,
  runSearch,
  selectByMmr,
} from "../src/knowledge/search";
import type { KnowledgeEmbeddingProvider } from "../src/knowledge/embedding";

/** 构造一条笔记（测试用）。 */
const note = (partial: Partial<KnowledgeNote> & { id: string; body: string }): KnowledgeNote => ({
  title: partial.id,
  kind: "view",
  entities: [],
  links: [],
  tags: [],
  path: `notes/${partial.id}.md`,
  updatedAt: "2026-12-01T00:00:00.000Z",
  bytes: partial.body.length,
  ...partial,
} as KnowledgeNote);

const metaOf = (n: KnowledgeNote): KnowledgeNoteMeta => {
  const { body: _body, ...meta } = n;
  return meta;
};

describe("分词：中文 CJK bigram", () => {
  it("中文切成相邻两字 bigram", () => {
    expect(tokenize("动销平稳")).toEqual(["动销", "销平", "平稳"]);
  });

  it("单字中文退化为单字", () => {
    expect(tokenize("煤")).toEqual(["煤"]);
  });

  it("拉丁词小写化并去停用词", () => {
    expect(tokenize("The Channel of the Channel")).toEqual(["channel", "channel"]);
  });

  it("数字与英文混排都能切出", () => {
    expect(tokenize("2026 revenue")).toEqual(["2026", "revenue"]);
  });
});

describe("语义分块：按研报章节切", () => {
  it("标题关键词映射到语义章节", () => {
    expect(classifySection("渠道与库存")).toBe("channel");
    expect(classifySection("风险提示")).toBe("risk");
    expect(classifySection("业绩回顾")).toBe("performance");
    expect(classifySection("管理层讨论")).toBe("management");
    expect(classifySection("随便写写")).toBe("general");
  });

  it("按标题切块并保留标题面包屑与页码", () => {
    const chunks = chunkNote(
      note({
        id: "n1",
        title: "年报点评",
        body: ["## 业绩", "营收增长 12%。", "", "## 风险提示", "需求不及预期。"].join("\n"),
        source: { title: "年报", page: 12 },
      }),
    );
    expect(chunks).toHaveLength(2);
    expect(chunks[0].section).toBe("performance");
    expect(chunks[1].section).toBe("risk");
    expect(chunks[0].headingPath).toBe("业绩");
    expect(chunks[0].page).toBe(12);
    expect(chunks[0].text).toContain("营收增长");
  });

  it("超长章节切成多块且带重叠", () => {
    const long = Array.from({ length: 120 }, (_, i) => `第 ${i} 段说明渠道库存与动销情况。`).join("\n\n");
    const chunks = chunkNote(note({ id: "n2", title: "长文", body: `## 渠道\n\n${long}` }));
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.text.length).toBeLessThanOrEqual(MAX_CHUNK_CHARS + 200);
  });

  it("块 id 稳定（便于增量复用）", () => {
    const body = "## 业绩\n\n营收增长。";
    const a = chunkNote(note({ id: "n3", title: "T", body }));
    const b = chunkNote(note({ id: "n3", title: "T", body }));
    expect(a.map((c) => c.id)).toEqual(b.map((c) => c.id));
    expect(a[0].hash).toBe(b[0].hash);
  });
});

describe("BM25 排序与倒排表", () => {
  it("命中词多的块排前面", async () => {
    const notes = [
      note({ id: "a", title: "白酒", body: "动销平稳，渠道库存下降。" }),
      note({ id: "b", title: "煤炭", body: "价格回落，供给收缩。" }),
    ];
    const { index } = await buildSearchIndex(notes);
    const scores = bm25Scores(index, "动销 渠道");
    const top = [...scores.entries()].sort((x, y) => y[1] - x[1])[0][0];
    expect(top.startsWith("a#")).toBe(true);
  });

  it("空查询不产生命中", async () => {
    const { index } = await buildSearchIndex([note({ id: "a", body: "内容" })]);
    expect(bm25Scores(index, "   ").size).toBe(0);
  });
});

describe("RRF 融合与 MMR 去冗余", () => {
  it("RRF 只看序位：两路都排第一的块得分更高", () => {
    const fused = reciprocalRankFusion([
      { ids: ["x", "y"], weight: 1 },
      { ids: ["x", "z"], weight: 0.7 },
    ]);
    expect(fused.get("x")!).toBeGreaterThan(fused.get("y")!);
    expect(fused.get("x")!).toBeGreaterThan(fused.get("z")!);
  });

  it("MMR 会把近重复块降权、让更多样的块上位", () => {
    const picked = selectByMmr(
      [
        { id: "a", score: 1 },
        { id: "b", score: 0.99 },
        { id: "c", score: 0.6 },
      ],
      { lambda: 0.7, similarity: (x, y) => (x === "a" && y === "b") || (x === "b" && y === "a") ? 0.95 : 0 },
    );
    expect(picked[0].id).toBe("a");
    expect(picked[1].id).toBe("c");
  });

  it("λ=1 时只按相关度排序", () => {
    const picked = selectByMmr(
      [
        { id: "a", score: 1 },
        { id: "b", score: 0.99 },
      ],
      { lambda: 1, similarity: () => 1 },
    );
    expect(picked.map((p) => p.id)).toEqual(["a", "b"]);
  });
});

describe("时间衰减", () => {
  it("越旧的内容得分越低", () => {
    const now = Date.parse("2026-12-01T00:00:00.000Z");
    const fresh = decayFactor("2026-12-01T00:00:00.000Z", 180, now);
    const old = decayFactor("2025-06-01T00:00:00.000Z", 180, now);
    expect(fresh).toBeCloseTo(1, 5);
    expect(old).toBeLessThan(fresh);
  });

  it("半衰期 180 天时约衰减一半", () => {
    const now = Date.parse("2026-12-01T00:00:00.000Z");
    const half = decayFactor("2026-06-04T00:00:00.000Z", 180, now);
    expect(half).toBeGreaterThan(0.45);
    expect(half).toBeLessThan(0.55);
  });
});

describe("过滤（标的 / 多空方向 / 实体类型 / 语义章节）", () => {
  const notes = [
    note({ id: "bull", title: "看多茅台", body: "渠道库存下降", ticker: "600519.SH", stance: "bullish", kind: "view" }),
    note({ id: "bear", title: "看空煤炭", body: "渠道库存下降", ticker: "601088.SH", stance: "bearish", kind: "view" }),
    note({ id: "report", title: "研报", body: "渠道库存下降", kind: "report" }),
  ];
  const lookup = (id: string) => {
    const n = notes.find((x) => x.id === id);
    return n ? metaOf(n) : undefined;
  };

  it("按标的过滤", async () => {
    const { index } = await buildSearchIndex(notes);
    const { hits } = runSearch(index, "渠道库存", { noteMeta: lookup, tickers: ["600519.SH"] });
    expect(hits.map((h) => h.noteId)).toEqual(["bull"]);
  });

  it("按多空方向过滤", async () => {
    const { index } = await buildSearchIndex(notes);
    const { hits } = runSearch(index, "渠道库存", { noteMeta: lookup, stances: ["bearish"] });
    expect(hits.map((h) => h.noteId)).toEqual(["bear"]);
  });

  it("按实体类型过滤", async () => {
    const { index } = await buildSearchIndex(notes);
    const { hits } = runSearch(index, "渠道库存", { noteMeta: lookup, kinds: ["report"] });
    expect(hits.map((h) => h.noteId)).toEqual(["report"]);
  });
});

describe("向量通道（可选）与增量重建", () => {
  it("未配置 provider 时是纯 FTS 模式", async () => {
    const { index } = await buildSearchIndex([note({ id: "a", body: "渠道库存" })]);
    const { mode } = runSearch(index, "渠道", { noteMeta: () => metaOf(note({ id: "a", body: "渠道库存" })) });
    expect(mode).toBe("fts");
  });

  it("配置 provider 后进入融合模式并能召回语义相近块", async () => {
    const provider: KnowledgeEmbeddingProvider = {
      id: "stub",
      dims: 4,
      embed: async (texts) =>
        texts.map((t) => {
          const v = [0, 0, 0, 0];
          for (const ch of t) v[ch.charCodeAt(0) % 4] += 1;
          return v;
        }),
    };
    const notes = [note({ id: "a", body: "渠道库存下降" })];
    const { index } = await buildSearchIndex(notes, { embedding: provider });
    const queryVector = (await provider.embed(["渠道"]))[0];
    const { mode, hits } = runSearch(index, "渠道", {
      noteMeta: () => metaOf(notes[0]),
      queryVector,
    });
    expect(mode).toBe("fts+vector");
    expect(hits.length).toBeGreaterThan(0);
  });

  it("未变的笔记复用旧块，改动的笔记重新切块", async () => {
    const a = note({ id: "a", body: "## 业绩\n\n营收增长。", hash: "h1" });
    const b = note({ id: "b", body: "## 风险\n\n需求不及预期。", hash: "h2" });
    const first = await buildSearchIndex([a, b]);
    expect(first.stats.rechunkedNotes).toBe(2);
    const second = await buildSearchIndex([a, b], { previous: first.index });
    expect(second.stats.reusedChunks).toBe(first.stats.chunks);
    expect(second.stats.rechunkedNotes).toBe(0);
    const changed = note({ id: "a", body: "## 业绩\n\n营收增长 20%。", hash: "h3" });
    const third = await buildSearchIndex([changed, b], { previous: second.index });
    expect(third.stats.rechunkedNotes).toBe(1);
    expect(third.stats.reusedChunks).toBeGreaterThan(0);
  });

  it("删除的笔记被丢弃", async () => {
    const a = note({ id: "a", body: "x", hash: "h1" });
    const b = note({ id: "b", body: "y", hash: "h2" });
    const first = await buildSearchIndex([a, b]);
    const second = await buildSearchIndex([a], { previous: first.index });
    expect(second.stats.droppedNotes).toBe(1);
  });

  it("embedding 只跑在缺失的块上", async () => {
    let calls = 0;
    const provider: KnowledgeEmbeddingProvider = {
      id: "stub",
      dims: 3,
      embed: async (texts) => {
        calls += texts.length;
        return texts.map(() => [1, 0, 0]);
      },
    };
    const a = note({ id: "a", body: "x", hash: "h1" });
    const first = await buildSearchIndex([a], { embedding: provider });
    expect(calls).toBeGreaterThan(0);
    const before = calls;
    await buildSearchIndex([a], { previous: first.index, embedding: provider });
    expect(calls).toBe(before);
  });
});

describe("知识空间检索端到端", () => {
  let dir = "";
  let settings: { dir: string };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ob-kb2-"));
    settings = { dir } as never;
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("命中带章节、页码与片段", async () => {
    const s = new KnowledgeSpace(settings);
    s.write({
      id: "view-600519",
      title: "贵州茅台点评",
      kind: "view",
      body: ["## 渠道", "渠道库存降至 1.5 个月，批价企稳。", "", "## 风险", "若动销不及预期则下修。"].join("\n"),
      ticker: "600519.SH",
      stance: "bullish",
      source: { title: "年报", page: 12 },
    });
    const res = await s.search("渠道库存");
    expect(res.hits.length).toBe(1);
    const hit = res.hits[0];
    expect(hit.section).toBe("channel");
    expect(hit.page).toBe(12);
    expect(hit.headingPath).toContain("渠道");
    expect(hit.snippet).toContain("渠道库存");
    expect(hit.ticker).toBe("600519.SH");
    expect(res.mode).toBe("fts");
  });

  it("按标的过滤生效", async () => {
    const s = new KnowledgeSpace(settings);
    s.write({ id: "a", title: "A", kind: "view", body: "动销平稳", ticker: "600519.SH" });
    s.write({ id: "b", title: "B", kind: "view", body: "动销平稳", ticker: "601088.SH" });
    const res = await s.search("动销", { tickers: ["601088.SH"] });
    expect(res.hits.map((h) => h.noteId)).toEqual(["b"]);
  });

  it("外部改 .md 后检索能察觉（索引过期自动重建）", async () => {
    const s = new KnowledgeSpace(settings);
    s.write({ id: "a", title: "A", kind: "view", body: "动销平稳" });
    expect((await s.search("动销")).hits.length).toBe(1);
    const path = join(s.notesDir, "a.md");
    const { readFileSync, writeFileSync } = await import("node:fs");
    writeFileSync(path, readFileSync(path, "utf8").replace("动销平稳", "动销回暖"), "utf8");
    const res = await s.search("动销回暖");
    expect(res.hits.length).toBe(1);
    expect(res.hits[0].snippet).toContain("动销回暖");
  });

  it("空索引不报错", async () => {
    const s = new KnowledgeSpace(settings);
    const res = await s.search("任意");
    expect(res.hits).toEqual([]);
    expect(res.mode).toBe("fts");
  });

  it("emptySearchIndex 是合法空索引", () => {
    const index = emptySearchIndex("2026-12-01T00:00:00.000Z");
    expect(index.chunkCount).toBe(0);
    expect(index.postings).toEqual({});
  });
});
