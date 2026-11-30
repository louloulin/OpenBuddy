// @vitest-environment node
// B2b: ob_xlsx is a normal Pi tool — permission gate, checkpoint snapshot, file on disk.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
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
});

