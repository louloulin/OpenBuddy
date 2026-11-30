/**
 * 决策卡 feature 对外出口（§5.2 feature boundary）。跨 feature 引用请走这里，
 * 不要深链到 DecisionCard.tsx / DecisionDock.tsx。
 */
export {
  DecisionCard,
  PendingDecisionMarker,
  DecisionRecord,
  InlineDecisionSlot,
  DECISION_VARIANT_LABEL,
} from "./DecisionCard";
export { DecisionDock } from "./DecisionDock";
export type { DecisionCardProps } from "./DecisionCard";
export type { DecisionDockProps, PlanDecisionConfig, AppInstallDecisionConfig } from "./DecisionDock";
export type {
  DecisionVariant,
  DecisionOutcome,
  DecisionAction,
  DecisionLogEntry,
  Ai2uiConfirmDescriptor,
} from "./decision-types";
