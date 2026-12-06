import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { readWorkBuddyZip } from "../src/agents/workbuddy";
import { buildPptx, deckSpecToXlsx, type PptxSpec } from "../src/office/index";
import { planDeckPages } from "@openbuddy/office-preview/pages";

/**
 * P2-6 跨仓 DeckSpec 快照（upup: packages/pi-investment-analysis/test/fixtures/）：
 * 产业（3D 打印）、企业（光模块）、政策（AIGC）三份报告的导出回归。
 * 这三份是同一套规格的三个报告类型，导出必须都能生成可打开、可编辑数据的文件。
 */

const FIXTURES = join(__dirname, "fixtures");
const decks = {
  industry: JSON.parse(readFileSync(join(FIXTURES, "industry-deck.json"), "utf8")) as PptxSpec,
  company: JSON.parse(readFileSync(join(FIXTURES, "industry-company-deck.json"), "utf8")) as PptxSpec,
  policy: JSON.parse(readFileSync(join(FIXTURES, "industry-policy-deck.json"), "utf8")) as PptxSpec,
};

const text = (files: Map<string, Uint8Array>, name: string): string => {
  const bytes = files.get(name);
  if (!bytes) throw new Error(`missing ${name}`);
  return new TextDecoder().decode(bytes);
};

const slideXml = (files: Map<string, Uint8Array>): string[] =>
  [...files.keys()]
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((left, right) => Number(left.match(/\d+/)![0]) - Number(right.match(/\d+/)![0]))
    .map((name) => text(files, name));

describe("跨仓 DeckSpec 快照（产业 / 企业 / 政策）", () => {
  for (const [kind, spec] of Object.entries(decks)) {
    it(`${kind}：导出的 pptx 可解包，页数与规格一致`, async () => {
      const files = readWorkBuddyZip(Buffer.from(await buildPptx(spec)));
      expect(files.has("ppt/presentation.xml")).toBe(true);
      // D-3 contract: PPTX page count == planDeckPages (compact.ts may merge a thin table + chart page).
      expect(slideXml(files).length).toBe(planDeckPages(spec, { imageAvailable: () => false }).pages.length);
      const all = [...files.entries()].map(([, value]) => new TextDecoder().decode(value)).join("\n");
      expect(all).toContain(spec.slides[0]!.title);
      expect(all).toContain(spec.title);
    });

    it(`${kind}：图表 part 与规格里的图表数一致，数据可编辑`, async () => {
      const files = readWorkBuddyZip(Buffer.from(await buildPptx(spec)));
      const charts = spec.slides.flatMap((slide) => slide.blocks ?? []).filter((block) => block.kind === "chart").length;
      expect([...files.keys()].filter((name) => /^ppt\/charts\/chart\d+\.xml$/.test(name))).toHaveLength(charts);
      // 嵌入工作簿：图表数据要能被 PowerPoint / Keynote 编辑。
      const workbooks = [...files.keys()].filter((name) => /^ppt\/embeddings\//.test(name));
      expect(workbooks.length).toBeGreaterThanOrEqual(charts);
    });

    it(`${kind}：每个 xml 都能被解析，没有破损的 part`, async () => {
      const files = readWorkBuddyZip(Buffer.from(await buildPptx(spec)));
      for (const name of [...files.keys()].filter((name) => name.endsWith(".xml"))) {
        const parsed = new DOMParser().parseFromString(text(files, name), "application/xml");
        expect(parsed.getElementsByTagName("parsererror").length, name).toBe(0);
      }
    });

    it(`${kind}：能导出 xlsx，表与来源数据都在`, async () => {
      const spec = deckSpecToXlsx(decks[kind as keyof typeof decks]);
      expect(spec.sheets.length).toBeGreaterThan(0);
      // xlsx 最多 20 个 sheet；超出的表合并到「其他表格与图表数据」，来源页也在这批里。
      const names = spec.sheets.map((sheet) => sheet.name);
      expect(names.some((name) => name === "来源" || name === "其他表格与图表数据")).toBe(true);
    });
  }

  it("合并薄页（§12.7 #9）：页数下降、合页仍含表与图、没有孤立的（续）页", () => {
    // Measured on the three snapshots: 39→37, 71→63, 37→33 (4-row tables + authored 目录 skipping the synthetic agenda).
    const expected = { industry: 37, company: 63, policy: 33 } as const;
    for (const [kind, spec] of Object.entries(decks)) {
      const plan = planDeckPages(spec, { imageAvailable: () => false });
      expect(plan.pages.length, kind).toBe(expected[kind as keyof typeof expected]);
      // Fewer than the pre-compaction pages (slides + agenda + any table continuation), never more than slides.
      expect(plan.pages.length, kind).toBeLessThan(spec.slides.length + (spec.agenda === true ? 1 : 0));
      expect(plan.pages.length, kind).toBeLessThanOrEqual(spec.slides.length);
      const merged = plan.pages.filter((page) => (page.slides?.length ?? 0) > 1);
      expect(merged.length, kind).toBeGreaterThan(0);
      // The snapshots author their own 「目录」 page, so no synthetic agenda page is added.
      expect(plan.pages.filter((page) => page.kind === "agenda"), kind).toHaveLength(0);
      expect(plan.pages.some((page) => page.title.startsWith("目录")), kind).toBe(true);
      for (const page of merged) {
        expect(page.slides).toHaveLength(2);
        expect(page.slides![1]).toBe(page.slides![0]! + 1);
        expect(page.items.map((item) => item.kind), kind).toEqual(expect.arrayContaining(["table", "chart"]));
      }
      // Content is not lost: every chart block still has a chart item somewhere in the plan.
      const chartBlocks = spec.slides.flatMap((slide) => slide.blocks ?? []).filter((block) => block.kind === "chart").length;
      expect(plan.pages.flatMap((page) => page.items).filter((item) => item.kind === "chart").length, kind).toBe(chartBlocks);
    }
  });
});
