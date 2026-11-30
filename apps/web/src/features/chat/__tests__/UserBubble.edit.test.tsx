import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { UserBubble } from "../UserBubble";
import type { ChatMessage } from "@/features/chat/state/session-store";

const message: ChatMessage = {
  id: "u",
  role: "user",
  complete: true,
  parts: [{ kind: "text", text: "原始提问" }],
  meta: { timestamp: Date.now() - 5_000 },
};

describe("§7.7 用户气泡编辑重发", () => {
  it("hover action 编辑 opens the in-place editor; Shift+Enter keeps editing, ⌘Enter sends", () => {
    const onEdit = vi.fn();
    render(<UserBubble message={message} onEdit={onEdit} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const input = screen.getByLabelText("编辑提问") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "改过的提问" } });

    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(onEdit).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter", metaKey: true });
    expect(onEdit).toHaveBeenCalledWith("改过的提问", true);
  });

  it("Esc cancels the edit without sending", () => {
    const onEdit = vi.fn();
    render(<UserBubble message={message} onEdit={onEdit} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.keyDown(screen.getByLabelText("编辑提问"), { key: "Escape" });
    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("编辑提问")).toBeNull();
  });
});
