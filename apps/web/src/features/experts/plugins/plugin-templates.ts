import { CREATE_SLOT } from "../shared/create-by-chat";

/**
 * 新建插件的模板 (20261130-buddy B2-7)：与宿主 `PLUGIN_TEMPLATES`（packages/services/src/plugins/templates.ts）一一对应。
 * 前端不能依赖 services，这里只放展示文案；选中后由 plugin-creator 按模板 id 生成草稿。
 */
export type PluginTemplateId = "blank" | "skill" | "expert" | "team" | "connector" | "command" | "workflow" | "app" | "assistant";

export interface PluginTemplateOption {
  id: PluginTemplateId;
  name: string;
  summary: string;
  /** 草稿里会有的组成部分（用户能看懂的说法）。 */
  includes: string[];
  /** 预填到输入框的模板句，含槽位 CREATE_SLOT。 */
  prompt: string;
}

const prompt = (name: string, tail = `用来${CREATE_SLOT}`) => `用「${name}」模板帮我做一个插件，${tail}`;

export const PLUGIN_TEMPLATE_OPTIONS: readonly PluginTemplateOption[] = [
  { id: "blank", name: "空白插件", summary: "只有基本信息，组成部分之后再加", includes: ["基本信息"], prompt: prompt("空白插件") },
  { id: "skill", name: "技能", summary: "一套固定的做事步骤，对话里按需调用", includes: ["技能"], prompt: prompt("技能") },
  { id: "expert", name: "专家", summary: "一个有专门人设和工作方式的专家", includes: ["专家"], prompt: prompt("专家") },
  { id: "team", name: "专家团队", summary: "拆解、执行、复核三个专家分工协作", includes: ["专家 3 位"], prompt: prompt("专家团队") },
  { id: "connector", name: "连接器", summary: "接入外部服务或本机工具", includes: ["连接器"], prompt: prompt("连接器", `用来连接${CREATE_SLOT}`) },
  { id: "command", name: "斜杠命令", summary: "输入 / 命令一键发出常用请求", includes: ["命令"], prompt: prompt("斜杠命令") },
  { id: "workflow", name: "定时工作流", summary: "按计划自动跑一遍固定流程", includes: ["技能", "命令"], prompt: prompt("定时工作流", `定时${CREATE_SLOT}`) },
  { id: "app", name: "卡片应用", summary: "在对话里用卡片展示结果的小应用", includes: ["技能", "结果卡片"], prompt: prompt("卡片应用") },
  {
    id: "assistant",
    name: "数字助理",
    summary: "有人设、会记住协作经验、可以定时干活的长期助理",
    includes: ["专家人设", "3 个常用问题", "连接器（可选）", "定时工作流（可选）", "独立记忆"],
    prompt: `用「数字助理」模板帮我做一个数字助理，负责${CREATE_SLOT}。请给它定好人设和 3 个常用问题，需要的话绑定连接器和定时任务。`,
  },
];

export function pluginTemplate(id: PluginTemplateId): PluginTemplateOption {
  return PLUGIN_TEMPLATE_OPTIONS.find((t) => t.id === id) ?? PLUGIN_TEMPLATE_OPTIONS[0];
}
