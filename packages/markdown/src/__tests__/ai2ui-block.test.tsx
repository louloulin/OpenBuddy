import { afterEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Markdown } from "../index";
import { getMarkdownHost, setMarkdownHost, type MarkdownHost } from "../host";

const original = getMarkdownHost();
afterEach(() => setMarkdownHost(original));

const validSurface = {
  version: 1,
  surfaceId: "s1",
  root: "root",
  components: [
    { id: "root", type: "Column", children: ["h"] },
    { id: "h", type: "Heading", props: { text: "概览" } },
  ],
};
const fence = (value: unknown) => ["```ai2ui", JSON.stringify(value), "```"].join("\n");

describe("```ai2ui 代码块 (§8.5 M2-5)", () => {
  it("流式中未闭合只画骨架，不解析半截 JSON", () => {
    render(<Markdown complete={false}>{fence(validSurface)}</Markdown>);
    expect(document.querySelector("[data-ai2ui-skeleton]")).not.toBeNull();
    expect(screen.getByLabelText("正在生成卡片")).toBeInTheDocument();
    expect(screen.queryByTestId("host-card")).toBeNull();
  });

  it("闭合后交给宿主渲染器渲染 surface", () => {
    setMarkdownHost({
      ...original,
      renderAi2ui: (surface) => <div data-testid="host-card">{String((surface as { surfaceId?: string }).surfaceId)}</div>,
    } as MarkdownHost);
    render(<Markdown complete>{fence(validSurface)}</Markdown>);
    expect(screen.getByTestId("host-card")).toHaveTextContent("s1");
    expect(document.querySelector("[data-ai2ui-surface='s1']")).not.toBeNull();
  });

  it("校验致命失败回退为 Markdown 并标「简化显示」", () => {
    setMarkdownHost({ ...original, renderAi2ui: () => <div data-testid="host-card" /> } as MarkdownHost);
    const cyclic = {
      version: 1,
      surfaceId: "bad",
      root: "t",
      components: [{ id: "t", type: "Text", children: ["t"], props: { text: "hi" } }],
    };
    render(<Markdown complete>{fence(cyclic)}</Markdown>);
    expect(document.querySelector("[data-ai2ui-fallback='fatal']")).not.toBeNull();
    expect(screen.getByText(/已简化显示/)).toBeInTheDocument();
    expect(document.querySelector(".md-ai2ui__markdown")?.textContent).toContain("hi");
    expect(screen.queryByTestId("host-card")).toBeNull();
  });

  it("JSON 解析失败给出简化提示，不抛错", () => {
    render(<Markdown complete>{"```ai2ui\n{ not json\n```"}</Markdown>);
    expect(document.querySelector("[data-ai2ui-fallback='parse']")).not.toBeNull();
    expect(screen.getByText(/无法解析/)).toBeInTheDocument();
  });

  it("非 ai2ui 语言仍是普通代码块", () => {
    render(<Markdown complete>{"```json\n{\"version\":1}\n```"}</Markdown>);
    expect(document.querySelector(".md-ai2ui")).toBeNull();
    expect(screen.getByText("json")).toBeInTheDocument();
  });
});
