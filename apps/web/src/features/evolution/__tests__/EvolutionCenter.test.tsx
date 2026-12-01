import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EvolutionCenter } from "../EvolutionCenter";

const api = vi.hoisted(() => ({
  evolutionCandidatesList: vi.fn(),
  evolutionCandidateDecide: vi.fn(),
  evolutionDistillRun: vi.fn(),
  evolutionHistoryList: vi.fn(),
  evolutionRevert: vi.fn(),
  evolutionSignalsList: vi.fn(),
}));
vi.mock("@openbuddy/client/agent-client", () => api);

const candidate = { id: "c1", kind: "lesson", title: "先给结论", summary: "回答开头先写结论", createdAt: "2026-11-30T00:00:00Z", status: "pending" };

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  api.evolutionCandidatesList.mockResolvedValue([candidate]);
  api.evolutionCandidateDecide.mockResolvedValue({ ok: true });
  api.evolutionDistillRun.mockResolvedValue({ created: 0, candidates: [] });
  api.evolutionHistoryList.mockResolvedValue([{ id: "h1", kind: "memory", title: "偏好中文", at: "2026-11-30T00:00:00Z", action: "added", revertible: true }]);
  api.evolutionRevert.mockResolvedValue({ ok: true });
  api.evolutionSignalsList.mockResolvedValue([{ ts: "2026-11-30T00:00:00Z", kind: "feedback", value: "up", refs: { memories: [], lessons: [], skills: [], plugins: [] } }]);
});

describe("EvolutionCenter", () => {
  it("只加载当前页签，切换后才拉其他页签", async () => {
    render(<EvolutionCenter />);
    await screen.findByText("先给结论");
    expect(api.evolutionCandidatesList).toHaveBeenCalledTimes(1);
    expect(api.evolutionCandidatesList).toHaveBeenCalledWith({ status: "pending" });
    expect(api.evolutionHistoryList).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("evolution-tab-skills"));
    await waitFor(() => expect(api.evolutionCandidatesList).toHaveBeenCalledWith({ kind: "skill" }));
    fireEvent.click(screen.getByTestId("evolution-tab-lessons"));
    await waitFor(() => expect(api.evolutionCandidatesList).toHaveBeenCalledWith({ kind: "lesson", status: "accepted" }));

    // 切回已访问的页签不重复请求
    fireEvent.click(screen.getByTestId("evolution-tab-pending"));
    expect(api.evolutionCandidatesList).toHaveBeenCalledTimes(3);
  });

  it("待确认可采纳，处理后立即移出列表", async () => {
    const onToast = vi.fn();
    render(<EvolutionCenter onToast={onToast} />);
    fireEvent.click(await screen.findByText("采纳"));
    await waitFor(() => expect(api.evolutionCandidateDecide).toHaveBeenCalledWith("c1", "accept"));
    await waitFor(() => expect(screen.queryByText("先给结论")).toBeNull());
    expect(screen.queryByText("采纳")).toBeNull();
    expect((await screen.findByTestId("evolution-empty")).textContent).toContain("暂时没有需要你确认的内容");
    expect(onToast).toHaveBeenCalledWith("已处理");
  });

  it("忽略同样立即移出待确认", async () => {
    render(<EvolutionCenter />);
    fireEvent.click(await screen.findByText("忽略"));
    await waitFor(() => expect(api.evolutionCandidateDecide).toHaveBeenCalledWith("c1", "reject"));
    await waitFor(() => expect(screen.queryByText("先给结论")).toBeNull());
  });

  it("没有数据时显示空状态", async () => {
    api.evolutionCandidatesList.mockResolvedValue([]);
    render(<EvolutionCenter />);
    expect((await screen.findByTestId("evolution-empty")).textContent).toContain("暂时没有需要你确认的内容");
  });

  it("日志页签可单条撤销并显示最近反馈", async () => {
    render(<EvolutionCenter initialTab="log" />);
    fireEvent.click(await screen.findByTestId("evolution-revert"));
    await waitFor(() => expect(api.evolutionRevert).toHaveBeenCalledWith("h1"));
    await waitFor(() => expect(screen.getByTestId("evolution-revert").textContent).toBe("已撤销"));
    expect(screen.getByTestId("evolution-signal").textContent).toContain("评价");
  });

  it("立即整理后回到待确认并重新拉取", async () => {
    const onToast = vi.fn();
    api.evolutionCandidatesList.mockResolvedValue([]);
    api.evolutionDistillRun.mockResolvedValue({ created: 1, candidates: [candidate] });
    render(<EvolutionCenter initialTab="log" onToast={onToast} />);
    await screen.findByTestId("evolution-revert");
    fireEvent.click(screen.getByTestId("evolution-distill"));
    await waitFor(() => expect(api.evolutionDistillRun).toHaveBeenCalledWith({ windowDays: 2 }));
    await waitFor(() => expect(api.evolutionCandidatesList).toHaveBeenCalledWith({ status: "pending" }));
    expect(onToast).toHaveBeenCalledWith("整理完成，新增 1 条待确认。");
  });
});
