// D-3: planDeckPages (the workbench preview's page plan) must paginate exactly like buildPptx.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readWorkBuddyZip } from "../src/agents/workbuddy";
import { buildPptx, type PptxSpec } from "../src/office/index";
import { planDeckPages, type PlannedPage } from "@openbuddy/office-preview/pages";
import { arrowSteps, refineSlide, translateEnums } from "@openbuddy/office-preview/refine";
import { cardsLayout, pointsLayout, splitMetricValue, splitPoint, summaryLayout, BODY_W } from "@openbuddy/office-preview/layout";
import { canMergeTableChart, compactSlides, titleSimilar } from "@openbuddy/office-preview/compact";

const industryDeck = JSON.parse(readFileSync(join(__dirname, "fixtures", "industry-deck.json"), "utf8")) as PptxSpec;

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** Slide XML in deck order. */
async function slidesOf(spec: PptxSpec): Promise<string[]> {
  const files = readWorkBuddyZip(Buffer.from(await buildPptx(spec)));
  const names = [...files.keys()].filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
  return names.map((name) => decode(files.get(name)!));
}

const count = (xml: string, pattern: RegExp) => (xml.match(pattern) ?? []).length;
const plain = (value: string) => value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"");

/** Element kinds a slide XML shows: native tables and charts, plus the title text. */
function compare(pages: readonly PlannedPage[], slides: readonly string[]) {
  expect(pages.length).toBe(slides.length);
  pages.forEach((page, index) => {
    const xml = plain(slides[index]!);
    const tables = page.items.filter((item) => item.kind === "table").length;
    const charts = page.items.filter((item) => item.kind === "chart").length;
    expect({ page: page.number, tables: count(xml, /<a:tbl>/g), charts: count(xml, /<c:chart /g) }).toEqual({ page: page.number, tables, charts });
    if (page.title) expect(xml).toContain(page.title.slice(0, 20));
    for (const item of page.items) {
      if (item.kind === "note") expect(xml).toContain(item.text.slice(0, 12));
      if (item.kind === "kpi") {
        // KPI cards print the number and its unit as separate runs (§12.7 #7).
        const split = splitMetricValue(item.items[0]!.value);
        expect(xml).toContain(split.value);
        if (split.unit) expect(xml).toContain(split.unit);
      }
      if (item.kind === "bullets" && item.points) {
        for (const row of item.points.rows) expect(xml).toContain(row.title.slice(0, 12));
      }
      if (item.kind === "chain") expect(xml).toContain(item.plan.boxes[0]!.text.split("\n")[0]!);
      if (item.kind === "timeline") expect(xml).toContain(item.plan.milestones[0]!.event.split("\n")[0]!);
    }
  });
}

const variety: PptxSpec = {
  title: "同口径",
  theme: "business",
  agenda: true,
  asOf: "2026-11-30",
  sources: [{ id: "s1", name: "国家统计局", asOf: "2026-10" }],
  slides: [
    { title: "第一章", layout: "section", blocks: [{ kind: "paragraph", text: "说明" }] },
    {
      title: "指标",
      takeaway: "存栏回落，价格见底",
      speakerNotes: "讲稿",
      blocks: [
        { kind: "kpi", items: [{ label: "存栏", value: "4.1 亿头" }, { label: "价格", value: "14.2", delta: "+3%" }] },
        { kind: "chart", chartType: "radar", title: "雷达", categories: ["甲", "乙", "丙"], series: [{ name: "A", values: [1, 2, 3] }] },
        { kind: "chart", chartType: "scatter", title: "散点", categories: ["1", "2", "3"], series: [{ name: "B", values: [3, 2, 1] }], sourceId: "s1" },
        { kind: "chart", chartType: "column", title: "空", categories: [], series: [] },
      ],
    },
    { title: "第二章", layout: "section" },
    {
      title: "流程",
      blocks: [
        { kind: "mermaid", source: "flowchart LR\n  A[饲料] --> B[养殖] --> C[屠宰]" },
        { kind: "mermaid", source: "timeline\n  2021 : 高点\n  2023 : 低谷" },
        { kind: "mermaid", source: "sankey-beta\n饲料,养殖,10\n养殖,屠宰,8" },
        { kind: "table", headers: ["年份", "产量"], rows: Array.from({ length: 30 }, (_, i) => [2000 + i, i * 10]), caption: "长表", sourceId: "s1" },
        { kind: "note", text: "假设推演", tone: "assumption" },
      ],
    },
    { title: "空页" },
  ],
};

