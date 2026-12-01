import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ChatMessage } from "@openbuddy/chat-core/transcript";
import { TurnEvolutionNote, rememberedLines } from "../TurnEvolutionNote";

const api = vi.hoisted(() => ({ evolutionSignalsList: vi.fn(), memoryRememberUndo: vi.fn() }));
vi.mock("@openbuddy/client/agent-client", () => api);

const tool = (kind: string, status: "completed" | "failed", details: unknown) => ({
  kind: "tool_call" as const,
  toolCall: { toolCallId: `${kind}-${status}`, title: kind, kind, status, content: [], details },
});
const messages = [
  { id: "a1", role: "assistant", parts: [tool("ob_remember", "completed", { line: "- 用中文回答" }), tool("ob_remember", "failed", {}), tool("read", "completed", { line: "x" })] },
] as unknown as ChatMessage[];

beforeEach(() => {
  api.evolutionSignalsList.mockReset();
  api.memoryRememberUndo.mockReset();
  api.evolutionSignalsList.mockResolvedValue([
    { ts: "2026-11-30T00:00:00Z", kind: "turn", sessionId: "s1", turnId: "t1", refs: { memories: ["MEMORY.md"], lessons: ["先给结论"], skills: [], plugins: [] } },
  ]);
  api.memoryRememberUndo.mockResolvedValue({ removed: true });
});

describe("TurnEvolutionNote", () => {
  it("只统计成功写入的记忆行", () => {
    expect(rememberedLines(messages)).toEqual(["- 用中文回答"]);
  });

  it("显示已记住并可撤销，按回合拉取用到的经验", async () => {
    render(<TurnEvolutionNote messages={messages} sessionId="s1" turnKey="t1" />);
    expect(screen.getByTestId("turn-remembered").textContent).toContain("已记住 1 条");
    await waitFor(() => expect(screen.getByTestId("turn-used-lessons").textContent).toBe("用到经验：先给结论"));
    expect(api.evolutionSignalsList).toHaveBeenCalledWith({ sessionId: "s1", turnId: "t1" });
    fireEvent.click(screen.getByTestId("turn-remembered-undo"));
    await waitFor(() => expect(api.memoryRememberUndo).toHaveBeenCalledWith("- 用中文回答"));
    await waitFor(() => expect(screen.getByTestId("turn-remembered-undo").textContent).toBe("已撤销"));
  });

  it("撤销失败时提示", async () => {
    api.memoryRememberUndo.mockResolvedValue({ removed: false });
    const onToast = vi.fn();
    render(<TurnEvolutionNote messages={messages} sessionId="s1" turnKey="t1" onToast={onToast} />);
    fireEvent.click(screen.getByTestId("turn-remembered-undo"));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith("撤销失败"));
  });

  it("回合进行中或没有内容时不渲染", async () => {
    api.evolutionSignalsList.mockResolvedValue([]);
    const { container, rerender } = render(<TurnEvolutionNote messages={messages} sessionId="s1" turnKey="t1" running />);
    expect(container.innerHTML).toBe("");
    expect(api.evolutionSignalsList).not.toHaveBeenCalled();
    rerender(<TurnEvolutionNote messages={[]} sessionId="s1" turnKey="t1" />);
    await waitFor(() => expect(api.evolutionSignalsList).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });
});
