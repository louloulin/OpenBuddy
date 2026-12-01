import { create } from "zustand";

/**
 * 技能胶囊 (20261130-buddy §7.2 入口 A / B2-3)：别的页面请求「在首页输入框插入一个技能胶囊 +
 * 模板句，并把光标停在槽位」。首页消费一次后清空。发送时胶囊变成 `/skill:<name> ` 前缀。
 */
export interface SkillChip {
  /** 技能名（`/skill:<name>` 里的 name），例如 plugin-creator。 */
  skill: string;
  /** 胶囊上显示的文案，例如「做插件」。 */
  label: string;
}

export interface SkillChipRequest extends SkillChip {
  /** 写入输入框的模板句。 */
  text: string;
  /** 槽位选区 [start, end]；光标停在这里，直接输入即替换槽位占位符。 */
  selection: readonly [number, number];
}

interface SkillChipState {
  pending: SkillChipRequest | null;
  request: (req: SkillChipRequest) => void;
  /** 取出并清空待插入的请求。 */
  take: () => SkillChipRequest | null;
}

export const useSkillChipStore = create<SkillChipState>((set, get) => ({
  pending: null,
  request: (req) => set({ pending: req }),
  take: () => {
    const req = get().pending;
    if (req) set({ pending: null });
    return req;
  },
}));

/** 胶囊发送前缀：engine 只认消息开头的 `/skill:<name>`（pi-engine 的技能调用格式）。 */
export function skillChipPrefix(chip: SkillChip | null | undefined): string {
  return chip ? `/skill:${chip.skill} ` : "";
}