describe("planDeckPages 与 buildPptx 同口径 (D-3)", () => {
  it("funnel mermaid 出 diagram 项与数据表，预览与导出一致 (P3-4)", async () => {
    const spec = {
      title: "转化漏斗",
      asOf: "2026-12-01",
      sources: [],
      slides: [
        { title: "封面", layout: "cover", blocks: [{ kind: "paragraph", text: "漏斗" }] },
        { title: "获客转化", layout: "content", blocks: [{ kind: "mermaid", source: "funnel\n潜在客户: 1000\n意向: 600\n成交: 120", caption: "转化漏斗" }] },
      ],
    } as PptxSpec;
    const plan = planDeckPages(spec, { imageAvailable: () => false });
    compare(plan.pages, await slidesOf(spec));
    const all = plan.pages.flatMap((page) => page.items);
    const diagram = all.find((item) => item.kind === "diagram" && (item as { diagram?: string }).diagram === "funnel");
    expect(diagram).toBeTruthy();
    expect((diagram as { plan: { boxes: unknown[] } }).plan.boxes).toHaveLength(3);
    expect(all.some((item) => item.kind === "table")).toBe(true);
  });

  it("industry fixture: same page count, tables and charts per page", async () => {
    const plan = planDeckPages(industryDeck, { imageAvailable: () => false });
    compare(plan.pages, await slidesOf(industryDeck));
    // The industry DeckSpec carries theme + agenda itself, so the preview is styled out of the box.
    expect(plan.styled).toBe(true);
  });

  it("themed industry fixture in another preset", async () => {
    const spec = { ...industryDeck, theme: "tech" } as PptxSpec;
    const plan = planDeckPages(spec, { imageAvailable: () => false });
    compare(plan.pages, await slidesOf(spec));
    expect(plan.styled).toBe(true);
  });

  it("covers agenda, sections, charts, mermaid kinds, table continuation and empty slides", async () => {
    const plan = planDeckPages(variety);
    compare(plan.pages, await slidesOf(variety));
    const kinds = plan.pages.map((page) => page.kind);
    expect(kinds.slice(0, 3)).toEqual(["cover", "agenda", "section"]);
    expect(plan.pages.some((page) => page.title.endsWith("（续）"))).toBe(true);
    const all = plan.pages.flatMap((page) => page.items.map((item) => item.kind));
    for (const kind of ["kpi", "chart", "chain", "timeline", "diagram", "table", "note"]) expect(all).toContain(kind);
    const indicator = plan.pages.find((page) => page.title === "指标")!;
    expect(indicator.takeaway).toBe("存栏回落，价格见底");
    expect(indicator.speakerNotes).toBe("讲稿");
    const scatter = plan.pages.flatMap((page) => page.items).find((item) => item.kind === "chart" && item.block.chartType === "scatter");
    expect(scatter && scatter.kind === "chart" && scatter.series[0]!.x).toEqual([1, 2, 3]);
    expect(plan.asOf).toBe("数据截止 2026-11-30");
  });
});

