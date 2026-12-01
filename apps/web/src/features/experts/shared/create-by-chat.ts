import { useSessionsStore, HOME_DRAFT_KEY } from "../../sessions/state/sessions-store";
import { useSkillChipStore, type SkillChipRequest } from "../../composer/skill-chip-store";

/**
 * 用对话创建 (20261130-buddy §7.2 入口 A / B2-3)：在首页输入框插入对应创建技能的胶囊 + 模板句，
 * 光标停在「……」槽位，然后跳回首页。
 */
export const CREATE_SLOT = "……";
export const CREATE_SKILL_PROMPT = `帮我做一个技能，用来${CREATE_SLOT}`;
export const CREATE_PLUGIN_PROMPT = `帮我做一个插件，用来${CREATE_SLOT}`;
export const CREATE_EXPERT_PROMPT = `帮我做一个专家，负责${CREATE_SLOT}`;

export type CreateKind = "plugin" | "skill" | "expert";

const CREATORS: Record<CreateKind, { skill: string; label: string; prompt: string }> = {
  plugin: { skill: "plugin-creator", label: "做插件", prompt: CREATE_PLUGIN_PROMPT },
  skill: { skill: "skill-creator", label: "做技能", prompt: CREATE_SKILL_PROMPT },
  expert: { skill: "expert-creator", label: "做专家", prompt: CREATE_EXPERT_PROMPT },
};

/** 拼出胶囊 + 模板句 + 槽位选区；prompt 不含槽位时光标落在末尾。 */
export function buildCreateRequest(kind: CreateKind, prompt?: string): SkillChipRequest {
  const creator = CREATORS[kind];
  const text = prompt ?? creator.prompt;
  const at = text.indexOf(CREATE_SLOT);
  const selection: readonly [number, number] = at >= 0 ? [at, at + CREATE_SLOT.length] : [text.length, text.length];
  return { skill: creator.skill, label: creator.label, text, selection };
}

function kindOf(input: CreateKind | string): CreateKind | null {
  if (input === "plugin" || input === "skill" || input === "expert") return input;
  const hit = (Object.keys(CREATORS) as CreateKind[]).find((kind) => CREATORS[kind].prompt === input);
  return hit ?? null;
}

/**
 * 接受创建类型（plugin/skill/expert）或对应的 CREATE_*_PROMPT。其他文本只预填，不带胶囊。
 * `prompt` 可覆盖模板句（例如入口 B 把会话摘要拼进去）。
 */
export function startCreateByChat(input: CreateKind | string, onGoHome?: () => void, prompt?: string) {
  const kind = kindOf(input);
  if (kind) {
    const req = buildCreateRequest(kind, prompt);
    useSessionsStore.getState().setDraft(HOME_DRAFT_KEY, req.text);
    useSkillChipStore.getState().request(req);
  } else {
    useSessionsStore.getState().setDraft(HOME_DRAFT_KEY, input);
  }
  onGoHome?.();
}
