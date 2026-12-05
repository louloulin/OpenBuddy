// @vitest-environment node
// B2b: ob_xlsx is a normal Pi tool — permission gate, checkpoint snapshot, file on disk.
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sdkFixture, until, type FixtureRequest } from "./helpers/sdk-fixture.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const lastUser = (request: FixtureRequest) => {
  const last = [...request.messages].reverse().find((message) => message.role === "user");
  const content = last?.content;
  return typeof content === "string" ? content : JSON.stringify(content ?? "");
};
const hasToolResult = (request: FixtureRequest) => request.messages.some((message) => message.role === "tool");

describe("办公产物工具 (B2b)", () => {
  it("writes a real xlsx through the permission gate and refreshes artifacts", async () => {
    const f = await sdkFixture((request) => {
      if (hasToolResult(request)) return { text: "表格已生成" };
      if (!lastUser(request).includes("季度表")) return { text: "ok" };
      return {
        toolCalls: [{
          id: "office-1",
          name: "ob_xlsx",
          arguments: {
            path: "reports/q3.xlsx",
            sheets: [{ name: "销售", columns: ["月份", "销量"], rows: [["1月", 10], ["2月", 20]] }],
          },
        }],
      };
    }, cleanups);

    const turn = f.call("agent_send", { sessionId: f.sid, text: "生成一张季度表" });
    await until(() => f.events.some((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_xlsx"));
    const request = f.events.find((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_xlsx")!.payload;
    await f.call("agent_resolve_permission", { requestId: request.requestId, optionId: "allow" });
    await turn;

    const file = join(f.root, "reports", "q3.xlsx");
    expect(existsSync(file)).toBe(true);
    expect(statSync(file).size).toBeGreaterThan(1000);
    // OOXML is a ZIP: PK header.
    expect(readFileSync(file).subarray(0, 2).toString()).toBe("PK");
    expect(f.events.some((event) => event.name === "agent://artifacts")).toBe(true);
    // The workbench lists generated office files like any other artifact (B2b).
    const artifacts = (await f.call("artifacts_list", { sessionId: f.sid })) as Array<{ path: string; status: string; size?: number }>;
    const expected = realpathSync(file);
    expect(artifacts.find((artifact) => realpathSync(artifact.path) === expected)).toMatchObject({ status: "created" });
    expect(JSON.stringify(f.events)).toContain("表格已生成");
  });

  it("exports a DeckSpec's tables and sources to xlsx without explicit sheets", async () => {
    const deck = JSON.parse(readFileSync(join(__dirname, "../../services/test/fixtures/industry-deck.json"), "utf8"));
    const f = await sdkFixture((request) => {
      if (hasToolResult(request)) return { text: "数据表已导出" };
      if (!lastUser(request).includes("导出数据")) return { text: "ok" };
      return { toolCalls: [{ id: "office-2", name: "ob_xlsx", arguments: { path: "reports/industry-data", deck } }] };
    }, cleanups);

    const turn = f.call("agent_send", { sessionId: f.sid, text: "导出数据" });
    await until(() => f.events.some((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_xlsx"));
    const request = f.events.find((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_xlsx")!.payload;
    await f.call("agent_resolve_permission", { requestId: request.requestId, optionId: "allow" });
    await turn;

    const file = join(f.root, "reports", "industry-data.xlsx");
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file).subarray(0, 2).toString()).toBe("PK");
    expect(JSON.stringify(f.events)).toContain("数据表已导出");
  });

  // OF-5: an existing workbook is edited in place; the tool checkpoint ties the write to the turn.
  it("edits cells of an existing workbook under a tool checkpoint and reverts with the turn (OF-5)", async () => {
    const { buildXlsx } = await import("@openbuddy/services/office/index");
    const f = await sdkFixture((request) => {
      if (hasToolResult(request)) return { text: "已改好" };
      if (!lastUser(request).includes("改单元格")) return { text: "ok" };
      return { toolCalls: [{ id: "office-7", name: "ob_xlsx_edit", arguments: { path: "book.xlsx", sheet: "Sales", edits: [{ ref: "B2", value: 99 }] } }] };
    }, cleanups);
    const bytes = await buildXlsx({ sheets: [{ name: "Sales", columns: ["名称", "金额"], rows: [["苹果", 20]] }] } as never);
    const file = join(f.root, "book.xlsx");
    writeFileSync(file, bytes);
    const original = readFileSync(file);

    const turn = f.call("agent_send", { sessionId: f.sid, text: "改单元格" });
    await until(() => f.events.some((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_xlsx_edit"));
    const request = f.events.find((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_xlsx_edit")!.payload;
    await f.call("agent_resolve_permission", { requestId: request.requestId, optionId: "allow" });
    await turn;

    const { readWorkBuddyZip } = await import("@openbuddy/services/agents/workbuddy");
    const files = readWorkBuddyZip(readFileSync(file));
    expect(new TextDecoder().decode(files.get("xl/worksheets/sheet1.xml"))).toContain('<c r="B2" t="n"><v>99</v></c>');
    // 工具结果带回单元格前后值，模型可以直接复述差异。
    expect(JSON.stringify(f.requests)).toContain("20 → 99");

    const records = (await f.call("checkpoint_list", { sessionId: f.sid })) as Array<{ toolCallId?: string; source: string; path: string }>;
    expect(records.find((record) => record.toolCallId === "office-7")).toMatchObject({ source: "tool" });
    const artifacts = (await f.call("artifacts_list", { sessionId: f.sid })) as Array<{ path: string; status: string }>;
    expect(artifacts.find((artifact) => artifact.path.endsWith("book.xlsx"))?.status).toBe("modified");

    await f.call("turn_revert", { sessionId: f.sid, toolCallIds: ["office-7"] });
    expect(readFileSync(file).equals(original)).toBe(true);
  });

  it("previews xlsx cell edits without writing (OF-5)", async () => {
    const { buildXlsx } = await import("@openbuddy/services/office/index");
    const f = await sdkFixture((request) => {
      if (hasToolResult(request)) return { text: "先看预览" };
      if (!lastUser(request).includes("预览修改")) return { text: "ok" };
      return { toolCalls: [{ id: "office-8", name: "ob_xlsx_edit", arguments: { path: "book.xlsx", sheet: "Sales", edits: [{ ref: "B2", value: 42 }], preview: true } }] };
    }, cleanups);
    const bytes = await buildXlsx({ sheets: [{ name: "Sales", rows: [["苹果", 20]] }] } as never);
    const file = join(f.root, "book.xlsx");
    writeFileSync(file, bytes);
    const original = readFileSync(file);

    const turn = f.call("agent_send", { sessionId: f.sid, text: "预览修改" });
    await until(() => f.events.some((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_xlsx_edit"));
    const request = f.events.find((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_xlsx_edit")!.payload;
    await f.call("agent_resolve_permission", { requestId: request.requestId, optionId: "allow" });
    await turn;

    expect(readFileSync(file).equals(original)).toBe(true);
    expect(JSON.stringify(f.requests)).toContain("预览（未写入）");
    expect(await f.call("checkpoint_list", { sessionId: f.sid })).toHaveLength(0);
  });

  it("passes theme and agenda through to ob_pptx", async () => {
    const f = await sdkFixture((request) => {
      if (hasToolResult(request)) return { text: "演示已生成" };
      if (!lastUser(request).includes("做个演示")) return { text: "ok" };
      return {
        toolCalls: [{
          id: "office-3",
          name: "ob_pptx",
          arguments: {
            path: "reports/deck",
            title: "对比",
            theme: "tech",
            agenda: true,
            slides: [{ title: "一、甲", layout: "section" }, { title: "要点", bullets: ["a"] }, { title: "二、乙", layout: "section" }],
          },
        }],
      };
    }, cleanups);

    const turn = f.call("agent_send", { sessionId: f.sid, text: "做个演示" });
    await until(() => f.events.some((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_pptx"));
    const request = f.events.find((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_pptx")!.payload;
    await f.call("agent_resolve_permission", { requestId: request.requestId, optionId: "allow" });
    await turn;

    const file = join(f.root, "reports", "deck.pptx");
    const { readWorkBuddyZip } = await import("@openbuddy/services/agents/workbuddy");
    const files = readWorkBuddyZip(readFileSync(file));
    // Cover, agenda and three slides; the cover carries the tech background.
    expect([...files.keys()].filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))).toHaveLength(5);
    const cover = new TextDecoder().decode(files.get("ppt/slides/slide1.xml"));
    expect(cover).toContain("0F172A");
    expect(new TextDecoder().decode(files.get("ppt/slides/slide2.xml"))).toContain("目录");
  });

  // The industry DeckSpec grew to ~39 pages with many native charts; the export takes longer than the default 5s.
  it("writes a .deck.json sidecar next to a DeckSpec pptx under the same checkpoint (P0-4/D-1)", { timeout: 30_000 }, async () => {
    const deck = JSON.parse(readFileSync(join(__dirname, "../../services/test/fixtures/industry-deck.json"), "utf8"));
    const rubric = { reportType: "industry", checks: [], passed: 0, total: 0, passRate: 0 };
    const f = await sdkFixture((request) => {
      if (hasToolResult(request)) return { text: "报告已生成" };
      if (!lastUser(request).includes("导出报告")) return { text: "ok" };
      return {
        toolCalls: [{
          id: "office-4",
          name: "ob_pptx",
          arguments: { path: "reports/industry", ...deck, theme: "business", agenda: true, rubric, missingEvidence: ["市场规模 2025 缺来源"] },
        }],
      };
    }, cleanups);

    const turn = f.call("agent_send", { sessionId: f.sid, text: "导出报告" });
    try {
      await until(() => f.events.some((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_pptx"), 8_000);
    } catch (error) {
      console.error("EVENTS", JSON.stringify(f.events.filter((e) => e.name === "agent://event").map((e) => e.payload), null, 1).slice(0, 4000));
      throw error;
    }
    const request = f.events.find((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_pptx")!.payload;
    await f.call("agent_resolve_permission", { requestId: request.requestId, optionId: "allow" });
    await turn;

    const pptx = join(f.root, "reports", "industry.pptx");
    const sidecar = join(f.root, "reports", "industry.deck.json");
    expect(existsSync(pptx)).toBe(true);
    const spec = JSON.parse(readFileSync(sidecar, "utf8"));
    expect(spec).toMatchObject({ schemaVersion: 1, generatedBy: "ob_pptx", pptx: "industry.pptx", title: deck.title, asOf: deck.asOf, theme: "business", agenda: true, rubric, missingEvidence: ["市场规模 2025 缺来源"] });
    expect(spec.slides).toHaveLength(deck.slides.length);
    expect(spec.sources).toEqual(deck.sources);
    expect(spec.slides[1].blocks).toEqual(deck.slides[1].blocks);
    // 质检与导航字段透传到旁路规格：工作台预览据此画导航、证据清单与内容块覆盖。
    const navSlide = spec.slides.find((slide) => slide.kicker === "导航");
    expect(navSlide?.nav?.acts?.length).toBeGreaterThan(0);
    const dataSlide = spec.slides.find((slide) => Array.isArray(slide.evidence) && slide.evidence.length > 0);
    expect(dataSlide?.caliber?.length).toBeGreaterThan(0);
    expect(spec.slides.some((slide) => Array.isArray(slide.contentBlocks) && slide.contentBlocks.length > 0)).toBe(true);

    // Both files belong to the one tool call, so a turn revert removes them together.
    const all = (await f.call("checkpoint_list", { sessionId: f.sid })) as Array<{ toolCallId?: string; path: string }>;
    const mine = all.filter((record) => record.toolCallId === "office-4").map((record) => record.path.split("/").pop());
    expect(mine.sort()).toEqual(["industry.deck.json", "industry.pptx"]);
  });

  it("writes no sidecar for a plain bullet deck", async () => {
    const f = await sdkFixture((request) => {
      if (hasToolResult(request)) return { text: "演示已生成" };
      if (!lastUser(request).includes("简单演示")) return { text: "ok" };
      return { toolCalls: [{ id: "office-5", name: "ob_pptx", arguments: { path: "plain", slides: [{ title: "要点", bullets: ["a", "b"] }] } }] };
    }, cleanups);
    const turn = f.call("agent_send", { sessionId: f.sid, text: "简单演示" });
    await until(() => f.events.some((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_pptx"));
    const request = f.events.find((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_pptx")!.payload;
    await f.call("agent_resolve_permission", { requestId: request.requestId, optionId: "allow" });
    await turn;
    expect(existsSync(join(f.root, "plain.pptx"))).toBe(true);
    expect(existsSync(join(f.root, "plain.deck.json"))).toBe(false);
  });

  // P3-2: 传入模板 .pptx 且未给 theme 时，从模板主题映射到最近的内置主题写进旁路规格。
  it("derives the theme from a template pptx when theme is omitted (P3-2)", { timeout: 30_000 }, async () => {
    const { buildPptx } = await import("@openbuddy/services/office/index");
    const f = await sdkFixture((request) => {
      if (hasToolResult(request)) return { text: "已生成" };
      if (!lastUser(request).includes("套模板")) return { text: "ok" };
      return { toolCalls: [{ id: "office-6", name: "ob_pptx", arguments: { path: "templated", template: "template.pptx", slides: [{ title: "封面", layout: "cover", blocks: [{ kind: "paragraph", text: "x" }] }, { title: "正文", bullets: ["a"] }] } }] };
    }, cleanups);
    // 先放一份 tech 主题的模板到工作区。
    const template = await buildPptx({ title: "模板", asOf: "2026-12-01", sources: [], theme: "tech", slides: [{ title: "模板", layout: "cover", blocks: [{ kind: "paragraph", text: "t" }] }] } as never);
    (await import("node:fs")).writeFileSync(join(f.root, "template.pptx"), template);

    const turn = f.call("agent_send", { sessionId: f.sid, text: "套模板导出" });
    await until(() => f.events.some((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_pptx"));
    const request = f.events.find((event) => event.name === "agent://permission" && event.payload.toolKind === "ob_pptx")!.payload;
    await f.call("agent_resolve_permission", { requestId: request.requestId, optionId: "allow" });
    await turn;
    const spec = JSON.parse(readFileSync(join(f.root, "templated.deck.json"), "utf8"));
    // 自产 pptx 的 theme1.xml 是 officegen 默认主题（我们的主题只作用于形状级），因此这里只断言
    // 「读取模板 → 映射到某个合法内置主题」这条链路走通；精确的配色→主题映射由 office-theme.test.ts 覆盖。
    const { PPTX_THEMES } = await import("@openbuddy/services/office/index");
    expect(PPTX_THEMES).toContain(spec.theme);
  });
});
