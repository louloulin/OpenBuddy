import { describe, expect, it } from "vitest";
import { MAKE_PLUGIN_ID, recommendAll } from "../src/apps/recommend-all.js";

describe("recommendAll (B2-8)", () => {
  const connectors = [
    { name: "gmail", vendor: "Gmail", enabled: false },
    { name: "github", vendor: "GitHub", enabled: true },
    { name: "notion", vendor: "Notion", enabled: true, needsAuth: true },
  ];

  it("recommends an unconnected connector and skips connected ones", () => {
    const out = recommendAll("帮我查一下邮件，再看看 github 的 PR", { connectors });
    expect(out.map((r) => `${r.kind}:${r.id}:${r.action}`)).toEqual(["connector:gmail:connect"]);
  });

  it("asks to re-authorize when authorization expired", () => {
    const [card] = recommendAll("整理一下 notion 笔记", { connectors });
    expect(card).toMatchObject({ kind: "connector", id: "notion", action: "reauth" });
  });

  it("never shows dismissed items again", () => {
    expect(recommendAll("查邮件", { connectors }, { dismissed: ["connector:gmail"] })).toEqual([]);
  });

  it("recommends disabled skills, other experts and make-plugin", () => {
    const out = recommendAll("以后每次都要做周报表格", {
      skills: [
        { name: "xlsx", displayName: "表格", enabled: false },
        { name: "docx", displayName: "表格文档", enabled: true },
      ],
      experts: [
        { id: "a", name: "周报助手" },
        { id: "b", name: "周报编辑" },
      ],
      currentExpertId: "b",
    });
    const keys = out.map((r) => `${r.kind}:${r.id}`);
    expect(keys).toContain("skill:xlsx");
    expect(keys).not.toContain("skill:docx");
    expect(keys).toContain("expert:a");
    expect(keys).not.toContain("expert:b");
    expect(keys).toContain(`plugin:${MAKE_PLUGIN_ID}`);
  });

  it("returns nothing without a keyword hit", () => {
    expect(recommendAll("你好", { connectors, experts: [{ id: "a", name: "周报助手" }] })).toEqual([]);
    expect(recommendAll("  ", { connectors })).toEqual([]);
  });
});
