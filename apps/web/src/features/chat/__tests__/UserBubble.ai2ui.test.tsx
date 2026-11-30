import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { UserBubble } from "../UserBubble";
import type { ChatMessage } from "@/features/chat/state/session-store";

const message: ChatMessage = {
  id: "u",
  role: "user",
  complete: true,
  parts: [
    {
      kind: "ai2ui_action",
      action: { surfaceId: "s1", name: "筛选条件", kind: "submit", data: { "/region": "华东" } },
      text: "提交了『筛选条件』：region=华东",
    },
  ],
  meta: { timestamp: Date.now() },
};

describe("§8 M2-6 AI2UI 提交胶囊", () => {
  it("renders the submit capsule and its actions", () => {
    render(<UserBubble message={message} />);
    expect(screen.getByText("✳ 提交了『筛选条件』：region=华东")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "复制" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
  });
});
