import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LaboratoryPanel } from "../sections/LaboratoryPanel";
import {
  EXPERIMENT_DEFAULTS,
  useExperiments,
} from "@/app/state/experiments-store";

const KEY = "openbuddy.experiments";

describe("设置 · 实验室 (20261202-buddy C5-11)", () => {
  beforeEach(() => {
    localStorage.clear();
    useExperiments.setState({ ...EXPERIMENT_DEFAULTS });
    document.documentElement.dataset.focusRing = "normal";
  });
  afterEach(() => cleanup());

  it("shows each experiment with its default state", () => {
    render(<LaboratoryPanel />);
    expect(screen.getByText("聊天技能推荐栏")).toBeTruthy();
    expect(screen.getByText("首页资源快照卡")).toBeTruthy();
    expect(screen.getByText("导入严格模式")).toBeTruthy();
    expect(screen.getByText("强焦点环")).toBeTruthy();
    expect((screen.getByRole("switch", { name: "聊天技能推荐栏" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("switch", { name: "首页资源快照卡" }) as HTMLInputElement).checked).toBe(false);
    expect(screen.getByRole("button", { name: /恢复默认/ })).toBeDisabled();
  });

  it("toggles a real experiment, persists it and applies the focus ring", async () => {
    const user = userEvent.setup();
    render(<LaboratoryPanel />);

    await user.click(screen.getByRole("switch", { name: "首页资源快照卡" }));
    expect(useExperiments.getState().homeResource).toBe(true);
    expect(JSON.parse(localStorage.getItem(KEY) ?? "{}")).toMatchObject({ homeResource: true });

    await user.click(screen.getByRole("switch", { name: "强焦点环" }));
    expect(document.documentElement.dataset.focusRing).toBe("strong");
    expect(JSON.parse(localStorage.getItem(KEY) ?? "{}")).toMatchObject({ strongFocusRing: true });
    expect(screen.getByText("已修改部分实验开关。")).toBeTruthy();
  });

  it("restores defaults and clears the saved state", async () => {
    useExperiments.setState({ homeResource: true, skillRecommend: false });
    const user = userEvent.setup();
    render(<LaboratoryPanel />);

    await user.click(screen.getByRole("button", { name: /恢复默认/ }));
    expect(useExperiments.getState().homeResource).toBe(EXPERIMENT_DEFAULTS.homeResource);
    expect(useExperiments.getState().skillRecommend).toBe(EXPERIMENT_DEFAULTS.skillRecommend);
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(document.documentElement.dataset.focusRing).toBe("normal");
  });
});
