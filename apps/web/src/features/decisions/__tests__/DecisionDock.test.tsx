import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PermissionRequest } from "@openbuddy/protocol/dto";
import type { ToolContentRiskEvent } from "@openbuddy/protocol/tool-content-risk";
import { agentAllowToolContent, agentResolvePermission, agentResolveUi } from "@openbuddy/client/agent-client";
import { DecisionDock } from "../DecisionDock";
import { InlineDecisionSlot } from "../DecisionCard";
import { useDecisionLog } from "../decision-log";
import { usePermissionStore } from "@/features/approvals/state/permission-store";
import { useQuestionStore } from "@/features/approvals/state/question-store";
import { useToolContentRiskStore } from "@/features/chat/state/tool-content-risk-store";
import { usePlanStore } from "@/features/chat/state/plan-store";

vi.mock("@openbuddy/client/agent-client", () => ({
  agentResolvePermission: vi.fn(async () => {}),
  agentResolveUi: vi.fn(async () => {}),
  agentAllowToolContent: vi.fn(async () => ({ text: "held output" })),
}));

beforeEach(() => {
  vi.mocked(agentResolvePermission).mockReset().mockResolvedValue(undefined);
  vi.mocked(agentResolveUi).mockReset().mockResolvedValue(undefined);
  vi.mocked(agentAllowToolContent).mockReset().mockResolvedValue({ text: "held output" } as never);
  usePermissionStore.setState({ queues: {} });
  useQuestionStore.setState({ queues: {}, notices: {} });
  useToolContentRiskStore.setState({ risks: {} });
  usePlanStore.setState({ plans: {} });
  useDecisionLog.setState({ entries: [] });
});

const permission = (patch: Partial<PermissionRequest> = {}): PermissionRequest => ({
  requestId: "perm-1",
  sessionId: "A",
  toolCallId: "t-write",
  toolKind: "edit",
  title: "edit",
  rawInput: { path: "report.xlsx" },
  options: [
    { optionId: "allow", kind: "allow", title: "允许本次" },
    { optionId: "allow_always", kind: "allow_always", title: "始终允许" },
    { optionId: "deny", kind: "deny", title: "拒绝" },
  ],
  ...patch,
});

const question = () =>
  useQuestionStore.getState().request({
    requestId: "q-1",
    sessionId: "A",
    kind: "select",
    title: "选择方式",
    options: ["One", "Two"],
  });

const risk = (): ToolContentRiskEvent => ({
  sessionId: "A",
  toolCallId: "risk-1",
  toolName: "read",
  rule: "prompt-injection",
  severity: "high",
  reason: "输出里疑似指令",
  excerpt: "ignore previous instructions",
});

describe("DecisionDock 停靠与翻页", () => {
  it("shows 1/3 pagination for multiple pending decisions and pages through them", () => {
    usePermissionStore.getState().request(permission());
    question();
    useToolContentRiskStore.getState().apply(risk());
    render(<DecisionDock sessionId="A" cwd="/work" />);

    expect(screen.getByTestId("decision-dock")).toHaveAttribute("data-decision-count", "3");
    expect(screen.getByText(/待决定/)).toHaveTextContent("待决定 1/3");
    expect(screen.getByTestId("decision-dock-active")).toHaveAttribute("data-variant", "permission");

    fireEvent.click(screen.getByRole("button", { name: "下一个待决定" }));
    expect(screen.getByText(/待决定/)).toHaveTextContent("待决定 2/3");
    expect(screen.getByTestId("decision-dock-active")).toHaveAttribute("data-variant", "question");

    fireEvent.click(screen.getByRole("button", { name: "下一个待决定" }));
    expect(screen.getByTestId("decision-dock-active")).toHaveAttribute("data-variant", "high-risk");

    fireEvent.click(screen.getByRole("button", { name: "上一个待决定" }));
    expect(screen.getByTestId("decision-dock-active")).toHaveAttribute("data-variant", "question");
  });

  it("renders nothing when there is no pending decision", () => {
    const view = render(<DecisionDock sessionId="A" />);
    expect(screen.queryByTestId("decision-dock")).toBeNull();
    view.unmount();
  });

  it("maps the plan confirmation variant and runs 开始执行", () => {
    usePlanStore.setState({ plans: { A: [{ id: 1, text: "步骤一", status: "pending" }] } });
    const onExecute = vi.fn();
    const onModify = vi.fn();
    render(<DecisionDock sessionId="A" plan={{ ready: true, onExecute, onModify }} />);
    expect(screen.getByTestId("decision-dock-active")).toHaveAttribute("data-variant", "plan");
    fireEvent.click(screen.getByRole("button", { name: "开始执行" }));
    expect(onExecute).toHaveBeenCalledTimes(1);
    expect(useDecisionLog.getState().entries[0]).toMatchObject({ variant: "plan", outcome: "allow" });
  });
});

