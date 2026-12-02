import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { DeckPreview, parseDeckSpec, planDeck } from "../DeckPreview";
import { benchKind, isTextKind } from "../bench-kind";

vi.mock("../MermaidView", () => ({ MermaidView: ({ source }: { source: string }) => <pre data-testid="mermaid">{source}</pre> }));

// Same DeckSpec the UpUp pipeline produces and ob_pptx exports (cross-repo fixture).
const fixture = readFileSync(join(__dirname, "../../../../../../packages/services/test/fixtures/industry-deck.json"), "utf8");

const slide = () => document.querySelector(".deck-slide") as HTMLElement;
const escape = (text: string) => text.replace(/[()（）[\]*+?.\\^$|{}]/g, "\\$&");
/** Thumbnail button for the page whose title is exactly `title`. */
const thumb = (title: string) => screen.getByRole("button", { name: new RegExp(`^\\d+\\s*${escape(title)}$`) });

/** Pig-cycle sample shape (upup hog report): rubric 9/10 with 投资价值 failing, gaps in two chapters. */
const hog = {
  schemaVersion: 1, title: "生猪养殖产业分析", asOf: "2026-11-30", theme: "business", agenda: true,
  sources: [{ id: "nbs", name: "国家统计局", asOf: "2026-10" }],
  slides: [
    { title: "生猪养殖产业分析", layout: "cover", blocks: [{ kind: "paragraph", text: "产业研究" }] },
    { title: "一、产业事实与数据", layout: "section", blocks: [{ kind: "paragraph", text: "规模与政策" }] },
    {
      title: "区域规模", layout: "table", takeaway: "存栏向西南集中", speakerNotes: "先讲区域格局，再讲集中度。", evidenceIds: ["regionalScale:四川:2025", "nbs"],
      blocks: [
        { kind: "table", headers: ["省份", "出栏（万头）"], rows: [["四川", 6600], ["河南", 6000], ["湖南", 6100]], sourceId: "nbs" },
        { kind: "note", text: "西南份额按 2025 年口径估算", tone: "assumption" },
        { kind: "note", text: "集中度仍将提升", tone: "inference" },
      ],
    },
    { title: "二、产业分析", layout: "section" },
    {
      title: "猪周期与预警线", layout: "chart",
      blocks: [
        { kind: "chart", chartType: "radar", title: "周期强度", categories: ["价格", "存栏", "成本"], series: [{ name: "2025", values: [3, 4, 2] }] },
        { kind: "chart", chartType: "scatter", title: "成本与价格", categories: ["1", "2", "3"], series: [{ name: "样本", values: [14, 15, 13], x: [12, 13, 11] }], xTitle: "成本", yTitle: "价格" },
      ],
    },
    { title: "龙头对比", layout: "table", blocks: [{ kind: "table", headers: ["公司", "出栏（万头）", "成本（元/kg）"], rows: [["牧原", 7160, 14.1], ["温氏", 3018, 15.7]], sourceId: "nbs" }] },
    { title: "三、投资价值", layout: "section", blocks: [{ kind: "note", text: "估值未执行", tone: "disclaimer" }] },
    { title: "定量估值未执行", layout: "content", blocks: [{ kind: "bullets", items: ["缺少可比公司"] }] },
  ],
  rubric: {
    reportType: "industry", passed: 9, total: 10,
    checks: [
      ...Array.from({ length: 9 }, (_, i) => ({ id: `c${i}`, label: `检查 ${i + 1}`, pass: true, actual: "1", target: "1" })),
      { id: "valuation", label: "投资价值", pass: false, actual: "未执行估值", target: "完成定量估值" },
    ],
  },
  missingEvidence: [
    { field: "hogCycle:warningLines", reason: "缺少能繁母猪预警线" },
    { field: "investment", reason: "缺少可比公司估值" },
  ],
};
const hogText = JSON.stringify(hog);
const hogPages = () => planDeck(parseDeckSpec(hogText).spec!).pages;

