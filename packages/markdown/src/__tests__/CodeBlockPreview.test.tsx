import { describe, expect, it } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { Markdown } from "../index";
import type { CodePreviewRenderer } from "../types";

/** A stand-in renderer: echoes the code so we can assert the preview replaced the source. */
function fakeRenderer(): CodePreviewRenderer {
  return {
    render: ({ code }) => <div data-testid="preview-out">{code}</div>,
  };
}

const htmlFence = ["```html", "<h1>你好</h1>", "```"].join("\n");

describe("代码块就地运行：预览/源码切换 (§10.2)", () => {
  it("闭合的 html 默认可切换，且自动切到预览", () => {
    render(
      <Markdown complete config={{ codePreview: fakeRenderer() }}>
        {htmlFence}
      </Markdown>,
    );
    // 预览/源码 segmented control 出现在代码块头部
    expect(screen.getByRole("tablist", { name: "代码块显示方式" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "预览" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "源码" })).toBeInTheDocument();
    // 默认（autoPreview 未关）直接显示预览
    expect(screen.getByTestId("preview-out")).toBeInTheDocument();
  });

  it("关闭自动预览时先显示源码，点击预览后切换", () => {
    render(
      <Markdown complete config={{ codePreview: { ...fakeRenderer(), autoPreview: false } }}>
        {htmlFence}
      </Markdown>,
    );
    expect(screen.queryByTestId("preview-out")).toBeNull();
    // 源码视图：高亮后文本被拆到 span 里，用容器的 textContent 判定
    expect(document.querySelector(".md-code-pre")?.textContent).toContain("你好");
    fireEvent.click(screen.getByRole("tab", { name: "预览" }));
    expect(screen.getByTestId("preview-out")).toBeInTheDocument();
  });

  it("流式中（未闭合）不提供预览，只显示源码", () => {
    render(
      <Markdown complete={false} config={{ codePreview: fakeRenderer() }}>
        {htmlFence}
      </Markdown>,
    );
    expect(screen.queryByRole("tablist", { name: "代码块显示方式" })).toBeNull();
    expect(screen.queryByTestId("preview-out")).toBeNull();
  });

  it("非 html/svg 代码块不提供预览切换", () => {
    render(
      <Markdown complete config={{ codePreview: fakeRenderer() }}>
        {["```ts", "const x = 1;", "```"].join("\n")}
      </Markdown>,
    );
    expect(screen.queryByRole("tab", { name: "预览" })).toBeNull();
  });

  it("代码块头部同时有复制与换行切换（一套头）", () => {
    render(
      <Markdown complete config={{ codePreview: fakeRenderer() }}>
        {htmlFence}
      </Markdown>,
    );
    expect(screen.getByRole("button", { name: "复制" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "自动换行" })).toBeInTheDocument();
  });

  it("没有 codePreview 渲染器时不出现预览切换", () => {
    render(<Markdown complete>{htmlFence}</Markdown>);
    expect(screen.queryByRole("tablist", { name: "代码块显示方式" })).toBeNull();
  });
});
