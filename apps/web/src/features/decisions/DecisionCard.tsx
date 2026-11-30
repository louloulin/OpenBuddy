import { useEffect, useRef, type ReactNode } from "react";
import type { PermissionRequest } from "@openbuddy/protocol/dto";
import { permissionTitle, toolSubject } from "@openbuddy/chat-core/tool-summary";
import { HelpCircleIcon, ShieldAlertIcon, ShieldCheckIcon, TaskListIcon } from "@openbuddy/ui/icon/icons/index";
import { useDecisionLog, selectDecisionEntryForTool } from "./decision-log";
import {
  DECISION_VARIANT_LABEL,
  type DecisionAction,
  type DecisionOutcome,
  type DecisionVariant,
} from "./decision-types";
import "./decisions.css";

// 共享类型统一放在 decision-types（避免与 decision-log 互相 import 形成循环）；
// 这里保持组件原有的对外导出不变。
export { DECISION_VARIANT_LABEL } from "./decision-types";
export type {
  Ai2uiConfirmDescriptor,
  DecisionAction,
  DecisionOutcome,
  DecisionVariant,
} from "./decision-types";

/**
 * §7.4 统一决策卡：所有「需要你决定」的事项共用一套外壳。
 *
 * - 外壳：左侧 warning 色图标块 + 一句话标题 + 内凹详情区 + 按钮区（主/次/更多）。
 * - 变体只决定图标与文案；按钮顺序按 `kind` 决定（primary 永远在最右）。
 * - 键盘：Enter 主操作、Esc 拒绝/跳过、⌘/Ctrl+Enter 本会话始终允许。
 * - `embedded` 变体把已有完整卡片（PermissionCard / AppInstallConfirm）放进外壳里，
 *   此时不重复渲染图标与标题，也不接管键盘，语义与现有组件完全一致。
 */
export interface DecisionCardProps {
  variant: DecisionVariant;
  /** 一句话标题（也是按钮组的 aria-label）。 */
  title: string;
  subtitle?: ReactNode;
  detail?: ReactNode;
  actions?: DecisionAction[];
  /** 按钮区末尾的附加内容（更多菜单等）。 */
  more?: ReactNode;
  /** 覆盖默认图标；`none` 不渲染图标块。 */
  icon?: ReactNode | "none";
  showTitle?: boolean;
  /** 嵌入已有完整卡片：只保留统一外壳容器，不重复图标/标题/按钮。 */
  embedded?: boolean;
  children?: ReactNode;
  onEscape?: () => void;
  autoFocus?: boolean;
  className?: string;
  /** ai2ui-confirm 的稳定标识，直接透传到根节点。 */
  decisionId?: string;
}

