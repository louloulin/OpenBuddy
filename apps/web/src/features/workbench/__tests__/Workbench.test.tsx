import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ArtifactInfo } from "@openbuddy/client/agent-client";
import { agentResolvePermission, checkpointList, checkpointRead, turnRevert } from "@openbuddy/client/agent-client";
import { invoke } from "@openbuddy/client/ipc";
import { Workbench } from "../Workbench";
import { ArtifactCards, type ArtifactsApi } from "../../chat/ArtifactCards";
import { PermissionCard } from "../../approvals/PermissionDialog";
import { revertToolCalls } from "../revert";
import { parseUserText, withModeInstruction } from "@openbuddy/chat-core/user-text";
import { useExtensionUiStore } from "@/features/approvals/state/extension-ui-store";
import { useSessionStore, type ChatMessage } from "@/features/chat";
import { previewUrl } from "@openbuddy/client/agent-client";
import { scrollChatToMessage } from "@/features/commands";
import { ThemeProvider } from "@openbuddy/ui/ThemeProvider";
import type { ReactElement } from "react";
const themed = (ui: ReactElement) => <ThemeProvider>{ui}</ThemeProvider>;

vi.mock("@openbuddy/client/ipc", () => ({
  invoke: vi.fn(async (command: string) => (command === "read_text_file" ? "# Report\n\nhello" : command === "read_dir" ? [] : null)),
  save: vi.fn(),
  listen: vi.fn(async () => () => {}),
  hasPreloadBridge: () => true,
}));
vi.mock("@openbuddy/client/agent-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@openbuddy/client/agent-client")>();
  return {
    ...actual,
    agentResolvePermission: vi.fn(async () => {}),
    turnRevert: vi.fn(async () => ({ restored: ["/w/a.md"], conflicts: [] })),
    checkpointList: vi.fn(async () => []),
    checkpointRead: vi.fn(),
    checkpointRestore: vi.fn(),
    computerUseStatus: vi.fn(async () => ({ enabled: true, available: true, reason: null, platform: "darwin", grants: ["Safari"], busy: false })),
    computerUseHistory: vi.fn(async () => []),
    computerUseSetEnabled: vi.fn(async () => ({ enabled: true, available: true, reason: null, platform: "darwin", grants: ["Safari"], busy: false })),
    computerUseStop: vi.fn(async () => ({ stopped: true })),
  };
});
vi.mock("../../../shared/ui/AppDialog", () => ({ appConfirm: vi.fn(async () => true), appConfirmWithOption: vi.fn(async () => ({ ok: true, checked: true })) }));
vi.mock("@/features/commands", () => ({ scrollChatToTop: vi.fn(() => true), scrollChatToMessage: vi.fn(() => true) }));

const art = (path: string, status: ArtifactInfo["status"] = "created", extra: Partial<ArtifactInfo> = {}): ArtifactInfo => ({
  path, status, toolCallIds: [`t:${path}`], added: 3, removed: status === "created" ? 0 : 1, firstAt: Date.now(), lastAt: Date.now(), exists: true, size: 2048, ...extra,
});

const toolCall = (id: string, kind = "write") => ({ toolCallId: id, title: kind, kind, status: "completed" as const, content: [] });
const turnMessages: ChatMessage[] = [
  { id: "u1", role: "user", complete: true, parts: [{ kind: "text", text: "做周报" }] },
  { id: "a1", role: "assistant", complete: true, parts: [{ kind: "tool_call", toolCall: toolCall("t1") }] },
  { id: "u2", role: "user", complete: true, parts: [{ kind: "text", text: "再改一下" }] },
  { id: "a2", role: "assistant", complete: true, parts: [{ kind: "tool_call", toolCall: toolCall("t2", "edit") }] },
];

beforeEach(() => { vi.clearAllMocks(); useSessionStore.setState({ messages: [] }); });

