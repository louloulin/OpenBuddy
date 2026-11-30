import { describe, expect, it } from "vitest";
import {
  CODE_PREVIEW_AUTO_MAX_CHARS,
  INLINE_PREVIEW_MAX_CHARS,
  canPreviewCode,
  classifyPreviewLanguage,
  shouldAutoPreview,
} from "../code-preview";

describe("代码块就地运行：语言判定 (§10.2)", () => {
  it("识别 html/svg/mermaid 与其他语言", () => {
    expect(classifyPreviewLanguage("html")).toBe("html");
    expect(classifyPreviewLanguage("HTM")).toBe("html");
    expect(classifyPreviewLanguage("xhtml")).toBe("html");
    expect(classifyPreviewLanguage(".svg")).toBe("svg");
    expect(classifyPreviewLanguage("mermaid")).toBe("mermaid");
    expect(classifyPreviewLanguage("ts")).toBe("other");
    expect(classifyPreviewLanguage(undefined)).toBe("other");
    expect(classifyPreviewLanguage(null)).toBe("other");
  });

  it("只有 html/svg 提供预览/源码切换", () => {
    expect(canPreviewCode("html")).toBe(true);
    expect(canPreviewCode("svg")).toBe(true);
    expect(canPreviewCode("mermaid")).toBe(false);
    expect(canPreviewCode("js")).toBe(false);
  });
});

describe("shouldAutoPreview：何时自动切到预览", () => {
  const html = { language: "html", code: "<p>hi</p>" };

  it("闭合的 html 默认自动预览", () => {
    expect(shouldAutoPreview({ ...html, complete: true })).toBe(true);
  });

  it("流式中（未闭合）不自动预览", () => {
    expect(shouldAutoPreview({ ...html, complete: false })).toBe(false);
  });

  it("设置关闭时不自动预览", () => {
    expect(shouldAutoPreview({ ...html, complete: true, autoPreview: false })).toBe(false);
  });

  it("超过 200KB 不自动预览，等于阈值仍可自动", () => {
    const big = "x".repeat(CODE_PREVIEW_AUTO_MAX_CHARS + 1);
    const edge = "x".repeat(CODE_PREVIEW_AUTO_MAX_CHARS);
    expect(shouldAutoPreview({ language: "html", code: big, complete: true })).toBe(false);
    expect(shouldAutoPreview({ language: "html", code: edge, complete: true })).toBe(true);
  });

  it("自定义阈值生效", () => {
    expect(shouldAutoPreview({ language: "svg", code: "x".repeat(10), complete: true, maxChars: 5 })).toBe(false);
  });

  it("非 html/svg 永远不自动预览", () => {
    expect(shouldAutoPreview({ language: "js", code: "let x=1", complete: true })).toBe(false);
    expect(shouldAutoPreview({ language: "mermaid", code: "graph TD;A-->B", complete: true })).toBe(false);
  });
});

describe("预览体积常量", () => {
  it("自动预览阈值 200KB、内联路由上限 512KB", () => {
    expect(CODE_PREVIEW_AUTO_MAX_CHARS).toBe(200 * 1024);
    expect(INLINE_PREVIEW_MAX_CHARS).toBe(512 * 1024);
    expect(CODE_PREVIEW_AUTO_MAX_CHARS).toBeLessThan(INLINE_PREVIEW_MAX_CHARS);
  });
});
