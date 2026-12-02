import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { KNOWLEDGE_BASE_URL } from "@openbuddy/protocol/knowledge-base";
import { EmbeddedKnowledgeBase } from "../EmbeddedKnowledgeBase";

describe("EmbeddedKnowledgeBase（20261201-kb 内嵌知识库）", () => {
  it("把知识库嵌入 iframe，而不是弹窗", () => {
    render(<EmbeddedKnowledgeBase />);
    const frame = screen.getByTitle("知识库");
    expect(frame.tagName).toBe("IFRAME");
    expect(frame.getAttribute("src")).toBe(KNOWLEDGE_BASE_URL);
    expect(screen.getByText(/登录状态保存在本机/)).toBeInTheDocument();
  });

  it("iframe onLoad 后隐藏加载条", () => {
    render(<EmbeddedKnowledgeBase />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    fireEvent.load(screen.getByTitle("知识库"));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("兜底按钮在新窗口打开站点（浏览器无法改写远端响应头时）", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    render(<EmbeddedKnowledgeBase />);
    fireEvent.click(screen.getByRole("button", { name: "在新窗口打开" }));
    expect(open).toHaveBeenCalledWith(KNOWLEDGE_BASE_URL, "_blank", "noopener,noreferrer");
    open.mockRestore();
  });
});