describe("工作台", () => {
  const base = {
    sessionId: "s1", cwd: "/w", version: 1, toolCall: null, onClose: vi.fn(), onRefresh: vi.fn(),
    onAddToChat: vi.fn(), onAskEdit: vi.fn(), onToast: vi.fn(),
  };

  it("lists only artifacts and opens one in its own tab without losing the list", async () => {
    render(themed(<Workbench {...base} artifacts={[art("/w/docs/report.md"), art("/w/src/a.ts", "modified")]} focus={{ kind: "list" }} />));
    expect(screen.getByText("report.md")).toBeInTheDocument();
    expect(screen.getByText("新建")).toBeInTheDocument();
    expect(screen.getByText("修改")).toBeInTheDocument();
    fireEvent.click(screen.getByText("report.md"));
    expect(await screen.findByRole("tab", { name: "report.md" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("read_text_file", expect.objectContaining({ path: "/w/docs/report.md" })));
    // The list tab is still there.
    fireEvent.click(screen.getByRole("tab", { name: /产物/ }));
    expect(screen.getByText("a.ts")).toBeInTheDocument();
  });

  it("shows the empty-state start page with actions and recent artifacts", () => {
    render(<Workbench {...base} artifacts={[]} focus={{ kind: "list" }} />);
    expect(screen.getByText("产物工作区")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打开文件夹" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "浏览文件" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打开终端" })).toBeInTheDocument();
    expect(screen.getByText("最近产物")).toBeInTheDocument();
  });

  it("keeps fixed categories and folds changes into the artifact tab", async () => {
    const { rerender } = render(themed(<Workbench {...base} artifacts={[art("/w/a.md")]} focus={{ kind: "changes", path: "/w/a.md" }} />));
    // 变更不再是独立 tab；focus 落到产物 tab 并内嵌变更页。
    expect(screen.getByRole("tab", { name: /产物/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("tab", { name: "变更" })).toBeNull();
    expect(screen.getByRole("button", { name: "← 返回产物" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "文件" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "大纲" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "浏览器" })).toBeInTheDocument();
    rerender(themed(<Workbench {...base} artifacts={[art("/w/a.md")]} focus={{ kind: "file", path: "/w/a.md" }} />));
    expect(await screen.findByRole("tab", { name: "a.md" })).toHaveAttribute("aria-selected", "true");
  });

  it("opens the right-side browser dock from the 浏览器 tab", async () => {
    render(themed(<Workbench {...base} artifacts={[]} focus={{ kind: "browser" }} />));
    expect(screen.getByRole("tab", { name: "浏览器" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("region", { name: "浏览器" })).toBeInTheDocument();
  });

  it("opens the right-side computer dock from the 电脑 tab", async () => {
    render(themed(<Workbench {...base} artifacts={[]} focus={{ kind: "computer" }} />));
    expect(screen.getByRole("tab", { name: "电脑" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("region", { name: "电脑" })).toBeInTheDocument();
  });

  it("groups artifacts by turn, shows version count, and routes 定位到回合", () => {
    useSessionStore.setState({ messages: turnMessages });
    const onLocateTurn = vi.fn();
    const onToast = vi.fn();
    render(themed(<Workbench {...base} artifacts={[
      art("/w/report.md", "created", { toolCallIds: ["t2", "t1"] }),
      art("/w/a.md", "created", { toolCallIds: ["t1"] }),
    ]} focus={{ kind: "list" }} onLocateTurn={onLocateTurn} onToast={onToast} />));
    // 新回合在前；每个产物带版本数。
    expect(screen.getByText(/再改一下/)).toBeInTheDocument();
    expect(screen.getByText(/做周报/)).toBeInTheDocument();
    expect(screen.getByText("v2")).toBeInTheDocument();
    expect(screen.getByText("v1")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "定位到回合" })[0]);
    expect(onLocateTurn).toHaveBeenCalledWith(expect.objectContaining({ path: "/w/report.md" }));
  });

  it("lists questions and activity groups in the outline tab", () => {
    useSessionStore.setState({ messages: turnMessages });
    const onLocateMessage = vi.fn();
    render(themed(<Workbench {...base} artifacts={[]} focus={{ kind: "list" }} onLocateMessage={onLocateMessage} />));
    fireEvent.click(screen.getByRole("tab", { name: "大纲" }));
    expect(screen.getByLabelText("提问导航")).toBeInTheDocument();
    expect(screen.getByLabelText("活动组")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: /做周报/ })[0]);
    expect(onLocateMessage).toHaveBeenCalledWith("u1");
  });

  it("defaults 定位到回合 and 大纲 to the shared chat scroller (§11)", () => {
    useSessionStore.setState({ messages: turnMessages });
    const onToast = vi.fn();
    const { rerender } = render(themed(<Workbench {...base} artifacts={[art("/w/report.md", "created", { toolCallIds: ["t2"] })]} focus={{ kind: "list" }} onToast={onToast} />));
    fireEvent.click(screen.getByRole("button", { name: "定位到回合" }));
    expect(scrollChatToMessage).toHaveBeenCalledWith("a2");
    rerender(themed(<Workbench {...base} artifacts={[]} focus={{ kind: "list" }} onToast={onToast} />));
    fireEvent.click(screen.getByRole("tab", { name: "大纲" }));
    fireEvent.click(screen.getAllByRole("button", { name: /做周报/ })[0]);
    expect(scrollChatToMessage).toHaveBeenCalledWith("u1");
  });
});

describe("全屏与版本条 (§10.5)", () => {
  const base = {
    sessionId: "s1", cwd: "/w", version: 1, toolCall: null, onClose: vi.fn(), onRefresh: vi.fn(),
    onAddToChat: vi.fn(), onAskEdit: vi.fn(), onToast: vi.fn(),
  };

  it("Esc exits fullscreen and returns focus to the toggle", async () => {
    render(themed(<Workbench {...base} artifacts={[art("/w/a.md")]} focus={{ kind: "list" }} />));
    fireEvent.click(screen.getByRole("button", { name: "全屏" }));
    const aside = screen.getByLabelText("工作台");
    expect(aside.className).toContain("bench--full");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(aside.className).not.toContain("bench--full"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "全屏" })));
  });

  it("shows the version bar and opens history from a version chip", async () => {
    vi.mocked(checkpointList).mockResolvedValueOnce([
      { id: "c1", path: "/w/a.md", before: null, after: "h1", at: 1, source: "tool" },
      { id: "c2", path: "/w/a.md", before: "h1", after: "h2", at: 2, source: "tool" },
    ]);
    render(themed(<Workbench {...base} artifacts={[art("/w/a.md")]} focus={{ kind: "file", path: "/w/a.md" }} />));
    expect(await screen.findByRole("group", { name: "版本 2 个" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "v2" }));
    expect(await screen.findByText("版本历史")).toBeInTheDocument();
  });

  it("compares the last two versions in place (§10.4)", async () => {
    vi.mocked(checkpointList).mockResolvedValueOnce([
      { id: "c1", path: "/w/a.md", before: null, after: "h1", at: 1, source: "tool" },
      { id: "c2", path: "/w/a.md", before: "h1", after: "h2", at: 2, source: "tool" },
    ]);
    vi.mocked(checkpointRead)
      .mockResolvedValueOnce({ text: "旧内容", binary: false, size: 3 })
      .mockResolvedValueOnce({ text: "新内容", binary: false, size: 3 });
    render(themed(<Workbench {...base} artifacts={[art("/w/a.md")]} focus={{ kind: "file", path: "/w/a.md" }} />));
    fireEvent.click(await screen.findByRole("button", { name: "与上一版对比" }));
    expect(await screen.findByLabelText("与上一版对比")).toBeInTheDocument();
    expect(await screen.findByText("旧内容")).toBeInTheDocument();
    expect(screen.getByText("新内容")).toBeInTheDocument();
  });
});

