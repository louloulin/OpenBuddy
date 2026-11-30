import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { TurnView } from "../TurnView";
import { ThemeProvider } from "@openbuddy/ui/ThemeProvider";
import { useUiPrefs } from "@/app/state/ui-prefs-store";
import type { ChatMessage } from "@/features/chat/state/session-store";

const now = Date.now();
const user: ChatMessage = { id: "u", role: "user", complete: true, parts: [{ kind: "text", text: "给我个计划" }], meta: { timestamp: now - 12_000 } };

const listTurn: ChatMessage[] = [
  { id: "a1", role: "assistant", complete: true, meta: { timestamp: now - 1_000, model: "fixture" }, parts: [{ kind: "text", text: "1. 第一项\n2. 第二项", contentIndex: 0 }] },
];
const toolTurn: ChatMessage[] = [
  {
    id: "b1", role: "assistant", complete: true, meta: { timestamp: now - 1_000, model: "fixture" },
    parts: [
      { kind: "text", text: "先跑个命令。", contentIndex: 0 },
      { kind: "tool_call", contentIndex: 1, toolCall: { toolCallId: "t1", title: "bash", kind: "bash", status: "completed", content: [], rawInput: { command: "echo hi" } } },
    ],
  },
];

function view(messages: ChatMessage[], props: Record<string, unknown> = {}) {
  return render(
    <ThemeProvider>
      <TurnView messages={messages} user={user} running={false} isLast sessionId="s" onInsertPrompt={() => {}} {...props} />
    </ThemeProvider>,
  );
}

beforeEach(() => {
  act(() => useUiPrefs.getState().setPrefs({ conciseMode: false, followupSuggestions: true }));
});

describe("§7.3 回合尾与追问建议", () => {
  it("sends the clicked suggestion directly", () => {
    const onSendPrompt = vi.fn();
    view(listTurn, { onSendPrompt });
    const chip = screen.getByRole("button", { name: /先做第一项/ });
    fireEvent.click(chip);
    expect(onSendPrompt).toHaveBeenCalledWith("请先执行上面列表的第一项，并告诉我需要什么信息。");
  });

  it("does not generate follow-ups for edit/command turns", () => {
    view(toolTurn);
    expect(screen.queryByLabelText("下一步建议")).toBeNull();
    expect(screen.queryByRole("button", { name: /先做第一项/ })).toBeNull();
  });

  it("honours the setting that turns suggestions off", () => {
    act(() => useUiPrefs.getState().setPrefs({ followupSuggestions: false }));
    view(listTurn);
    expect(screen.queryByLabelText("下一步建议")).toBeNull();
  });

  it("renders the turn footer last with the elapsed time", () => {
    const { container } = view(listTurn);
    const footer = container.querySelector(".turn-footer");
    expect(footer).not.toBeNull();
    expect(footer!.querySelector(".turn-footer__time")).toHaveTextContent("用时 11s");
    // The action row lives inside the footer, after every other block.
    expect(footer!.querySelector(".turn__actions")).not.toBeNull();
  });
});
