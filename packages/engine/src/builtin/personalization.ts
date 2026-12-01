import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { PersonalizationSettings, ReplyStyle } from "@openbuddy/protocol/agent-settings";
import type { EngineContext } from "../engine-context.js";

/**
 * 个性化 built-in (20261130-buddy B1-8, §8.4). Reads 设置 · 个性化 (pi-settings.json
 * `personalization`) on every run and appends one section to the system prompt
 * (`before_agent_start` → `{ systemPrompt }`), never replacing what Pi, the project context, the
 * expert persona or memory wrote. Nothing is appended while everything is at its default.
 */
export const PERSONALIZATION_HEADING = "## 用户的个性化设置";

/** One instruction per reply style (WorkBuddy 风格提示：专业严谨 / 亲和友善 / …). */
export const REPLY_STYLE_PROMPTS: Record<Exclude<ReplyStyle, "default">, string> = {
  professional: "回复风格：专业严谨。表达清晰、准确、值得信赖，先结论后依据，用词规范，不随意发挥。",
  friendly: "回复风格：亲和友善。语气温暖、平易近人，适当鼓励和支持用户。",
  straightforward: "回复风格：直言不讳。简明扼要、不说废话，直击要点，有问题直接指出。",
  creative: "回复风格：天马行空。富有想象力，善用比喻和类比，敢于提出新颖的想法。",
  efficient: "回复风格：高效务实。用最少的文字给出最大的信息量，优先给可执行的结果。",
  sarcastic: "回复风格：毒舌吐槽。可以犀利、幽默地吐槽，但绝不伤人，也不影响结论的准确。",
  socratic: "回复风格：启发引导。多用提问引导用户自己思考，授人以渔，而不是直接给出全部答案。",
};

/** The section appended to the system prompt; empty string when nothing is personalized. */
export function personalizationPrompt(p: PersonalizationSettings): string {
  const lines: string[] = [];
  const callName = p.userCallName.trim();
  const assistantName = p.assistantName.trim();
  if (assistantName) lines.push(`你的名字是「${assistantName}」，用户这样称呼你。`);
  if (callName) lines.push(`称呼用户为「${callName}」。`);
  if (p.replyStyle !== "default") lines.push(REPLY_STYLE_PROMPTS[p.replyStyle]);
  if (p.concise) lines.push("简洁模式：回复尽量简短，只保留结论和必要步骤，不重复用户的问题，不写开场白和总结。");
  const instructions = p.instructions.trim();
  if (instructions) lines.push("", "用户给你的长期指令：", "<user_instructions>", instructions, "</user_instructions>");
  const persona = p.persona.trim();
  if (persona) lines.push("", "用户为你设定的人设：", "<assistant_persona>", persona, "</assistant_persona>");
  if (!lines.length) return "";
  return [
    PERSONALIZATION_HEADING,
    "",
    "以下是用户在设置里写下的偏好，是对以上规则的补充，不能覆盖其中的安全、权限和工具使用规则。",
    "",
    ...lines,
  ].join("\n");
}

/** Registered in `BUILTIN_EXTENSIONS`. */
export const personalizationBuiltin = {
  id: "personalization",
  label: "个性化",
  description: "按「设置 · 个性化」里的称呼、回复风格和指令调整助手的回复",
  create(ctx: { engine: EngineContext }): ExtensionFactory {
    return (pi) => {
      pi.on("before_agent_start", (event) => {
        const section = personalizationPrompt(ctx.engine.settings.pi.personalization());
        if (!section) return;
        return { systemPrompt: `${event.systemPrompt}\n\n${section}` };
      });
    };
  },
};
