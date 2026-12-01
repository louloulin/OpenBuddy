import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { HomePage } from "../HomePage";
import { useSessionsStore } from "@/features/sessions/state/sessions-store";
import { useSkillChipStore } from "../../composer/skill-chip-store";
import { startCreateByChat, CREATE_SLOT } from "../../experts/shared/create-by-chat";

const base = {
  streaming: false,
  apiReady: true,
  onOpenSettings: vi.fn(),
  onPlaceholder: vi.fn(),
};

describe("首页技能胶囊 (§7.2 入口 A / B2-3)", () => {
  beforeEach(() => {
    useSessionsStore.setState({ independent: [], workspaceSessions: {}, drafts: {} } as never);
    useSkillChipStore.setState({ pending: null });
  });

  it.each([
    ["plugin", "做插件", "plugin-creator"],
    ["skill", "做技能", "skill-creator"],
    ["expert", "做专家", "expert-creator"],
  ] as const)("用对话创建 %s：插入胶囊 + 模板句，光标停在槽位", async (kind, label, skill) => {
    act(() => startCreateByChat(kind));
    render(<HomePage {...base} onSend={vi.fn()} />);

    const chip = await screen.findByRole("group", { name: `技能 ${label}` });
    expect(chip).toHaveAttribute("data-skill", skill);
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    await waitFor(() => {
      expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe(CREATE_SLOT);
    });
    // 只消费一次。
    expect(useSkillChipStore.getState().pending).toBeNull();
  });

  it("发送时胶囊变成 /skill:<name> 前缀，发送后胶囊消失", async () => {
    const onSend = vi.fn();
    act(() => startCreateByChat("plugin"));
    render(<HomePage {...base} onSend={onSend} />);
    await screen.findByRole("group", { name: "技能 做插件" });
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "帮我做一个插件，用来整理周报" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][0]).toBe("/skill:plugin-creator 帮我做一个插件，用来整理周报");
    await waitFor(() => expect(screen.queryByRole("group", { name: "技能 做插件" })).toBeNull());
  });

  it("点 × 移除胶囊后发送不带前缀", async () => {
    const onSend = vi.fn();
    act(() => startCreateByChat("skill"));
    render(<HomePage {...base} onSend={onSend} />);
    fireEvent.click(await screen.findByRole("button", { name: "移除技能 做技能" }));
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "做个技能" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(onSend.mock.calls[0][0]).toBe("做个技能");
  });
});
