import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { TurnView } from "../TurnView";
import { ThemeProvider } from "@openbuddy/ui/ThemeProvider";
import { useUiPrefs } from "@/app/state/ui-prefs-store";
import type { ChatMessage } from "@/features/chat/state/session-store";

const now = Date.now();
const user: ChatMessage = { id: "u", role: "user", complete: true, parts: [{ kind: "text", text: "查一下" }], meta: { timestamp: now - 12_000 } };

function answer(parts: ChatMessage["parts"]): ChatMessage[] {
  return [{ id: "a1", role: "assistant", complete: true, meta: { timestamp: now - 1_000, model: "fixture" }, parts }];
}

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

const citeConfig = { customUrlSchemes: [{ scheme: "openbuddy-cite" }] };

describe("§7.7 引用来源", () => {
  it("renders source pills and turns [1] into an inline citation link", () => {
    const { container } = view(answer([
      {
        kind: "tool_call", contentIndex: 0,
        toolCall: { toolCallId: "t1", title: "web_search", kind: "web_search", status: "completed", content: [{ type: "text", text: "[官方文档](https://example.com/docs)" }] },
      },
      { kind: "text", text: "结论见 [1]。", contentIndex: 1 },
    ]), { markdownConfig: citeConfig });
    expect(container.querySelector(".turn-citations")).not.toBeNull();
    expect(screen.getByRole("button", { name: /官方文档/ })).toBeInTheDocument();
    const link = container.querySelector('a[href="openbuddy-cite:1"]');
    expect(link).not.toBeNull();
    expect(link).toHaveTextContent("1");
  });

  it("opens the citation popover from a source pill", () => {
    view(answer([
      {
        kind: "tool_call", contentIndex: 0,
        toolCall: { toolCallId: "t1", title: "web_search", kind: "web_search", status: "completed", content: [{ type: "text", text: "[官方文档](https://example.com/docs)" }] },
      },
      { kind: "text", text: "正文", contentIndex: 1 },
    ]), { markdownConfig: citeConfig });
    fireEvent.click(screen.getByRole("button", { name: /官方文档/ }));
    const dialog = screen.getByRole("dialog", { name: "来源 1" });
    expect(dialog).toHaveTextContent("example.com");
    expect(screen.getByRole("button", { name: "打开链接" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("§7.7 失败步骤重试", () => {
  it("offers 重试此步 for a failed read-only tool", () => {
    const onSendPrompt = vi.fn();
    view(answer([
      { kind: "tool_call", contentIndex: 0, toolCall: { toolCallId: "t1", title: "read", kind: "read", status: "failed", content: [{ type: "text", text: "ENOENT" }], rawInput: { path: "a.ts" } } },
      { kind: "text", text: "读取失败。", contentIndex: 1 },
    ]), { onSendPrompt });
    fireEvent.click(screen.getByRole("button", { name: /读取文件 a\.ts 失败/ }));
    const retry = screen.getByRole("button", { name: "重试此步" });
    fireEvent.click(retry);
    expect(onSendPrompt).toHaveBeenCalledTimes(1);
    expect(onSendPrompt.mock.calls[0][0]).toMatch(/重试上一条回答里失败的工具步骤/);
  });

  it("offers 让 AI 重新处理 for a failed side-effect tool", () => {
    const onSendPrompt = vi.fn();
    view(answer([
      { kind: "tool_call", contentIndex: 0, toolCall: { toolCallId: "t2", title: "bash", kind: "bash", status: "failed", content: [{ type: "text", text: "exit 1" }], rawInput: { command: "npm test" } } },
      { kind: "text", text: "命令失败。", contentIndex: 1 },
    ]), { onSendPrompt });
    fireEvent.click(screen.getByRole("button", { name: /执行命令 npm test 失败/ }));
    fireEvent.click(screen.getByRole("button", { name: "让 AI 重新处理" }));
    expect(onSendPrompt.mock.calls[0][0]).toMatch(/exit 1/);
  });
});

describe("§7.7 停止后继续", () => {
  it("shows a 继续 button that sends the unfinished steps", () => {
    const onSendPrompt = vi.fn();
    const messages: ChatMessage[] = [
      {
        id: "a1", role: "assistant", complete: true, meta: { timestamp: now - 1_000, model: "fixture", stopReason: "aborted" },
        parts: [
          { kind: "tool_call", contentIndex: 0, toolCall: { toolCallId: "t1", title: "read", kind: "read", status: "in_progress", content: [], rawInput: { path: "a.ts" } } },
          { kind: "text", text: "已停止。", contentIndex: 1 },
        ],
      },
    ];
    view(messages, { onSendPrompt });
    fireEvent.click(screen.getByRole("button", { name: "继续" }));
    expect(onSendPrompt).toHaveBeenCalledTimes(1);
    expect(onSendPrompt.mock.calls[0][0]).toMatch(/未完成的步骤/);
    expect(onSendPrompt.mock.calls[0][0]).toMatch(/read/);
  });
});
