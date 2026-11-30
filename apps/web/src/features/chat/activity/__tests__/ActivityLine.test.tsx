import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@openbuddy/ui/ThemeProvider";
import { groupParts, type ActivityGroup } from "@openbuddy/chat-core/activity-group";
import type { MessagePart, ToolCallView } from "@openbuddy/chat-core/transcript";
import { ActivityLine } from "../ActivityLine";

function tool(kind: string, status: ToolCallView["status"] = "completed", rawInput?: unknown, durationMs?: number): MessagePart {
  return { kind: "tool_call", toolCall: { toolCallId: `t-${kind}-${status}`, title: kind, kind, status, content: [], rawInput, durationMs } };
}
const think = (text: string): MessagePart => ({ kind: "thought", text });

function firstGroup(parts: MessagePart[]): ActivityGroup {
  return groupParts(parts).find((segment): segment is ActivityGroup => segment.kind === "activity")!;
}
function view(group: ActivityGroup, props: Partial<Parameters<typeof ActivityLine>[0]> = {}) {
  return render(
    <ThemeProvider>
      <ActivityLine group={group} running={false} {...props} />
    </ThemeProvider>,
  );
}

afterEach(() => vi.useRealTimers());

describe("§7.1 ActivityLine", () => {
  it("collapses to one summary line and expands the steps on click", () => {
    const group = firstGroup([think("先看看"), tool("bash", "completed", { command: "echo hi" }, 900)]);
    view(group, { defaultOpen: false });
    const head = screen.getByRole("button", { name: /已完成/ });
    expect(head).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("echo hi")).toBeNull();
    fireEvent.click(head);
    expect(head).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("echo hi")).toBeInTheDocument();
  });

  it("does not auto-collapse after the turn ends when the user expanded it", () => {
    vi.useFakeTimers();
    const group = firstGroup([tool("bash", "in_progress", { command: "npm test" })]);
    const { rerender } = view(group, { running: true, defaultOpen: false });
    const head = screen.getByRole("button", { name: /正在运行命令/ });
    expect(head).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(head);
    expect(head).toHaveAttribute("aria-expanded", "true");

    rerender(
      <ThemeProvider>
        <ActivityLine group={{ ...group, status: "done" }} running={false} defaultOpen={false} />
      </ThemeProvider>,
    );
    act(() => vi.advanceTimersByTime(800));
    expect(screen.getByRole("button", { name: /已完成/ })).toHaveAttribute("aria-expanded", "true");
  });

  it("shows the failed-step count in danger text", () => {
    const group = firstGroup([tool("read"), tool("bash", "failed")]);
    view(group, { defaultOpen: false });
    const head = screen.getByRole("button", { name: /完成，1 步失败/ });
    expect(head).toHaveTextContent("完成，1 步失败");
    expect(head.closest(".activityline")).toHaveAttribute("data-activity-status", "error");
  });

  it("keeps summary items in first-seen order", () => {
    const group = firstGroup([
      tool("read"),
      think("想一下"),
      tool("bash"),
      tool("read"),
      tool("task"),
    ]);
    view(group, { defaultOpen: false });
    const head = screen.getByRole("button", { name: /已完成/ });
    expect(head).toHaveAttribute("title", "读取 2 个文件 · 思考 1 次 · 运行 1 条命令 · 委派 1 个子任务");
  });
});
