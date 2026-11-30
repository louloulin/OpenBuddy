import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { StartupSuggestions, STARTUP_SUGGESTION_LIMIT, type StartupSuggestion } from "../StartupSuggestions";

function makeSuggestions(count: number): StartupSuggestion[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `s${i}`,
    label: `能力${i}`,
    title: `建议标题${i}`,
    prompt: `prompt-${i}`,
  }));
}

describe("StartupSuggestions §9.2", () => {
  it("无建议数据时渲染优雅空态，不留空白", () => {
    render(<StartupSuggestions suggestions={[]} onPick={vi.fn()} />);
    expect(screen.getByTestId("startup-suggestions-empty")).toHaveTextContent("直接输入你的任务开始");
    expect(screen.queryAllByTestId("startup-suggestion")).toHaveLength(0);
  });

  it("最多展示 4 张卡（传入更多也只取前 4）", () => {
    expect(STARTUP_SUGGESTION_LIMIT).toBe(4);
    render(<StartupSuggestions suggestions={makeSuggestions(6)} onPick={vi.fn()} />);
    expect(screen.getAllByTestId("startup-suggestion")).toHaveLength(4);
    expect(screen.getByText("建议标题0")).toBeInTheDocument();
    expect(screen.queryByText("建议标题4")).toBeNull();
  });

  it("点击建议把 prompt 回传给父组件（用于填入输入框）", () => {
    const onPick = vi.fn();
    render(<StartupSuggestions suggestions={makeSuggestions(3)} onPick={onPick} />);
    fireEvent.click(screen.getByText("建议标题1"));
    expect(onPick).toHaveBeenCalledWith("prompt-1");
  });
});
