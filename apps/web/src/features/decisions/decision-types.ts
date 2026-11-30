import type { ReactNode } from "react";

/**
 * §7.4 决策卡的共享类型与常量。
 *
 * 这里刻意不 import 任何组件或 store：DecisionCard（渲染）与 decision-log（记录）都依赖本文件，
 * 避免二者互相 import 形成循环。
 */

export type DecisionVariant = "permission" | "question" | "plan" | "app-install" | "high-risk" | "ai2ui-confirm";

/** 面向用户的变体名称，测试与无障碍文案共用。 */
export const DECISION_VARIANT_LABEL: Record<DecisionVariant, string> = {
  permission: "权限确认",
  question: "等待回答",
  plan: "计划确认",
  "app-install": "安装确认",
  "high-risk": "安全拦截",
  "ai2ui-confirm": "操作确认",
};

export type DecisionOutcome = "allow" | "deny" | "info";

export interface DecisionAction {
  id: string;
  label: string;
  kind?: "primary" | "secondary" | "danger" | "ghost";
  disabled?: boolean;
  title?: string;
  onSelect: () => void;
}

/** 一条已答复决定的最小摘要（不含命令原文或用户输入）。 */
export interface DecisionLogEntry {
  id: string;
  sessionId: string;
  variant: DecisionVariant;
  outcome: DecisionOutcome;
  /** 一句话对象，例如「report.xlsx」「bash · npm test」。 */
  text: string;
  /** 权限类决定所在的工具调用，用于在原位置渲染静态记录。 */
  toolCallId?: string;
}

/**
 * §8 AI2UI confirm 的外壳接口。AI2UI 协议目前只渲染展示型组件，尚未暴露需要用户确认的动作，
 * 因此这里只定义「外壳要什么」，不臆造线上消息格式；等 §8 的确认动作落地后由 Dock 透传。
 */
export interface Ai2uiConfirmDescriptor {
  id: string;
  title: string;
  detail?: ReactNode;
  actions: DecisionAction[];
}