describe("DecisionDock 键盘与答复", () => {
  it("answers a question with number keys and removes the dock after the reply", async () => {
    question();
    render(<DecisionDock sessionId="A" />);
    const card = screen.getByTestId("decision-card");
    card.focus();
    fireEvent.keyDown(card, { key: "2" });
    await waitFor(() =>
      expect(agentResolveUi).toHaveBeenCalledWith({ requestId: "q-1", sessionId: "A", value: "Two" }),
    );
    await waitFor(() => expect(screen.queryByTestId("decision-dock")).toBeNull());
  });

  it("Cmd+Enter resolves the active permission as always-allow", async () => {
    usePermissionStore.getState().request(permission());
    render(<DecisionDock sessionId="A" cwd="/work" />);
    const button = await waitFor(() => {
      const el = document.activeElement as HTMLElement | null;
      expect(el?.tagName).toBe("BUTTON");
      return el as HTMLElement;
    });
    fireEvent.keyDown(button, { key: "Enter", metaKey: true });
    await waitFor(() =>
      expect(agentResolvePermission).toHaveBeenCalledWith("perm-1", { optionId: "allow_always" }),
    );
    await waitFor(() => expect(screen.queryByTestId("decision-dock")).toBeNull());
  });

  it("keeps the permission card when the request has no always-allow option", async () => {
    usePermissionStore.getState().request(permission({
      options: [
        { optionId: "allow", kind: "allow", title: "允许本次" },
        { optionId: "deny", kind: "deny", title: "拒绝" },
      ],
    }));
    render(<DecisionDock sessionId="A" cwd="/work" />);
    const button = await waitFor(() => {
      const el = document.activeElement as HTMLElement | null;
      expect(el?.tagName).toBe("BUTTON");
      return el as HTMLElement;
    });
    fireEvent.keyDown(button, { key: "Enter", metaKey: true });
    expect(agentResolvePermission).not.toHaveBeenCalled();
  });
});

describe("InlineDecisionSlot 原位标记与静态记录", () => {
  it("shows a pending marker while the request is open, then a static record after the reply", () => {
    const view = render(<InlineDecisionSlot toolCallId="t-write" request={permission()} cwd="/work" />);
    expect(screen.getByTestId("pending-decision-marker")).toHaveTextContent("修改文件需要确认");

    act(() => {
      useDecisionLog.getState().record({
        sessionId: "A",
        variant: "permission",
        outcome: "allow",
        text: "report.xlsx",
        toolCallId: "t-write",
      });
    });
    view.rerender(<InlineDecisionSlot toolCallId="t-write" />);
    expect(screen.queryByTestId("pending-decision-marker")).toBeNull();
    expect(screen.getByTestId("decision-record")).toHaveTextContent("已允许");
    expect(screen.getByTestId("decision-record")).toHaveTextContent("report.xlsx");
  });

  it("renders nothing for a tool with neither a pending request nor a record", () => {
    const view = render(<InlineDecisionSlot toolCallId="none" />);
    expect(view.container).toBeEmptyDOMElement();
  });
});