describe("#8 内容感知改写 (refine)", () => {
  const sources = new Set(["s1"]);

  it("translates rating enums only inside Chinese text", () => {
    expect(translateEnums("favorable")).toEqual({ text: "有利", ratings: ["有利"] });
    expect(translateEnums("产业趋势 expanding，竞争 medium").text).toBe("产业趋势 扩张，竞争 中等");
    expect(translateEnums("Strong demand").text).toBe("Strong demand");
  });

  it("drops all-empty columns and folds a uniform 来源 column into the caption", () => {
    const slide = refineSlide({ title: "附录 A", blocks: [{ kind: "table", headers: ["指标", "备注", "数值", "来源"], rows: [["甲", "—", 1, "年报"], ["乙", "—", 2, "年报"]] }] }, sources);
    const table = slide.blocks![0]!;
    expect(table.kind).toBe("table");
    if (table.kind !== "table") return;
    expect(table.headers).toEqual(["指标", "数值"]);
    expect(table.caption).toBe("来源：年报");
  });

  it("turns small tables into cards, KPI cards and comparisons; appendix keeps tables", () => {
    const cards = refineSlide({ title: "客户细分", blocks: [{ kind: "table", headers: ["年份", "细分", "判断"], rows: [["2024", "航空", "strong"], ["2024", "医疗", "weak"]] }] }, sources);
    const block = cards.blocks![0]!;
    expect(block.kind).toBe("cards");
    if (block.kind === "cards") {
      // The repeating first column does not title the cards.
      expect(block.cards.map((card) => card.title)).toEqual(["航空", "医疗"]);
      expect(block.cards.map((card) => [card.badge, card.tone])).toEqual([["强", "positive"], ["弱", "negative"]]);
    }
    const kpi = refineSlide({ title: "效率", blocks: [{ kind: "table", headers: ["指标", "数值", "单位"], rows: [["良率", 92, "%"], ["周期", 3, "天"]] }] }, sources);
    expect(kpi.blocks![0]).toMatchObject({ kind: "kpi", items: [{ label: "良率", value: "92%" }, { label: "周期", value: "3 天" }] });
    const versus = refineSlide({ title: "技术路线对比", blocks: [{ kind: "table", headers: ["路线", "成本", "精度"], rows: [["增材", "高", "中"], ["传统", "低", "高"]] }] }, sources);
    expect(versus.blocks![0]!.kind).toBe("compare");
    const appendix = refineSlide({ title: "附录 B", blocks: [{ kind: "table", headers: ["路线", "成本"], rows: [["增材", "高"]] }] }, sources);
    expect(appendix.blocks![0]!.kind).toBe("table");
  });

  it("makes arrow paragraphs into steps and conclusion bullets into rated summary cards", () => {
    expect(arrowSteps("原料 → 打印 → 后处理 → 交付")).toEqual(["原料", "打印", "后处理", "交付"]);
    expect(arrowSteps("甲 → 乙")).toBeNull();
    const slide = refineSlide({ title: "核心结论", blocks: [{ kind: "bullets", items: ["产业趋势：需求 expanding", "企业竞争力：缺少财务数据", "投资价值：估值 attractive"] }] }, sources);
    const summary = slide.blocks![0]!;
    expect(summary.kind).toBe("summary");
    if (summary.kind === "summary") expect(summary.cards.map((card) => card.badge)).toEqual(["扩张", "缺证据", "有吸引力"]);
  });
});

