import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { UserBubble } from "../UserBubble";
import type { ChatMessage } from "@/features/chat/state/session-store";

const ts = Date.now();

const message: ChatMessage = {
  id: "u1",
  role: "user",
  complete: true,
  parts: [{ kind: "text", text: "帮我整理这个文件" }],
  meta: {
    timestamp: ts,
    skill: "演示",
    mode: "plan",
    attachments: ["/tmp/report.pdf"],
  },
} as ChatMessage;

describe("UserBubble 气泡与胶囊 (§7.5)", () => {
  it("技能/模式以胶囊展示，附件以胶囊展示文件名", () => {
    const { container } = render(<UserBubble message={message} onToast={vi.fn()} />);
    const bubble = container.querySelector(".msg__bubble");
    expect(bubble).not.toBeNull();
    expect(screen.getByText("技能 · 演示")).toHaveClass("msg__skill");
    expect(screen.getByText("想一想")).toHaveClass("msg__skill");
    expect(container.querySelector(".msg__chip .msg__chip-name")?.textContent).toBe("report.pdf");
  });

  it("时间随消息展示（hover 由 CSS 控制）", () => {
    const { container } = render(<UserBubble message={message} onToast={vi.fn()} />);
    const time = container.querySelector(".msg__actions .msg__time");
    expect(time).not.toBeNull();
    expect(time!.textContent?.trim()).not.toBe("");
  });
});
