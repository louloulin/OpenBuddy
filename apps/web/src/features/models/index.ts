/**
 * 模型 feature 对外出口（§5.2 feature boundary）。跨 feature 引用请走这里，
 * 不要深链到 ModelSelector.tsx、state/agent-model-store.ts 等内部文件。
 *
 * 这里只导出轻量的选择器、模型状态与纯格式化函数；模型配置界面（厂商 / 模型编辑）属于设置
 * feature，放在 `features/settings/models/`，不拖进这个出口。
 */
export { ModelRuntimeContext, ModelSelector } from "./ModelSelector";
export type { ModelOption } from "./ModelSelector";
export { useAgentModelStore } from "./state/agent-model-store";
export { formatTokens } from "./format";
