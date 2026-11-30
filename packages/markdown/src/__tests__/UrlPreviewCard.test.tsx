import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Markdown } from "../index";

describe("独立成行 URL 渲染预览卡 (§7.5)", () => {
  it("独占一行的 http(s) URL 渲染为预览卡", () => {
    const { container } = render(
      <Markdown config={{ urlPreview: { enabled: true } }}>{"https://example.com/docs/intro"}</Markdown>,
    );
    const card = container.querySelector(".md-url-card");
    expect(card).not.toBeNull();
    expect(card!.getAttribute("href")).toBe("https://example.com/docs/intro");
    expect(card!.textContent).toContain("example.com");
  });

  it("行内 URL 保持普通链接，不做成卡片", () => {
    const { container } = render(
      <Markdown config={{ urlPreview: { enabled: true } }}>{"看这个 https://example.com/x 就知道了"}</Markdown>,
    );
    expect(container.querySelector(".md-url-card")).toBeNull();
    const link = screen.getByRole("link");
    expect(link.getAttribute("href")).toBe("https://example.com/x");
  });

  it("未开启 urlPreview 时仍是普通链接", () => {
    const { container } = render(<Markdown>{"https://example.com/a"}</Markdown>);
    expect(container.querySelector(".md-url-card")).toBeNull();
  });
});
