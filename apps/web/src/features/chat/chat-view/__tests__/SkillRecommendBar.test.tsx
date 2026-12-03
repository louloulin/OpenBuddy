import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SkillInfo } from "@openbuddy/protocol/skills";

const skillsList = vi.fn();
vi.mock("@openbuddy/client/api/skills", () => ({
  skillsList: (...args: unknown[]) => skillsList(...args),
}));

import { SkillRecommendBar } from "../SkillRecommendBar";

const skills: SkillInfo[] = [
  { name: "weekly", displayName: "写周报", description: "整理一周的工作并生成周报", enabled: true },
  { name: "slides", displayName: "做幻灯片", description: "生成演示文稿", enabled: true },
  { name: "disabled", displayName: "写周报旧版", description: "停用的周报技能", enabled: false },
];

describe("SkillRecommendBar", () => {
  beforeEach(() => {
    skillsList.mockReset();
    skillsList.mockResolvedValue(skills);
    localStorage.removeItem("openbuddy.skillSuggestDismissed");
  });
  afterEach(() => cleanup());

  it("recommends a matching enabled skill and inserts /skill:", async () => {
    const onPick = vi.fn();
    render(<SkillRecommendBar lastUserText="帮我写个周报" onPick={onPick} />);
    const chip = await screen.findByRole("button", { name: "写周报" });
    fireEvent.click(chip);
    expect(onPick).toHaveBeenCalledWith("/skill:weekly ");
    expect(screen.queryByText("写周报旧版")).toBeNull();
  });

  it("hides when nothing matches or while streaming", async () => {
    const { container, rerender } = render(<SkillRecommendBar lastUserText="完全无关的内容" onPick={vi.fn()} />);
    await waitFor(() => expect(skillsList).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    rerender(<SkillRecommendBar lastUserText="帮我写个周报" disabled onPick={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("remembers 不再推荐", async () => {
    const { container } = render(<SkillRecommendBar lastUserText="帮我写个周报" onPick={vi.fn()} />);
    await screen.findByRole("button", { name: "写周报" });
    fireEvent.click(screen.getByRole("button", { name: "不再推荐技能" }));
    expect(localStorage.getItem("openbuddy.skillSuggestDismissed")).toBe("1");
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