describe("#8 布局纯函数", () => {
  const card = (title: string, lines: string[], badge = "") => ({ title, badge, lines });

  it("cards grow into spare room but at most twice their natural height", () => {
    const items = [card("甲", ["一行"]), card("乙", ["一行"]), card("丙", ["一行"])];
    const natural = cardsLayout(items);
    const roomy = cardsLayout(items, 4_000_000);
    expect(roomy.linePt).toBeGreaterThanOrEqual(natural.linePt);
    expect(roomy.height).toBeLessThanOrEqual(4_000_000);
    // One short row: the 2× cap stops it well before it fills the room.
    expect(roomy.height).toBeLessThan(4_000_000 / 2);
    expect(roomy.height).toBeGreaterThan(natural.height);
    expect(cardsLayout(Array.from({ length: 6 }, (_, i) => card(`卡${i}`, ["x"]))).columns).toBe(3);
  });

  it("sparse cards push their content down instead of leaving the lower half empty", () => {
    const items = [card("甲", ["一行"]), card("乙", ["一行"])];
    expect(cardsLayout(items).bodyOffsets).toEqual([0, 0]);
    const roomy = cardsLayout(items, 4_000_000);
    expect(roomy.bodyOffsets[0]).toBeGreaterThan(0);
    // Cards in a row share the offset so titles line up.
    expect(roomy.bodyOffsets[1]).toBe(roomy.bodyOffsets[0]);
  });

  it("a KPI made from a table keeps the table's source footer", () => {
    const pages = planDeckPages({
      title: "测试", theme: "business", sources: [{ id: "s1", name: "国家统计局" }],
      slides: [{ title: "效率", blocks: [{ kind: "table", headers: ["指标", "数值", "单位"], rows: [["良率", 92, "%"], ["周期", 3, "天"]], sourceId: "s1" }] }],
    } as PptxSpec);
    const page = pages.pages.find((candidate) => candidate.items.some((item) => item.kind === "kpi"))!;
    expect(page.sourceIds).toContain("s1");
  });

  it("summary cards share one body offset so badges line up", () => {
    const plan = summaryLayout([card("产业", ["短"]), card("企业", ["很长的结论".repeat(8)]), card("投资", ["中等长度结论"])], 4_000_000);
    expect(new Set(plan.bodyOffsets).size).toBe(1);
    expect(plan.boxes.every((box) => box.h === plan.height)).toBe(true);
  });

  it("numbered points split the judgment from its support line and never exceed the room", () => {
    const plan = pointsLayout(["第一点", "产业趋势：需求扩张。渗透率仍低", "第三点"], 3_000_000)!;
    expect(plan.fontPt).toBe(16);
    expect(plan.bodyPt).toBe(13);
    expect(plan.height).toBeLessThanOrEqual(3_000_000);
    expect(plan.rows.map((row) => row.number)).toEqual(["①", "②", "③"]);
    expect(plan.rows[1]!.title).toBe("产业趋势");
    expect(plan.rows[1]!.body).toBe("需求扩张。渗透率仍低");
    expect(pointsLayout(["很长".repeat(400)], 400_000)).toBeNull();
    expect(BODY_W).toBeGreaterThan(0);
  });

  it("splits a colon label first, then the first sentence, then keeps the whole bullet as the title", () => {
    expect(splitPoint("趋势：需求扩张")).toEqual({ title: "趋势", body: "需求扩张" });
    // A colon after a long opening is not a label; the first sentence wins.
    expect(splitPoint("产业链各环节毛利率差异明显。中游代工最薄")).toEqual({ title: "产业链各环节毛利率差异明显。", body: "中游代工最薄" });
    expect(splitPoint("只有一句没有标点")).toEqual({ title: "只有一句没有标点", body: "" });
    // A trailing list separator is not part of the judgment line (「某光模块厂商；」 → 「某光模块厂商」).
    expect(splitPoint("某光模块厂商；")).toEqual({ title: "某光模块厂商", body: "" });
    expect(splitPoint("标签；：后面内容")).toEqual({ title: "标签", body: "后面内容" });
    // 。！？ are sentence terminators and stay on the title.
    expect(splitPoint("需求扩张。渗透率仍低").title).toBe("需求扩张。");
    // A long colon head is not a label either, so the sentence rule applies.
    expect(splitPoint("这是一个很长很长的冒号前标题：后面的内容")).toEqual({ title: "这是一个很长很长的冒号前标题：后面的内容", body: "" });
  });

  it("derives cover metrics from the deck's first numeric KPI block and splits number / unit", () => {
    const spec: PptxSpec = {
      title: "金风科技", theme: "business",
      slides: [
        { title: "概览", layout: "cover", blocks: [{ kind: "paragraph", text: "全球风电整机龙头" }] },
        { title: "经营", blocks: [{ kind: "kpi", items: [
          { label: "营业收入", value: "150.7 亿美元", delta: "+12.4%" },
          { label: "阶段", value: "成长期" },
          { label: "净利率", value: "28.5%" },
          { label: "装机", value: "12.8 GW", delta: "+9%" },
        ] }] },
        { title: "第四条", blocks: [{ kind: "kpi", items: [{ label: "不应入封面", value: "99%" }] }] },
      ],
    };
    const plan = planDeckPages(spec);
    const cover = plan.pages.find((page) => page.kind === "cover")!;
    expect(cover.coverMetrics?.map((metric) => [metric.value, metric.unit, metric.label, metric.delta])).toEqual([
      ["150.7", "亿美元", "营业收入", "+12.4%"],
      ["28.5", "%", "净利率", ""],
      ["12.8", "GW", "装机", "+9%"],
    ]);
    // Only the first numeric item is the hero.
    expect(cover.coverMetrics?.map((metric) => metric.hero)).toEqual([true, false, false]);
    // The cover itself's own KPI block wins over a later one.
    const ownCover = planDeckPages({
      theme: "business",
      slides: [
        { title: "封面", layout: "cover", blocks: [{ kind: "kpi", items: [{ label: "自有", value: "7 亿" }] }] },
        { title: "正文", blocks: [{ kind: "kpi", items: [{ label: "后置", value: "9 亿" }] }] },
      ],
    } as PptxSpec);
    expect(ownCover.pages.find((page) => page.kind === "cover")!.coverMetrics?.[0]).toMatchObject({ value: "7", unit: "亿", label: "自有" });
    // Pages and buildPptx still agree on the count with cover metrics present (cover slide + 2 content).
    expect(plan.pages.length).toBe(spec.slides.length);
    expect(splitMetricValue("成长期")).toEqual({ value: "成长期", unit: "" });
  });

  it("themed plan and XML agree on the new kinds and per-row table heights", async () => {
    const spec: PptxSpec = {
      title: "新版式", theme: "business",
      slides: [
        { title: "核心结论", blocks: [{ kind: "bullets", items: ["产业趋势：favorable", "企业竞争力：medium", "投资价值：neutral"] }] },
        { title: "客户细分", blocks: [{ kind: "table", headers: ["细分", "说明"], rows: [["航空", "轻量化"], ["医疗", "定制"], ["模具", "随形冷却"]] }] },
        { title: "路线对比", blocks: [{ kind: "table", headers: ["路线", "成本", "精度"], rows: [["增材", "高", "中"], ["传统", "低", "高"]] }] },
        { title: "流程", blocks: [{ kind: "paragraph", text: "设计 → 打印 → 后处理" }] },
        { title: "长表", blocks: [{ kind: "table", headers: ["年份", "产量", "备注", "地区", "口径"], rows: Array.from({ length: 8 }, (_, i) => [2000 + i, i, "说明", "华东", "统计"]) }] },
      ],
    };
    const plan = planDeckPages(spec, { imageAvailable: () => false });
    const slides = await slidesOf(spec);
    compare(plan.pages, slides);
    const kinds = plan.pages.flatMap((page) => page.items.map((item) => item.kind));
    for (const kind of ["summary", "cards", "compare", "steps", "table"]) expect(kinds).toContain(kind);
    const xml = plain(slides.join(""));
    for (const text of ["有利", "中等", "中性", "航空", "增材", "后处理"]) expect(xml).toContain(text);
    const table = plan.pages.flatMap((page) => page.items).find((item) => item.kind === "table")!;
    if (table.kind === "table") {
      const tableXml = slides[plan.pages.findIndex((page) => page.items.includes(table))]!;
      const rows = [...tableXml.matchAll(/<a:tr h="(\d+)"/g)].map((m) => Number(m[1]));
      expect(rows).toEqual([table.headerH, ...table.rowHeights]);
    }
  });
});

