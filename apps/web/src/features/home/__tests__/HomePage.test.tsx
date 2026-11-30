import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { HomePage } from "../HomePage";
import { useSessionsStore } from "@/features/sessions/state/sessions-store";

const base = {
  onSend: vi.fn(),
  streaming: false,
  apiReady: true,
  onOpenSettings: vi.fn(),
  onPlaceholder: vi.fn(),
};

describe("HomePage §9.2 首页/空会话", () => {
  beforeEach(() => {
    useSessionsStore.setState({ independent: [], workspaceSessions: {} });
  });

  it("空态只保留：问候 + 输入卡 + 最多 4 张启动建议 + 最近任务入口", () => {
    render(<HomePage {...base} />);
    // 问候/标题。
    expect(screen.getByText("OpenBuddy")).toBeInTheDocument();
    expect(screen.getByText("你的职场超能力")).toBeInTheDocument();
    // 居中输入卡（同一个 Composer）。
    expect(screen.getByRole("textbox")).toBeInTheDocument();
    // 启动建议 ≤ 4 张。
    const cards = screen.getAllByTestId("startup-suggestion");
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.length).toBeLessThanOrEqual(4);
    // 最近任务入口（空态提示，不留空白）。
    expect(screen.getByRole("region", { name: "最近任务" })).toBeInTheDocument();
    expect(screen.getByText(/还没有任务/)).toBeInTheDocument();
  });

  it("启动建议最多 4 张", () => {
    render(<HomePage {...base} />);
    expect(screen.getAllByTestId("startup-suggestion").length).toBeLessThanOrEqual(4);
  });

  it("点击启动建议把 prompt 填入输入框并保留可编辑（不直接发送）", async () => {
    const onSend = vi.fn();
    render(<HomePage {...base} onSend={onSend} />);
    // 日常办公首个分类 = 文档处理 → 首个模板「财报分析全流程」。
    fireEvent.click(screen.getByText("财报分析全流程"));
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    await waitFor(() => expect(input.value).toContain("财报分析"));
    // 只填入，不发送。
    expect(onSend).not.toHaveBeenCalled();
  });

  it("切换场景 tab 更换副标题与建议列表", () => {
    render(<HomePage {...base} />);
    expect(screen.getByText("你的职场超能力")).toBeInTheDocument();
    expect(screen.getByText("财报分析全流程")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /代码开发/ }));
    expect(screen.getByText("你的开发超能力")).toBeInTheDocument();
    expect(screen.queryByText("财报分析全流程")).toBeNull();
    expect(screen.getByText("代码审查")).toBeInTheDocument();
  });

  it("最近任务按更新时间排序、最多 3 条，点击可打开", () => {
    useSessionsStore.setState({
      independent: [
        { sessionId: "s-old", title: "旧任务", cwd: "", updatedAt: "2026-01-01T00:00:00.000Z" } as never,
        { sessionId: "s-new", title: "新任务", cwd: "/w/openbuddy", updatedAt: "2026-11-21T12:00:00.000Z" } as never,
        { sessionId: "s-3", title: "任务三", cwd: "", updatedAt: "2026-11-20T00:00:00.000Z" } as never,
        { sessionId: "s-4", title: "任务四", cwd: "", updatedAt: "2026-11-19T00:00:00.000Z" } as never,
      ],
    });
    const onOpenSession = vi.fn();
    render(<HomePage {...base} onOpenSession={onOpenSession} />);

    const items = screen.getAllByRole("button", { name: /任务/ });
    expect(items[0]).toHaveTextContent("新任务");
    // 最近 3 条：按更新时间，最旧的「旧任务」不展示。
    expect(items).toHaveLength(3);
    expect(screen.queryByText("旧任务")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /新任务/ }));
    expect(onOpenSession).toHaveBeenCalledWith("s-new", "/w/openbuddy");
  });

  it("「查看全部」打开任务搜索", () => {
    useSessionsStore.setState({
      independent: [{ sessionId: "s1", title: "任务一", cwd: "", updatedAt: "2026-11-21T12:00:00.000Z" } as never],
    });
    const onOpenSearch = vi.fn();
    render(<HomePage {...base} onOpenSearch={onOpenSearch} />);
    fireEvent.click(screen.getByRole("button", { name: "查看全部" }));
    expect(onOpenSearch).toHaveBeenCalled();
  });

  it("未配置模型时显示可关闭的引导，关闭后仍可看到场景 tab", () => {
    render(<HomePage {...base} apiReady={false} />);
    expect(screen.getByRole("region", { name: "快速开始" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "配置模型" }));
    expect(base.onOpenSettings).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "暂不配置" }));
    expect(screen.queryByRole("region", { name: "快速开始" })).toBeNull();
    expect(screen.getByRole("tab", { name: "日常办公" })).toBeInTheDocument();
  });

  it("模型已就绪时不显示首次引导", () => {
    render(<HomePage {...base} apiReady={true} />);
    expect(screen.queryByRole("region", { name: "快速开始" })).toBeNull();
  });
});
