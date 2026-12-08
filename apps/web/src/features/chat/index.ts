/**
 * 聊天会话状态对外出口（§5.2 feature boundary）。跨 feature 引用请走这里，
 * 不要深链到 state/session-store.ts 等内部文件。
 */
export { useSessionStore } from "./state/session-store";
export type { ChatMessage } from "./state/session-store";
export { usePlan } from "./state/plan-store";
export { useToolContentRiskStore } from "./state/tool-content-risk-store";
// 20261206 UI-3：一次性会话（快速问答 / 知识助手）不是任务，知识页复用这个标记。
export { useQuickQaStore } from "./state/quick-qa-store";
// §8 M2-7：AI2UI `ob:` 适配层复用现有硬编码卡片（只读导出，不改卡片逻辑）。
export { FinanceDataCards } from "./FinanceDataCards";
export { AppRecommendCard, recommendationOf } from "./AppRecommendCard";
export { RecommendCard, recommendationsOf } from "./RecommendCard";