describe("§12.7 #9 合并薄页（table + chart）", () => {
  const table = (title: string, rows: string[][], kicker = "产业事实") => ({
    title, layout: "table" as const, kicker,
    blocks: [{ kind: "table" as const, headers: ["区域", "2022", "2023", "2024", "占比"], rows }],
  });
  const chart = (title: string, kicker = "产业事实") => ({
    title, layout: "chart" as const, kicker,
    blocks: [{ kind: "chart" as const, chartType: "column" as const, title, categories: ["2023", "2024"], series: [{ name: "规模", values: [100, 120] }] }],
  });
  // Five columns keep the table a table through refine (≤4 columns would become cards).
  const threeRows = [["华东", "1", "2", "3", "40%"], ["华南", "2", "3", "4", "35%"], ["华北", "3", "4", "5", "25%"]];
  const fourRows = [...threeRows, ["西北", "4", "5", "6", "10%"]];
  const fiveRows = [...fourRows, ["东北", "5", "6", "7", "5%"]];
  const spec: PptxSpec = {
    theme: "business",
    slides: [
      table("区域规模", threeRows),
      chart("区域规模走势"),
      table("企业分布", threeRows),
      chart("外部环境"),
      table("四行结构", fourRows),
      chart("四行结构走势"),
    ],
  };

  it("matches same-topic titles by CJK bigram or Latin token", () => {
    expect(titleSimilar("区域规模", "区域规模走势")).toBe(true);
    expect(titleSimilar("PE 估值", "PE 倍数")).toBe(true);
    expect(titleSimilar("企业分布", "外部环境")).toBe(false);
    // A title shorter than two characters cannot be judged and passes.
    expect(titleSimilar("A", "完全不同的主题")).toBe(true);
  });

  it("merges a 1–4 row table with the same-topic chart after it; rejects other topics and 5-row tables", () => {
    const entries = compactSlides(spec.slides.map((slide) => ({ ...slide } as never)));
    // The 3-row and 4-row pairs merge; the different topic and the 5-row table do not.
    expect(entries.map((entry) => entry.indexes)).toEqual([[0, 1], [2], [3], [4, 5]]);
    expect(entries[0]!.slide!.title).toBe("区域规模");
    expect(entries[0]!.slide!.blocks.map((block) => block.kind)).toEqual(["table", "chart"]);
    const all = { table: table("区域规模", threeRows), chart: chart("区域规模走势"), other: chart("外部环境"), four: table("四行结构", fourRows), five: table("五行结构", fiveRows) };
    expect(canMergeTableChart(all.table as never, all.chart as never)).toBe(true);
    expect(canMergeTableChart(all.table as never, all.other as never)).toBe(false);
    expect(canMergeTableChart(all.four as never, chart("四行结构走势") as never)).toBe(true);
    expect(canMergeTableChart(all.five as never, chart("五行结构走势") as never)).toBe(false);
    expect(canMergeTableChart({ ...all.table, kicker: "甲" } as never, { ...all.chart, kicker: "乙" } as never)).toBe(false);
  });

  it("plans the merged pages with both items, two slide indexes and the same page count as buildPptx", async () => {
    const plan = planDeckPages(spec);
    // Six slides → two merged pairs → four pages.
    expect(plan.pages).toHaveLength(4);
    const merged = plan.pages.filter((page) => (page.slides?.length ?? 0) > 1);
    expect(merged.map((page) => page.slides)).toEqual([[0, 1], [4, 5]]);
    expect(merged[0]!.slide).toBe(0);
    expect(merged[0]!.title).toBe("区域规模");
    expect(merged[0]!.items.map((item) => item.kind)).toEqual(expect.arrayContaining(["table", "chart"]));
    // Unmerged pages keep a single slide index.
    expect(plan.pages.filter((page) => !page.slides)).toHaveLength(2);
    const xml = await slidesOf(spec);
    expect(xml).toHaveLength(plan.pages.length);
    compare(plan.pages, xml);
  });

  it("merges with autoLayout off too and never drops the chart's speaker notes", () => {
    const plain: PptxSpec = {
      title: "合并样例",
      autoLayout: false,
      slides: [
        { ...table("区域规模", threeRows), speakerNotes: "先看表" },
        { ...chart("区域规模走势"), speakerNotes: "再看图" },
      ],
    };
    const plan = planDeckPages(plain);
    expect(plan.pages).toHaveLength(2); // cover + merged content page
    const merged = plan.pages[1]!;
    expect(merged.slides).toEqual([0, 1]);
    expect(merged.speakerNotes).toBe("先看表\n再看图");
    expect(merged.items.filter((item) => item.kind === "chart")).toHaveLength(1);
  });

  it("skips the synthetic agenda when the deck has an authored 目录 page", () => {
    const deck: PptxSpec = {
      title: "封面", theme: "business", agenda: true,
      slides: [
        { title: "封面", layout: "cover", blocks: [] },
        { title: "目录：三幕结构", layout: "content", blocks: [{ kind: "paragraph", text: "一、甲 / 二、乙" }] },
        { title: "一、甲", layout: "section" },
        { title: "内容A", bullets: ["a"] },
        { title: "二、乙", layout: "section" },
        { title: "内容B", bullets: ["b"] },
      ],
    };
    const plan = planDeckPages(deck);
    expect(plan.pages.some((page) => page.kind === "agenda")).toBe(false);
    expect(plan.pages.some((page) => page.title.startsWith("目录"))).toBe(true);
    const without = planDeckPages({ ...deck, slides: deck.slides.filter((slide) => !slide.title.startsWith("目录")) });
    expect(without.pages.some((page) => page.kind === "agenda")).toBe(true);
  });
});

