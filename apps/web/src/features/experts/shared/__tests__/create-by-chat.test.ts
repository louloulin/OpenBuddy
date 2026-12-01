import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  buildCreateRequest,
  startCreateByChat,
  CREATE_PLUGIN_PROMPT,
  CREATE_SKILL_PROMPT,
  CREATE_EXPERT_PROMPT,
  CREATE_SLOT,
} from "../create-by-chat";
import { useSkillChipStore, skillChipPrefix } from "../../../composer/skill-chip-store";
import { useSessionsStore, HOME_DRAFT_KEY } from "../../../sessions/state/sessions-store";

describe("用对话创建 (§7.2 入口 A)", () => {
  beforeEach(() => {
    useSkillChipStore.setState({ pending: null });
    useSessionsStore.setState({ drafts: {} } as never);
  });

  it.each([
    ["plugin", "plugin-creator", "做插件", CREATE_PLUGIN_PROMPT],
    ["skill", "skill-creator", "做技能", CREATE_SKILL_PROMPT],
    ["expert", "expert-creator", "做专家", CREATE_EXPERT_PROMPT],
  ] as const)("%s → 胶囊 %s，选区落在槽位", (kind, skill, label, prompt) => {
    const req = buildCreateRequest(kind);
    expect(req).toMatchObject({ skill, label, text: prompt });
    const [start, end] = req.selection;
    expect(req.text.slice(start, end)).toBe(CREATE_SLOT);
  });

  it("自定义 prompt 不含槽位时光标落在末尾", () => {
    const req = buildCreateRequest("plugin", "把这段会话做成插件");
    expect(req.selection).toEqual([req.text.length, req.text.length]);
  });

  it("传 CREATE_*_PROMPT 也识别为对应胶囊，并写首页草稿、跳回首页", () => {
    const onGoHome = vi.fn();
    startCreateByChat(CREATE_SKILL_PROMPT, onGoHome);
    expect(useSkillChipStore.getState().pending).toMatchObject({ skill: "skill-creator", label: "做技能" });
    expect(useSessionsStore.getState().drafts[HOME_DRAFT_KEY]).toBe(CREATE_SKILL_PROMPT);
    expect(onGoHome).toHaveBeenCalledTimes(1);
  });

  it("其他文本只预填，不带胶囊", () => {
    startCreateByChat("随便一句话");
    expect(useSkillChipStore.getState().pending).toBeNull();
    expect(useSessionsStore.getState().drafts[HOME_DRAFT_KEY]).toBe("随便一句话");
  });

  it("take() 只消费一次；发送前缀是 /skill:<name>", () => {
    startCreateByChat("plugin");
    expect(useSkillChipStore.getState().take()?.skill).toBe("plugin-creator");
    expect(useSkillChipStore.getState().take()).toBeNull();
    expect(skillChipPrefix({ skill: "plugin-creator", label: "做插件" })).toBe("/skill:plugin-creator ");
    expect(skillChipPrefix(null)).toBe("");
  });
});
