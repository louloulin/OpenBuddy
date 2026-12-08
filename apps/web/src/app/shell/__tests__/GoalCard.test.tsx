import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SessionGoal } from "@openbuddy/client/api/session";
import { GoalCard, goalProgress } from "../GoalCard";

const goal: SessionGoal = {
  text: "完成新能源行业深度研究",
  milestones: [
    { id: "m1", text: "收集数据", done: true },
    { id: "m2", text: "完成初稿", done: false },
  ],
  updatedAt: 1,
};

describe("长期目标 GoalCard (§5.4 #8)", () => {
  it("没有目标时给一个「设定长期目标」入口，保存文本", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<GoalCard goal={null} onSave={onSave} />);
    fireEvent.click(screen.getByRole("button", { name: "＋ 设定长期目标" }));
    fireEvent.change(screen.getByPlaceholderText(/这个任务要持续推进/), { target: { value: " 完成新能源行业深度研究 " } });
    fireEvent.click(screen.getByRole("button", { name: "保存目标" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ text: "完成新能源行业深度研究", milestones: [] }));
  });

  it("显示进度，勾选里程碑回写 done", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    expect(goalProgress(goal)).toEqual({ done: 1, total: 2 });
    render(<GoalCard goal={goal} onSave={onSave} />);
    expect(screen.getByText("完成新能源行业深度研究")).toBeInTheDocument();
    expect(screen.getByText(/1\/2/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "完成初稿" }));
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({
        text: goal.text,
        milestones: [
          { id: "m1", text: "收集数据", done: true },
          { id: "m2", text: "完成初稿", done: true },
        ],
      }),
    );
  });

  it("回车添加里程碑", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<GoalCard goal={goal} onSave={onSave} />);
    const input = screen.getByPlaceholderText("添加里程碑（回车）");
    fireEvent.change(input, { target: { value: "复核结论" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const arg = onSave.mock.calls[0][0] as Pick<SessionGoal, "text" | "milestones">;
    expect(arg.milestones.map((m) => m.text)).toEqual(["收集数据", "完成初稿", "复核结论"]);
  });

  it("清除目标", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<GoalCard goal={goal} onSave={onSave} />);
    fireEvent.click(screen.getByRole("button", { name: "清除" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(null));
  });
});