describe("报告规格预览 DeckPreview (P2-2, D-3/D-4/D-5)", () => {
  it("*.deck.json 走报告规格预览，按文本读取", () => {
    expect(benchKind("/work/3d.deck.json")).toBe("deck");
    expect(benchKind("/work/3d.obdeck.json")).toBe("deck");
    expect(benchKind("/work/data.json")).toBe("json");
    expect(isTextKind("deck")).toBe(true);
  });

  it("翻页按 PPTX 物理页：封面、表格、SVG 图表与来源脚注", () => {
    render(<DeckPreview text={fixture} />);
    const spec = parseDeckSpec(fixture).spec!;
    const pages = planDeck(spec).pages;
    // The preview draws exactly the plan's physical pages (compact.ts may merge a thin table + chart page).
    expect(pages.length).toBe(screen.getAllByRole("button").filter((button) => button.classList.contains("deck-thumb")).length);
    expect(screen.getByText(`1 / ${pages.length}`)).toBeInTheDocument();
    expect(within(slide()).getByRole("heading", { name: spec.slides[0]!.title })).toBeInTheDocument();

    const tableIndex = pages.findIndex((page) => page.title === "政策矩阵");
    fireEvent.click(thumb("政策矩阵"));
    expect(screen.getByText(`${tableIndex + 1} / ${pages.length}`)).toBeInTheDocument();
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByText(/来源：《3D打印产业分析报告》/)).toBeInTheDocument();

    // §12.7 #9: the thin table and its same-topic chart share one page (table above, chart below).
    fireEvent.click(thumb("产业链各环节毛利率"));
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "环节毛利率（%）" })).toBeInTheDocument();
    expect(document.querySelector(".deck-chart polyline")).not.toBeNull();

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(slide()).getByRole("heading", { name: "SCP 评分" })).toBeInTheDocument();
  });

  it("每页元素类型与 planDeckPages 一致（表、图、KPI）", () => {
    const pages = planDeck(parseDeckSpec(fixture).spec!).pages;
    render(<DeckPreview text={fixture} />);
    const thumbs = screen.getAllByRole("button").filter((button) => button.classList.contains("deck-thumb"));
    expect(thumbs.length).toBe(pages.length);
    pages.forEach((page, index) => {
      fireEvent.click(thumbs[index]!);
      const root = slide();
      expect(root.getAttribute("aria-label")).toBe(`第 ${page.number} 页：${page.title}`);
      expect(root.querySelectorAll("table").length).toBe(page.items.filter((item) => item.kind === "table").length);
      expect(root.querySelectorAll(".deck-chart").length).toBe(page.items.filter((item) => item.kind === "chart").length);
      expect(root.querySelectorAll(".deck-kpi").length).toBe(page.items.reduce((n, item) => n + (item.kind === "kpi" ? item.items.length : 0), 0));
      expect(root.querySelectorAll(".deck-card").length).toBe(page.items.reduce((n, item) => n + (item.kind === "cards" || item.kind === "summary" ? item.cards.length : item.kind === "compare" ? 2 : 0), 0));
    });
  });

  it("#8 要点带、对比字段带、结论卡偏移按计划渲染", () => {
    const pages = hogPages();
    render(<DeckPreview text={hogText} />);
    const thumbs = screen.getAllByRole("button").filter((button) => button.classList.contains("deck-thumb"));
    pages.forEach((page, index) => {
      fireEvent.click(thumbs[index]!);
      const points = page.items.reduce((n, item) => n + (item.kind === "bullets" && item.points ? item.points.rows.length : 0), 0);
      expect(slide().querySelectorAll(".deck-point").length).toBe(points);
    });
    fireEvent.click(thumb("龙头对比"));
    const fields = slide().querySelectorAll(".deck-field");
    if (fields.length) expect(fields[0]!.textContent).toMatch(/^出栏（万头）/);
    else expect(within(slide()).getByText(/出栏（万头）：7160/)).toBeInTheDocument();
  });

  it("主题版式：封面底色、目录页、页码、takeaway、雷达与散点", () => {
    render(<DeckPreview text={hogText} />);
    const pages = hogPages();
    expect(slide().style.background).not.toBe("rgb(255, 255, 255)");
    expect(thumb("目录")).toBeInTheDocument();
    fireEvent.click(thumb("区域规模"));
    expect(screen.getByText("存栏向西南集中")).toBeInTheDocument();
    const number = pages.find((page) => page.title === "区域规模")!.number;
    expect(slide().querySelector(".deck-page-no")?.textContent).toBe(String(number));
    expect(slide().querySelectorAll(".deck-kpi").length).toBe(3);
    expect(screen.getByText(/来源：国家统计局（2026-10）/)).toBeInTheDocument();

    fireEvent.click(thumb("一、产业事实与数据"));
    expect(within(slide()).getByText("本章要点")).toBeInTheDocument();
    expect(within(slide()).getByText("区域规模")).toBeInTheDocument();

    fireEvent.click(thumb("龙头对比"));
    expect(within(slide()).getByText("VS")).toBeInTheDocument();
    expect(within(slide()).getByText("牧原")).toBeInTheDocument();

    fireEvent.click(thumb("猪周期与预警线"));
    expect(screen.getByRole("img", { name: "周期强度" }).querySelectorAll("polygon").length).toBeGreaterThan(1);
    fireEvent.click(thumb("猪周期与预警线（续）"));
    expect(screen.getByRole("img", { name: "成本与价格" }).querySelectorAll("circle").length).toBe(3);
  });

  it("质检侧栏：9/10、投资价值未通过及原因，缺口按章节分组并跳页", () => {
    render(<DeckPreview text={hogText} />);
    const pages = hogPages();
    const panel = screen.getByRole("complementary", { name: "质检" });
    expect(within(panel).getByText("9/10")).toBeInTheDocument();
    const failed = within(panel).getByText("投资价值", { selector: ".deck-check__label" }).closest(".deck-check") as HTMLElement;
    expect(failed.className).toContain("deck-check--fail");
    expect(within(failed).getByLabelText("未通过")).toBeInTheDocument();
    expect(failed.textContent).toContain("实际 未执行估值 / 目标 完成定量估值");

    expect(within(panel).getByText("产业分析", { selector: ".deck-gaps__chapter" })).toBeInTheDocument();
    expect(within(panel).getByText("投资价值", { selector: ".deck-gaps__chapter" })).toBeInTheDocument();

    fireEvent.click(within(panel).getByRole("button", { name: "猪周期 · warningLines：缺少能繁母猪预警线" }));
    expect(screen.getByText(`${pages.findIndex((page) => page.title === "猪周期与预警线") + 1} / ${pages.length}`)).toBeInTheDocument();

    fireEvent.click(within(panel).getByRole("button", { name: "投资价值：缺少可比公司估值" }));
    expect(screen.getByText(`${pages.findIndex((page) => page.kind === "section" && page.title.includes("投资价值")) + 1} / ${pages.length}`)).toBeInTheDocument();
  });

  it("本页证据：evidenceIds → 来源名与日期；讲稿与标注图例", () => {
    render(<DeckPreview text={hogText} />);
    fireEvent.click(thumb("区域规模"));
    const panel = screen.getByRole("complementary", { name: "质检" });
    expect(within(panel).getByText("区域规模 · 四川 · 2025")).toBeInTheDocument();
    expect(within(panel).getAllByText("国家统计局（2026-10）").length).toBeGreaterThan(0);

    const notes = screen.getByRole("region", { name: "讲稿" });
    expect(within(notes).getByText("先讲区域格局，再讲集中度。")).toBeInTheDocument();
    const legend = within(notes).getByLabelText("标注图例");
    for (const label of ["事实", "假设", "推断", "声明"]) expect(within(legend).getByText(label)).toBeInTheDocument();
    expect(slide().querySelector(".deck-note--assumption")?.textContent).toContain("假设｜西南份额");
    expect(slide().querySelector(".deck-note--inference")?.textContent).toContain("推断｜集中度");

    fireEvent.click(thumb("定量估值未执行"));
    expect(within(screen.getByRole("region", { name: "讲稿" })).getByText("本页没有讲稿")).toBeInTheDocument();
  });

  it("空数据图表写成说明，不补造数据", () => {
    const spec = { schemaVersion: 1, title: "x", asOf: "2026-11-27", sources: [], slides: [{ title: "空图", layout: "chart", blocks: [{ kind: "chart", chartType: "column", title: "空", categories: [], series: [] }] }] };
    render(<DeckPreview text={JSON.stringify(spec)} />);
    fireEvent.click(thumb("空图"));
    expect(screen.getByText(/缺少可绘制的数据/)).toBeInTheDocument();
    expect(document.querySelector(".deck-chart")).toBeNull();
  });

  it("非 DeckSpec 文件给出原因，文本不会被当作 HTML", () => {
    render(<DeckPreview text='{"schemaVersion":2}' />);
    expect(screen.getByText("无法预览这份报告规格")).toBeInTheDocument();
    const xss = { schemaVersion: 1, title: "x", asOf: "", sources: [], slides: [{ title: "<img src=x onerror=alert(1)>", layout: "content", blocks: [{ kind: "paragraph", text: "<b>raw</b>" }] }] };
    render(<DeckPreview text={JSON.stringify(xss)} />);
    fireEvent.click(thumb("<img src=x onerror=alert(1)>"));
    expect(screen.getByText("<b>raw</b>")).toBeInTheDocument();
    expect(document.querySelector("img[src='x']")).toBeNull();
  });
});

