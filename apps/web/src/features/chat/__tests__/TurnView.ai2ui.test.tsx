import { beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { TurnView } from "../TurnView";
import { ThemeProvider } from "@openbuddy/ui/ThemeProvider";
import { useUiPrefs } from "@/app/state/ui-prefs-store";
import type { ChatMessage } from "@/features/chat/state/session-store";
import type { Ai2uiSurface } from "@openbuddy/protocol/ai2ui";

const now = Date.now();
const user: ChatMessage = { id: "u", role: "user", complete: true, parts: [{ kind: "text", text: "给我一张卡片" }], meta: { timestamp: now - 12_000 } };

const surface = (surfaceId: string, text: string, title = "筛选卡片"): Ai2uiSurface => ({
  version: 1,
  surfaceId,
  title,
  root: "root",
  components: [{ id: "root", type: "Text", props: { text } }],
});

function renderTool(id: string, s: Ai2uiSurface, status: "completed" | "failed" = "completed", details: unknown = { ok: true, surface: s }): ChatMessage["parts"][number] {
  return {
    kind: "tool_call",
    contentIndex: 0,
    toolCall: { toolCallId: id, title: "ob_render_ui", kind: "ob_render_ui", status, content: [], details },
  } as ChatMessage["parts"][number];
}

function view(parts: ChatMessage["parts"]) {
  const messages: ChatMessage[] = [{ id: "a1", role: "assistant", complete: true, meta: { timestamp: now - 1_000, model: "fixture" }, parts }];
  return render(
    <ThemeProvider>
      <TurnView messages={messages} user={user} running={false} isLast sessionId="s" onInsertPrompt={() => {}} />
    </ThemeProvider>,
  );
}

beforeEach(() => {
  act(() => useUiPrefs.getState().setPrefs({ conciseMode: false, followupSuggestions: false }));
});

describe("§8 AI2UI 接入聊天流", () => {
  it("renders a successful ob_render_ui as a card, not an activity step", () => {
    const { container } = view([renderTool("r1", surface("s1", "卡片内容")), { kind: "text", text: "已完成。", contentIndex: 1 }]);
    expect(container.querySelector('[data-ai2ui-surface="s1"]')).not.toBeNull();
    expect(screen.getByText("卡片内容")).toBeInTheDocument();
    expect(container.querySelector(".activityline")).toBeNull();
  });

  it("keeps a failed render in the activity steps as 修正卡片格式", () => {
    view([
      renderTool("r2", surface("s1", "x"), "failed", { ok: false, errors: [{ code: "bad", message: "invalid" }] }),
      { kind: "text", text: "卡片失败了。", contentIndex: 1 },
    ]);
    expect(screen.getByText("修正卡片格式")).toBeInTheDocument();
    expect(document.querySelector("[data-ai2ui-surface]")).toBeNull();
  });

  it("collapses more than four cards behind 还有 N 张卡片", () => {
    const parts = [0, 1, 2, 3, 4].map((i) => renderTool(`r${i}`, surface(`s${i}`, `内容 ${i}`, `卡片 ${i}`)));
    view(parts);
    expect(document.querySelectorAll("[data-ai2ui-surface]")).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: "还有 1 张卡片" }));
    expect(document.querySelectorAll("[data-ai2ui-surface]")).toHaveLength(5);
  });

  it("keeps one card per surfaceId and notes the in-place update", () => {
    view([
      renderTool("r1", surface("s1", "旧内容", "筛选条件")),
      renderTool("r2", surface("s1", "新内容", "筛选条件")),
      { kind: "text", text: "已更新。", contentIndex: 1 },
    ]);
    expect(document.querySelectorAll('[data-ai2ui-surface="s1"]')).toHaveLength(1);
    expect(screen.getByText("新内容")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /已更新上方的『筛选条件』卡片/ })).toBeInTheDocument();
  });
});
