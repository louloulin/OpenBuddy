import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { pressableProps } from "../a11y";

describe("pressableProps", () => {
  it("makes a non-button element focusable and keyboard-activatable", () => {
    const onClick = vi.fn();
    render(<div {...pressableProps(onClick, "进入项目")}>项目</div>);
    const target = screen.getByRole("button", { name: "进入项目" });
    expect(target).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(target, { key: "Enter" });
    fireEvent.keyDown(target, { key: " " });
    fireEvent.keyDown(target, { key: "Escape" });
    expect(onClick).toHaveBeenCalledTimes(2);
  });
});