describe("D-13P 每页密度 / 证据 / 缺口 / 口径条与图表编号", () => {
  // Upstream deck shape with the D-13P fields (footnote, rubric.evidenceDensity) present.
  const rich = {
    schemaVersion: 1, title: "密度样例", asOf: "2026-12-01", theme: "minimal",
    sources: [{ id: "s1", name: "来源甲", asOf: "2026-11" }],
    slides: [
      { title: "密度样例", layout: "cover", blocks: [] },
      {
        title: "产业数据集", layout: "table", takeaway: "数据覆盖三省市",
        evidenceIds: ["dataset:a", "s1"], footnote: "2025 年统计口径",
        blocks: [{ kind: "chart", chartType: "column", title: "产量", unit: "万吨", caption: "图 2-1 产量结构", categories: ["甲", "乙"], series: [{ name: "2025", values: [10, 20] }] }],
      },
    ],
    rubric: { reportType: "industry", passed: 1, total: 1, evidenceDensity: 3.2, checks: [{ id: "c", label: "有数据", pass: true, actual: "1", target: "1" }] },
    missingEvidence: [{ field: "dataset", reason: "缺数据集" }],
  };
  const richText = JSON.stringify(rich);

  it("每页条读数来自旁路文件：证据条数、rubric 密度、缺口、口径脚注", () => {
    render(<DeckPreview text={richText} />);
    const page = planDeck(parseDeckSpec(richText).spec!).pages.find((p) => p.title === "产业数据集")!;
    fireEvent.click(thumb("产业数据集"));
    expect(screen.getByText(`${page.number} / ${planDeck(parseDeckSpec(richText).spec!).pages.length}`)).toBeInTheDocument();
    expect(screen.getByTestId("deck-meta-evidence")).toHaveTextContent("证据 2");
    expect(screen.getByTestId("deck-meta-density")).toHaveTextContent("密度 3.2");
    expect(screen.getByTestId("deck-meta-gaps")).toHaveTextContent("缺口 1");
    expect(screen.getByTestId("deck-meta-footnote")).toHaveTextContent("口径：2025 年统计口径");
    const pageThumb = screen.getAllByRole("button").find((button) => button.classList.contains("deck-thumb") && button.textContent?.includes("产业数据集"))!;
    expect(pageThumb.className).toContain("deck-thumb--gap");
    // 「图 n-m」图表编号随 caption 画在图表下方（与导出口径一致）。
    expect(screen.getByText("图 2-1 产量结构")).toBeInTheDocument();
  });

  it("合并页把两张原始 slide 的证据合并计数", () => {
    const merged = {
      schemaVersion: 1, title: "合并样例", asOf: "2026-12-01", theme: "business",
      sources: [{ id: "s1", name: "来源甲", asOf: "2026-11" }],
      slides: [
        { title: "区域规模", layout: "table", evidenceIds: ["s1", "dataset:a"], blocks: [{ kind: "table", headers: ["区域", "2022", "2023", "2024", "占比"], rows: [["华东", "1", "2", "3", "40%"], ["华南", "2", "3", "4", "35%"], ["华北", "3", "4", "5", "25%"]] }] },
        { title: "区域规模走势", layout: "chart", evidenceIds: ["regionalScale:b"], blocks: [{ kind: "chart", chartType: "column", title: "区域规模", categories: ["2023", "2024"], series: [{ name: "规模", values: [100, 120] }] }] },
      ],
    };
    const text = JSON.stringify(merged);
    const pages = planDeck(parseDeckSpec(text).spec!).pages;
    expect(pages.some((page) => page.slides?.length === 2)).toBe(true);
    render(<DeckPreview text={text} />);
    fireEvent.click(thumb("区域规模"));
    expect(screen.getByTestId("deck-meta-evidence")).toHaveTextContent("证据 3");
    const panel = screen.getByRole("complementary", { name: "质检" });
    expect(within(panel).getByText("产业数据集 · a")).toBeInTheDocument();
    expect(within(panel).getByText("区域规模 · b")).toBeInTheDocument();
    // One merged page replaces the chart slide's own page.
    expect(screen.queryByRole("button", { name: /区域规模走势/ })).toBeNull();
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "区域规模" })).toBeInTheDocument();
  });

  it("上游字段未到货时显示占位，不写死假数据", () => {
    render(<DeckPreview text={hogText} />);
    fireEvent.click(thumb("区域规模"));
    expect(screen.getByTestId("deck-meta-evidence")).toHaveTextContent("证据 2");
    expect(screen.getByTestId("deck-meta-density")).toHaveTextContent("密度 —");
    expect(screen.getByTestId("deck-meta-footnote")).toHaveTextContent("口径：—");
  });
});

describe("D-13P 真实 .deck.json 抽查前 10 页（页码 / 标题 / 图表与 planDeckPages 一致）", () => {
  it("逐页页码 = 物理页号，标题与 aria 标签一致，图表元素类型一致", () => {
    const spec = parseDeckSpec(fixture).spec!;
    const pages = planDeck(spec).pages;
    render(<DeckPreview text={fixture} />);
    const thumbs = screen.getAllByRole("button").filter((button) => button.classList.contains("deck-thumb"));
    expect(thumbs.length).toBe(pages.length);
    pages.slice(0, 10).forEach((page, i) => {
      fireEvent.click(thumbs[i]!);
      expect(slide().getAttribute("aria-label")).toBe(`第 ${page.number} 页：${page.title}`);
      expect(thumbs[i]!.querySelector(".deck-thumb__no")!.textContent).toBe(String(page.number));
      expect(screen.getByText(`${i + 1} / ${pages.length}`)).toBeInTheDocument();
    });
    pages.slice(0, 10).forEach((page, i) => {
      const charts = page.items.filter((item) => item.kind === "chart").length;
      fireEvent.click(thumbs[i]!);
      expect(slide().querySelectorAll(".deck-chart").length).toBe(charts);
    });
  });
});
