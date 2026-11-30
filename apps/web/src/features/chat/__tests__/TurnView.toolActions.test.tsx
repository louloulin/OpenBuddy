import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@openbuddy/ui/ThemeProvider";
import { TurnView } from "../TurnView";
import { ArtifactsContext } from "../ArtifactCards";
import type { ArtifactsApi } from "../artifact-api";
import { useUiPrefs } from "@/app/state/ui-prefs-store";
import type { ChatMessage } from "@/features/chat/state/session-store";

vi.mock("@/shared/ui/AppDialog", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, appConfirm: vi.fn(async () => true) };
});

const now = Date.now();
const user: ChatMessage = { id: "u", role: "user", complete: true, parts: [{ kind: "text", text: "改个文件" }], meta: { timestamp: now - 12_000 } };
const messagesWith = (toolCallId: string): ChatMessage[] => [
  {
    id: "a1", role: "assistant", complete: true, meta: { timestamp: now - 1_000, model: "fixture" },
    parts: [
      { kind: "tool_call", contentIndex: 0, toolCall: { toolCallId, title: "write", kind: "write", status: "completed", content: [], rawInput: { path: "/w/a.ts", content: "new line" } } },
      { kind: "text", text: "已写入。", contentIndex: 1 },
    ],
  },
];
const messages = messagesWith("t1");

function api(toolCallId = "t1"): ArtifactsApi {
  return {
    all: [{ path: "/w/a.ts", status: "modified", toolCallIds: [toolCallId], added: 1, removed: 0, firstAt: 1, lastAt: 2, exists: true, size: 8 }],
    open: vi.fn(), openChanges: vi.fn(), openList: vi.fn(), addToChat: vi.fn(), export: vi.fn(), revert: vi.fn(),
  };
}

beforeEach(() => {
  act(() => useUiPrefs.getState().setPrefs({ conciseMode: false, followupSuggestions: false }));
});

describe("§7.6 工具详情回调接线", () => {
  it("opens the file and the changes view from a diff", () => {
    const a = api();
    render(
      <ThemeProvider>
        <ArtifactsContext.Provider value={a}>
          <TurnView messages={messages} user={user} running={false} isLast sessionId="s" />
        </ArtifactsContext.Provider>
      </ThemeProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /写入文件 \/w\/a\.ts 完成/ }));
    fireEvent.click(screen.getByTitle("打开：/w/a.ts"));
    expect(a.open).toHaveBeenCalledWith("/w/a.ts");
    fireEvent.click(screen.getByRole("button", { name: "查看完整变更" }));
    expect(a.openChanges).toHaveBeenCalledWith("/w/a.ts");
  });

  it("offers 撤销此改动 and calls revert with the tool id", async () => {
    const a = api("t2");
    render(
      <ThemeProvider>
        <ArtifactsContext.Provider value={a}>
          <TurnView messages={messagesWith("t2")} user={user} running={false} isLast sessionId="s" />
        </ArtifactsContext.Provider>
      </ThemeProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /写入文件 \/w\/a\.ts 完成/ }));
    fireEvent.click(screen.getByRole("button", { name: "撤销此改动" }));
    await waitFor(() => expect(a.revert).toHaveBeenCalledWith(["t2"], [expect.objectContaining({ path: "/w/a.ts" })]));
  });
});