function defaultIcon(variant: DecisionVariant): ReactNode {
  switch (variant) {
    case "question":
      return <HelpCircleIcon size={16} />;
    case "plan":
      return <TaskListIcon size={16} />;
    case "app-install":
      return <ShieldCheckIcon size={16} />;
    default:
      return <ShieldAlertIcon size={16} />;
  }
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

const ACTION_ORDER: Record<NonNullable<DecisionAction["kind"]>, number> = {
  ghost: 0,
  secondary: 1,
  danger: 2,
  primary: 3,
};

/**
 * 统一决策卡外壳。`actions` 存在时接管键盘；`embedded` 时由内嵌组件自己处理。
 */
export function DecisionCard({
  variant,
  title,
  subtitle,
  detail,
  actions,
  more,
  icon,
  showTitle = true,
  embedded = false,
  children,
  onEscape,
  autoFocus,
  className,
  decisionId,
}: DecisionCardProps) {
  const rootRef = useRef<HTMLElement>(null);
  const hasActions = !!actions && actions.length > 0;
  const primary = actions?.find((action) => action.kind === "primary") ?? actions?.[0];
  const always = actions?.find((action) => action.id === "allow-always");
  const deny = actions?.find((action) => action.id === "deny" || action.id === "skip" || action.id === "cancel");

  useEffect(() => {
    if (autoFocus) rootRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (embedded || !hasActions) return;
    if (event.nativeEvent.isComposing) return;
    const meta = event.metaKey || event.ctrlKey;
    if (meta && event.key === "Enter") {
      const target = always ?? primary;
      if (target && !target.disabled) {
        event.preventDefault();
        event.stopPropagation();
        target.onSelect();
      }
      return;
    }
    if (event.key === "Escape") {
      if (onEscape) {
        event.preventDefault();
        onEscape();
      } else if (deny && !deny.disabled) {
        event.preventDefault();
        deny.onSelect();
      }
      return;
    }
    if (event.key === "Enter" && !isTypingTarget(event.target)) {
      if (primary && !primary.disabled) {
        event.preventDefault();
        primary.onSelect();
      }
    }
  };

  const ordered = actions ? [...actions].sort((a, b) => ACTION_ORDER[a.kind ?? "secondary"] - ACTION_ORDER[b.kind ?? "secondary"]) : [];
  const classes = [
    "decision-card",
    `decision-card--${variant}`,
    embedded ? "decision-card--embedded" : "",
    className ?? "",
  ].filter(Boolean).join(" ");

  return (
    <section
      ref={rootRef}
      className={classes}
      role="group"
      aria-label={`${DECISION_VARIANT_LABEL[variant]}：${title}`}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      data-variant={variant}
      data-testid="decision-card"
      data-decision-id={decisionId}
      id={decisionId ? `decision-${decisionId}` : undefined}
    >
      {embedded ? children : (
        <>
          {icon !== "none" && (
            <div className="decision-card__icon" aria-hidden="true">{icon ?? defaultIcon(variant)}</div>
          )}
          <div className="decision-card__main">
            {(showTitle || subtitle) && (
              <header className="decision-card__head">
                {showTitle && <h3 className="decision-card__title">{title}</h3>}
                {subtitle && <span className="decision-card__subtitle">{subtitle}</span>}
              </header>
            )}
            {detail != null && <div className="decision-card__detail">{detail}</div>}
            {children}
            {hasActions && (
              <div className="decision-card__actions">
                {ordered.map((action) => (
                  <button
                    key={action.id}
                    type="button"
                    className={`decision-btn decision-btn--${action.kind ?? "secondary"}`}
                    disabled={action.disabled}
                    title={action.title}
                    onClick={action.onSelect}
                    data-action={action.id}
                  >
                    {action.label}
                  </button>
                ))}
                {more}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** 消息流原位置的一行待决标记（真正的操作在输入卡上方的 DecisionDock 里）。 */
export function PendingDecisionMarker({
  title,
  detail,
  variant = "permission",
}: {
  title: string;
  detail?: string;
  variant?: DecisionVariant;
}) {
  return (
    <div className="decision-marker" data-testid="pending-decision-marker" data-variant={variant} role="status">
      <span className="decision-marker__dot" aria-hidden="true" />
      <span className="decision-marker__text">
        <span className="decision-marker__label">等待你的决定</span>
        <span className="decision-marker__sep">：</span>
        <strong className="decision-marker__title">{title}</strong>
        {detail && <span className="decision-marker__detail"> · {detail}</span>}
      </span>
    </div>
  );
}

const OUTCOME_LABEL: Record<DecisionOutcome, string> = { allow: "已允许", deny: "已拒绝", info: "已处理" };

/** 答复后的静态记录（「已允许：report.xlsx」）。 */
export function DecisionRecord({ outcome, text }: { outcome: DecisionOutcome; text: string }) {
  return (
    <div
      className={`decision-record decision-record--${outcome}`}
      data-testid="decision-record"
      data-outcome={outcome}
      role="note"
    >
      <span className="decision-record__label">{OUTCOME_LABEL[outcome]}</span>
      <span className="decision-record__sep">：</span>
      <span className="decision-record__text">{text}</span>
    </div>
  );
}

/**
 * 消息流里某个工具调用位置的决定栏：
 * 待决时是一行标记，答复后是静态记录，否则不渲染。
 */
export function InlineDecisionSlot({
  toolCallId,
  request,
  cwd,
}: {
  toolCallId: string;
  request?: PermissionRequest;
  cwd?: string;
}) {
  const record = useDecisionLog(selectDecisionEntryForTool(toolCallId));
  if (request) {
    const tool = request.toolKind ?? request.title ?? "";
    const subject = toolSubject(tool, request.rawInput, cwd) || request.title;
    return <PendingDecisionMarker variant="permission" title={permissionTitle(tool)} detail={subject || undefined} />;
  }
  return record ? <DecisionRecord outcome={record.outcome} text={record.text} /> : null;
}
