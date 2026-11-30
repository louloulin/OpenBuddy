import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { Markdown } from "../index";

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async () => ({ svg: '<svg data-testid="mermaid-svg"></svg>' })),
  },
}));

const fence = ["```mermaid", "graph TD; A-->B;", "```"].join("\n");

describe("mermaid 图表/源码切换 (§10.2)", () => {
  it("完成后默认渲染图表，可切到源码再切回", async () => {
    const { container } = render(<Markdown complete>{fence}</Markdown>);
    await waitFor(() => expect(container.querySelector(".md-mermaid-diagram svg")).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "源码" }));
    expect(container.querySelector(".md-mermaid-source")?.textContent).toContain("graph TD");
    fireEvent.click(screen.getByRole("button", { name: "图表" }));
    await waitFor(() => expect(container.querySelector(".md-mermaid-diagram svg")).not.toBeNull());
  });

  it("流式中未闭合只显示源码，不提供切换", () => {
    const { container } = render(<Markdown complete={false}>{fence}</Markdown>);
    expect(screen.getByText("生成中…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "源码" })).toBeNull();
    expect(container.querySelector(".md-mermaid-source")).not.toBeNull();
  });
});
