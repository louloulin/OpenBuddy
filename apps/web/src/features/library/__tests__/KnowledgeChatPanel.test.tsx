/**
 * 知识页内对话（20261206 UI-3）。
 *
 * 覆盖：未打开笔记的诚实空态、快捷指令发起一次性会话、流式回答固化为消息、
 * 从 ```markdown 代码块提取改写并「应用到当前笔记」、失败时如实报错。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  assistant: vi.fn(),
  mark: vi.fn(),
  transcript: { current: null as null | { messages: unknown[]; busy: boolean } },
}));

vi.mock("@openbuddy/client/agent-client", () => ({
  knowledgeAssistant: (options: unknown) => h.assistant(options),
}));
// 会话记录与一次性会话标记都从 chat 的公开出口取。
vi.mock("@/features/chat", () => ({
  useQuickQaStore: { getState: () => ({ mark: h.mark }) },
  useSessionStore: (selector: (state: { transcripts: Record<string, unknown> }) => unknown) =>
    selector({ transcripts: h.transcript.current ? { qa1: h.transcript.current } : {} }),
}));
vi.mock("@openbuddy/markdown", () => ({
  Markdown: ({ children }: { children: unknown }) => children,
}));
vi.mock("@openbuddy/ui/ThemeProvider", () => ({ useTheme: () => ({ theme: "light" }) }));
vi.mock("@openbuddy/chat-core/error-format", () => ({ friendlyError: (e: unknown) => String(e) }));

import { KnowledgeChatPanel, extractRewrite } from "../KnowledgeChatPanel";

function transcriptWith(text: string, busy = false) {
  return { messages: [{ role: "assistant", parts: [{ kind: "text", text }] }], busy };
}

describe("extractRewrite", () => {
  it("取最后一个 markdown 代码块；没有代码块就返回 null", () => {
    expect(extractRewrite("说明\n```markdown\n# 新正文\n内容\n```\n更多说明")).toBe("# 新正文\n内容");
    expect(extractRewrite("只有普通回答，没有代码块")).toBeNull();
    expect(extractRewrite("```\n纯文本块\n```")).toBe("纯文本块");
  });
});

describe("KnowledgeChatPanel（知识页内对话）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.transcript.current = null;
  });

  it("没有打开笔记时显示空态，不假装能对话", () => {
    render(
      <KnowledgeChatPanel notePath={null} noteContent="" onApply={() => {}} />,
    );
    expect(screen.getByText("打开一篇笔记后可与助手对话")).toBeInTheDocument();
  });

  it("发起一次性会话，带上笔记内容与哈希，回答后提供「应用到当前笔记」", async () => {
    h.assistant.mockResolvedValue({ sessionId: "qa1" });
    h.transcript.current = transcriptWith("这是改写后的正文：\n```markdown\n# 贵州茅台\n\n渠道库存降到 1.5 个月。\n```");
    const onApply = vi.fn();
    render(
      <KnowledgeChatPanel
        notePath="研报/茅台.md"
        noteContent={"# 贵州茅台\n\n渠道库存偏低。"}
        noteHash="hash-abc"
        modelId="fixture-model"
        onApply={onApply}
      />,
    );

    // 仅知识检索的说明始终在。
    expect(screen.getByText("仅知识检索")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "润色改写这篇笔记" }));
    await waitFor(() => expect(h.assistant).toHaveBeenCalledTimes(1));
    expect(h.assistant).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "润色改写这篇笔记",
        notePath: "研报/茅台.md",
        noteContent: "# 贵州茅台\n\n渠道库存偏低。",
        noteHash: "hash-abc",
        modelId: "fixture-model",
      }),
    );
    // 一次性会话被登记为「不是任务」。
    expect(h.mark).toHaveBeenCalledWith("qa1");

    // 用户消息 + 助手回答都进入消息流。
    expect(await screen.findByText("润色改写这篇笔记")).toBeInTheDocument();
    expect(await screen.findByText(/渠道库存降到 1\.5 个月/)).toBeInTheDocument();

    // 从代码块提取改写并可一键应用。
    const apply = await screen.findByRole("button", { name: "应用到当前笔记" });
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledWith("# 贵州茅台\n\n渠道库存降到 1.5 个月。");
  });

  it("失败时如实报错，不伪造回答", async () => {
    h.assistant.mockRejectedValue(new Error("model_auth_missing: 模型提供商尚未认证"));
    render(
      <KnowledgeChatPanel notePath="a.md" noteContent="# A" noteHash="h" onApply={() => {}} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "总结这篇笔记的要点" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("model_auth_missing");
    expect(screen.queryByRole("button", { name: "应用到当前笔记" })).toBeNull();
  });
});
