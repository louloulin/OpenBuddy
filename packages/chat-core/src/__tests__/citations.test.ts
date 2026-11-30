import { describe, expect, it } from "vitest";
import { citationIndexFromHref, collectCitations, linkCitations } from "../citations";
import type { ToolCallView } from "../transcript";

function tc(kind: string, content: ToolCallView["content"] = [], rawInput?: unknown, status: ToolCallView["status"] = "completed"): ToolCallView {
  return { toolCallId: `t-${kind}`, title: kind, kind, status, content, rawInput };
}
const text = (value: string) => ({ type: "text" as const, text: value });

describe("collectCitations", () => {
  it("collects search results and read files in tool order, deduped", () => {
    const citations = collectCitations([
      tc("web_search", [text("结果\n[官方文档](https://example.com/docs)\nhttps://example.com/docs\nhttps://a.test/x")]),
      tc("read", [text("文件内容")], { path: "src/foo.ts" }),
      tc("bash", [text("https://ignored.test")]),
      tc("read", [text("again")], { path: "src/foo.ts" }),
    ]);
    expect(citations.map((c) => [c.kind, c.title])).toEqual([
      ["url", "官方文档"],
      ["url", "a.test"],
      ["file", "foo.ts"],
    ]);
    expect(citations[0].domain).toBe("example.com");
    expect(citations[0].index).toBe(1);
    expect(citations[2].path).toBe("src/foo.ts");
  });

  it("supports search_knowledge output by its kind", () => {
    const citations = collectCitations([tc("search_knowledge", [text("[知识库条目](https://kb.test/1)")])]);
    expect(citations).toHaveLength(1);
    expect(citations[0].url).toBe("https://kb.test/1");
  });
});

describe("linkCitations", () => {
  const citations = collectCitations([tc("web_search", [text("https://a.test https://b.test")])]);

  it("rewrites known markers and leaves unknown ones alone", () => {
    expect(linkCitations("结论[1] 与 [2]，还有 [9]。", citations)).toBe("结论[1](openbuddy-cite:1) 与 [2](openbuddy-cite:2)，还有 [9]。");
  });

  it("leaves existing links and code spans untouched", () => {
    const source = "先看 [1](https://x.test) 和 `arr[1]`，再看 [1]。";
    expect(linkCitations(source, citations)).toBe("先看 [1](https://x.test) 和 `arr[1]`，再看 [1](openbuddy-cite:1)。");
  });

  it("does nothing without citations", () => {
    expect(linkCitations("结论[1]", [])).toBe("结论[1]");
  });

  it("parses the citation href", () => {
    expect(citationIndexFromHref("openbuddy-cite:3")).toBe(3);
    expect(citationIndexFromHref("https://x.test")).toBeUndefined();
  });
});
