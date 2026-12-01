import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@openbuddy/ui/ThemeProvider";
import type { Recommendation } from "@openbuddy/protocol/discover";
import { TurnView } from "../TurnView";
import { recommendationsOf } from "../RecommendCard";
import type { ChatMessage, ToolCallView } from "@/features/chat/state/session-store";

const recommendDismiss = vi.fn();
vi.mock("@openbuddy/client/api/discover", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recommendDismiss: (...args: unknown[]) => recommendDismiss(...args),
}));

const now = Date.now();
const user: ChatMessage = { id: "u", role: "user", complete: true, parts: [{ kind: "text", text: "帮我查邮件" }], meta: { timestamp: now - 5_000 } };
const recs: Recommendation[] = [
  { kind: "connector", id: "gmail", name: "Gmail", description: "还没连接，连上后就能直接读取", action: "connect", matched: ["邮件", "邮箱"] },
  { kind: "plugin", id: "make", name: "做成插件", description: "把这次的做法存成插件", action: "make_plugin", matched: ["以后都"], prompt: "把刚才这套做法做成插件" },
];
const toolCall = (list: Recommendation[]): ToolCallView => ({ toolCallId: "rec-1", title: "ob_recommend", kind: "ob_recommend", status: "completed", content: [{ type: "text", text: "已展示推荐卡" }], details: { query: "帮我查邮件", recommendations: list } });
const turn = (list = recs): ChatMessage => ({ id: "a", role: "assistant", complete: true, meta: { timestamp: now - 1_000, stopReason: "stop" }, parts: [{ kind: "tool_call", toolCall: toolCall(list) }, { kind: "text", text: "好的。" }] });
const view = (message: ChatMessage, props: Record<string, unknown> = {}) =>
  render(<ThemeProvider><TurnView messages={[message]} user={user} running={false} isLast sessionId="s" {...props} /></ThemeProvider>);

beforeEach(() => recommendDismiss.mockReset().mockResolvedValue({ dismissed: [] }));

describe("对话中推荐卡 (B2-8)", () => {
  it("未连接的连接器出卡，一次一张并可翻页", () => {
    view(turn());
    const card = screen.getByRole("complementary", { name: "推荐连接器 Gmail" });
    expect(card.textContent).toContain("还没连接");
    expect(card.textContent).toContain("与「邮件、邮箱」相关");
    expect(card.textContent).toContain("1 / 2");
    fireEvent.click(screen.getByRole("button", { name: "下一条推荐" }));
    expect(screen.getByRole("complementary", { name: "推荐插件 做成插件" })).toBeTruthy();
    expect(screen.getByRole("complementary").textContent).toContain("2 / 2");
  });

  it("连接器主按钮给出连接路径；做成插件把 prompt 放进输入框", () => {
    const onToast = vi.fn();
    const onInsertPrompt = vi.fn();
    view(turn(), { onToast, onInsertPrompt });
    fireEvent.click(screen.getByRole("button", { name: "去连接" }));
    expect(onToast).toHaveBeenCalledWith(expect.stringContaining("Gmail"));
    fireEvent.click(screen.getByRole("button", { name: "下一条推荐" }));
    fireEvent.click(screen.getByRole("button", { name: "做成插件" }));
    expect(onInsertPrompt).toHaveBeenCalledWith("把刚才这套做法做成插件");
  });

  it("「不再推荐」写进宿主并立即收起", async () => {
    view(turn());
    fireEvent.click(screen.getByRole("button", { name: "不再推荐" }));
    await waitFor(() => expect(recommendDismiss).toHaveBeenCalledWith("connector", "gmail"));
    await waitFor(() => expect(screen.getByRole("complementary", { name: "推荐插件 做成插件" })).toBeTruthy());
    expect(screen.queryByRole("button", { name: "下一条推荐" })).toBeNull();
  });

  it("recommendationsOf 取最后一次 ob_recommend", () => {
    const first = toolCall([{ kind: "skill", id: "a", name: "A", action: "enable", matched: [] }]);
    const last = toolCall(recs);
    expect(recommendationsOf([first, last])).toEqual(recs);
    expect(recommendationsOf([{ ...last, status: "in_progress" }])).toEqual([]);
  });
});
