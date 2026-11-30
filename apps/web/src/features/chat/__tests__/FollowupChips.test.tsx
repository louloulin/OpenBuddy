import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { FollowupChips } from "../FollowupChips";

const suggestions = [
  { id: "a", label: "先做第一项", prompt: "请先执行第一项" },
  { id: "b", label: "补测试", prompt: "请补充测试" },
  { id: "c", label: "解释产物", prompt: "请解释产物" },
  { id: "d", label: "换个角度", prompt: "请换个角度" },
];

describe("§7.3 FollowupChips", () => {
  it("shows at most three chips and sends the clicked prompt", () => {
    const onSend = vi.fn();
    render(<FollowupChips suggestions={suggestions} onSend={onSend} />);
    const chips = screen.getAllByRole("button").filter((el) => el.classList.contains("followup-chips__chip"));
    expect(chips).toHaveLength(3);
    expect(screen.queryByText("换个角度")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /先做第一项/ }));
    expect(onSend).toHaveBeenCalledWith("请先执行第一项");
  });

  it("hide button calls onHide", () => {
    const onHide = vi.fn();
    render(<FollowupChips suggestions={suggestions} onSend={() => {}} onHide={onHide} />);
    fireEvent.click(screen.getByRole("button", { name: "隐藏建议" }));
    expect(onHide).toHaveBeenCalledTimes(1);
  });

  it("renders nothing without suggestions", () => {
    const { container } = render(<FollowupChips suggestions={[]} onSend={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});