describe("D-9 图表精修与新页型", () => {
  it("sorts pie slices and folds the tail into 其他 in both the plan and the PPTX", async () => {
    const spec: PptxSpec = {
      slides: [{ title: "份额", blocks: [{ kind: "chart", chartType: "pie", title: "份额", categories: ["甲", "乙", "丙", "丁", "戊", "己", "庚"], series: [{ name: "份额", values: [1, 2, 3, 4, 5, 6, 7] }] }] }],
    };
    const plan = planDeckPages(spec);
    const chart = plan.pages.flatMap((page) => page.items).find((item) => item.kind === "chart")!;
    expect(chart.kind === "chart" && chart.categories).toEqual(["庚", "己", "戊", "丁", "丙", "其他"]);
    expect(chart.kind === "chart" && chart.series[0]!.values).toEqual([7, 6, 5, 4, 3, 3]);
    compare(plan.pages, await slidesOf(spec));
    // Category names live in the chart part, not the slide XML.
    const parts = readWorkBuddyZip(Buffer.from(await buildPptx(spec)));
    const chartXml = [...parts.entries()].filter(([name]) => /^ppt\/charts\/chart\d+\.xml$/.test(name)).map(([, value]) => decode(value)).join("\n");
    expect(chartXml).toContain("其他");
    expect(chartXml).toContain("庚");
  });

  it("numbers chart captions 图 n-m when figureNumbering is on, without adding pages", async () => {
    const base = (figureNumbering: boolean): PptxSpec => ({
      title: "封面", ...(figureNumbering ? { figureNumbering: true } : {}),
      slides: [
        { title: "一、甲", layout: "section" },
        { title: "营收", blocks: [{ kind: "chart", chartType: "column", title: "营收", categories: ["2023", "2024"], series: [{ name: "营收", values: [80, 120] }] }] },
        { title: "二、乙", layout: "section" },
        { title: "利润", blocks: [{ kind: "chart", chartType: "column", title: "利润", categories: ["2023", "2024"], series: [{ name: "利润", values: [8, 12] }] }] },
      ],
    });
    const off = planDeckPages(base(false));
    const on = planDeckPages(base(true));
    expect(on.pages.length).toBe(off.pages.length);
    const figures = on.pages.flatMap((page) => page.items).flatMap((item) => (item.kind === "chart" && item.figure ? [item.figure] : []));
    expect(figures).toEqual(["1-1", "2-1"]);
    const xml = plain((await slidesOf(base(true))).join("\n"));
    expect(xml).toContain("图 1-1");
    expect(xml).toContain("图 2-1");
  });

  it("inserts a highlighted chapter navigation page before each section", async () => {
    const spec: PptxSpec = {
      title: "封面", navigation: true,
      slides: [
        { title: "一、市场", layout: "section" },
        { title: "内容A", bullets: ["a"] },
        { title: "二、格局", layout: "section" },
        { title: "内容B", bullets: ["b"] },
      ],
    };
    const plan = planDeckPages(spec);
    const navs = plan.pages.filter((page) => page.kind === "nav");
    expect(navs.map((page) => page.nav?.current)).toEqual([1, 2]);
    expect(navs.every((page) => page.nav?.titles.length === 2)).toBe(true);
    compare(plan.pages, await slidesOf(spec));
    const xml = plain((await slidesOf(spec)).join("\n"));
    expect(xml).toContain("导航");
    for (const title of ["一、市场", "二、格局"]) expect(xml).toContain(title);
  });

  it("appends a closing disclaimer page when asked", async () => {
    const spec: PptxSpec = { title: "封面", disclaimer: "本报告仅供研究参考。", slides: [{ title: "内容", bullets: ["a"] }] };
    const plan = planDeckPages(spec);
    const last = plan.pages[plan.pages.length - 1]!;
    expect(last.kind).toBe("disclaimer");
    expect(last.title).toBe("免责声明");
    expect(last.details[0]).toBe("本报告仅供研究参考。");
    compare(plan.pages, await slidesOf(spec));
    const xml = plain((await slidesOf(spec)).join("\n"));
    expect(xml).toContain("免责声明");
    expect(xml).toContain("本报告仅供研究参考。");
  });

  it("adds no new page types unless the deck opts in", () => {
    const spec: PptxSpec = { title: "封面", slides: [{ title: "一、甲", layout: "section" }, { title: "内容", bullets: ["a"] }] };
    const plan = planDeckPages(spec);
    expect(plan.pages.some((page) => page.kind === "nav" || page.kind === "disclaimer")).toBe(false);
    expect(plan.pages.flatMap((page) => page.items).some((item) => item.kind === "chart")).toBe(false);
  });
});