describe("回合内产物卡片", () => {
  it("shows up to 3 cards, the rest as a count, and routes clicks", () => {
    const api: ArtifactsApi = { all: [], open: vi.fn(), openChanges: vi.fn(), openList: vi.fn(), revert: vi.fn() };
    const items = [art("/w/1.md"), art("/w/2.zip", "modified"), art("/w/3.csv"), art("/w/4.json")];
    render(themed(<ArtifactCards items={items} total={9} api={api} />));
    expect(screen.queryByText("4.json")).not.toBeInTheDocument();
    expect(screen.getByText(/还有 1 个 · 查看所有产物（9）/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("1.md"));
    expect(api.open).toHaveBeenCalledWith("/w/1.md");
    fireEvent.click(screen.getByText("查看变更"));
    expect(api.openChanges).toHaveBeenCalledWith("/w/2.zip");
  });

  it("previews new files inline (§10.1): content in the chat, edits stay one row", async () => {
    const api: ArtifactsApi = { all: [], open: vi.fn(), openChanges: vi.fn(), openList: vi.fn(), revert: vi.fn() };
    const { container } = render(themed(<ArtifactCards items={[art("/w/report.md"), art("/w/page.html"), art("/w/a.zip", "modified")]} total={3} api={api} />));
    expect(container.querySelectorAll("[data-inline-artifact]")).toHaveLength(2);
    expect(await screen.findByRole("heading", { name: "Report" })).toBeInTheDocument();
    const frame = container.querySelector("[data-inline-artifact='/w/page.html'] iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("src")).toBe(previewUrl("/w/page.html"));
    // The edited file (a non-previewable binary) is a compact row, not a preview.
    expect(container.querySelector("[data-inline-artifact='/w/a.zip']")).toBeNull();
    expect(screen.getByText("查看变更")).toBeInTheDocument();
    // html: switch to code view.
    const card = container.querySelector<HTMLElement>("[data-inline-artifact='/w/page.html']")!;
    fireEvent.click(card.querySelector<HTMLElement>("[role=tab][aria-selected=false]")!);
    await waitFor(() => expect(card.querySelector("iframe")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "在工作区打开 report.md" }));
    expect(api.open).toHaveBeenCalledWith("/w/report.md");
  });

  it("shows at most 2 previews when the turn made more than 3 files", () => {
    const api: ArtifactsApi = { all: [], open: vi.fn(), openChanges: vi.fn(), openList: vi.fn(), revert: vi.fn() };
    const { container } = render(themed(<ArtifactCards items={[art("/w/1.md"), art("/w/2.md"), art("/w/3.md"), art("/w/4.md")]} total={4} api={api} />));
    expect(container.querySelectorAll("[data-inline-artifact]")).toHaveLength(2);
    expect(screen.getByText("3.md")).toBeInTheDocument();
    expect(screen.getByText(/还有 1 个/)).toBeInTheDocument();
  });
});

describe("审批卡", () => {
  const request = (extra = {}) => ({
    requestId: "r1", sessionId: "s1", toolCallId: "t1", toolKind: "bash" as const, title: "bash", rawInput: { command: "rm -rf out" },
    options: [{ optionId: "allow", kind: "allow_once", name: "允许本次" }, { optionId: "allow_session", kind: "allow_always", name: "本任务允许" }, { optionId: "deny", kind: "reject_once", name: "拒绝" }],
    ...extra,
  });

  it("denies with a reason the agent receives", async () => {
    render(<PermissionCard request={request() as never} />);
    fireEvent.click(screen.getByText("拒绝并说明…"));
    fireEvent.change(screen.getByPlaceholderText(/为什么拒绝/), { target: { value: "先备份" } });
    fireEvent.keyDown(screen.getByPlaceholderText(/为什么拒绝/), { key: "Enter" });
    await waitFor(() => expect(agentResolvePermission).toHaveBeenCalledWith("r1", { optionId: "deny", reason: "先备份" }));
  });

  it("asks harder for deletions and offers 始终允许 only when the engine does", () => {
    const { unmount } = render(<PermissionCard request={request({ destructive: { command: "rm -rf out", paths: ["out"] } }) as never} />);
    expect(screen.getByText("Buddy 想删除文件，需要你确认")).toBeInTheDocument();
    expect(screen.getByText("允许删除")).toBeInTheDocument();
    expect(screen.queryByText("始终允许")).not.toBeInTheDocument();
    unmount();
    render(<PermissionCard request={request({ rawInput: { path: "a.md" }, toolKind: "write", options: [...request().options, { optionId: "allow_always", kind: "allow_always", name: "始终允许" }] }) as never} />);
    fireEvent.click(screen.getByText("始终允许"));
    expect(agentResolvePermission).toHaveBeenCalledWith("r1", { optionId: "allow_always", reason: undefined });
  });

  it("Esc denies", async () => {
    render(<PermissionCard request={request() as never} />);
    fireEvent.keyDown(screen.getByText("允许本次"), { key: "Escape" });
    await waitFor(() => expect(agentResolvePermission).toHaveBeenCalledWith("r1", { optionId: "deny", reason: undefined }));
  });
});

describe("还原 / 模式 / 扩展状态", () => {
  it("reverts and reports what happened", async () => {
    const onToast = vi.fn();
    const onChanged = vi.fn();
    await revertToolCalls("s1", ["t1"], { onToast, onChanged });
    expect(turnRevert).toHaveBeenCalledWith("s1", ["t1"]);
    expect(onToast).toHaveBeenCalledWith("已还原 1 个文件");
    expect(onChanged).toHaveBeenCalled();
  });

  it("hides the mode instruction from the bubble but remembers the mode", () => {
    const sent = withModeInstruction("整理一下 README", "plan");
    expect(sent).toContain("<openbuddy-plan-mode>");
    expect(parseUserText(sent)).toMatchObject({ text: "整理一下 README", mode: "plan" });
    expect(withModeInstruction("x", "craft")).toBe("x");
    expect(parseUserText("<!--EXPERT_PERSONA_BEGIN-->p<!--EXPERT_PERSONA_END-->" + withModeInstruction("问题", "ask"))).toMatchObject({ text: "问题", mode: "ask" });
  });

  it("keeps the working message on setWorkingVisible(true) and clears it on null", () => {
    act(() => useExtensionUiStore.getState().apply({ sessionId: "e", kind: "working", message: "索引中" }));
    act(() => useExtensionUiStore.getState().apply({ sessionId: "e", kind: "working", visible: true }));
    expect(useExtensionUiStore.getState().sessions.e.working).toBe("索引中");
    act(() => useExtensionUiStore.getState().apply({ sessionId: "e", kind: "working", message: null }));
    expect(useExtensionUiStore.getState().sessions.e.working).toBeUndefined();
  });

  it("builds isolated preview URLs per path segment", () => {
    expect(previewUrl("/home/u/报告 1.html")).toBe("ob-preview://local/home/u/%E6%8A%A5%E5%91%8A%201.html");
    expect(previewUrl("C:\\Users\\a.pdf")).toBe("ob-preview://local/C%3A/Users/a.pdf");
  });
});
