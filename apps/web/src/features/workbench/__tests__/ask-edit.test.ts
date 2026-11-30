import { describe, expect, it } from "vitest";
import { describeAskEditTarget, formatAskEditSelection } from "../ask-edit";

describe("局部修改请求 (§10.4)", () => {
  it("文本选区：摘要截断，提交文本带修改要求", () => {
    const target = { path: "/w/a.md", selected: "第一段\n第二段" };
    expect(describeAskEditTarget(target)).toBe("第一段 第二段");
    expect(formatAskEditSelection(target, "改成更短的句子")).toBe("第一段\n第二段\n\n修改要求：改成更短的句子");
  });

  it("html 元素：带 CSS 选择器、标签和元素文本", () => {
    const target = { path: "/w/a.html", selector: "#hero .title", label: "h1#title", text: "欢迎" };
    expect(describeAskEditTarget(target)).toBe("元素 h1#title #hero .title");
    const text = formatAskEditSelection(target, "改成蓝色");
    expect(text).toContain("CSS 选择器：`#hero .title`");
    expect(text).toContain("元素：h1#title");
    expect(text).toContain("元素文本：欢迎");
    expect(text).toContain("修改要求：改成蓝色");
  });

  it("没有要求时只返回选区/选择器；空选区给出占位", () => {
    expect(formatAskEditSelection({ path: "/w/a.md", selected: "x" }, "  ")).toBe("x");
    expect(describeAskEditTarget({ path: "/w/a.md" })).toBe("（未选择内容）");
  });
});
