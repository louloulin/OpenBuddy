import type { ReactNode } from "react";
import { Button } from "./Button";
import "./primitives.css";

export interface EmptyStateProps {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  inline?: boolean;
}

/** Shared empty state (20261202-buddy C1-1). */
export function EmptyState({ title, description, icon, action, inline }: EmptyStateProps) {
  return (
    <div className={"ob-state" + (inline ? " ob-state--inline" : "")} role="status">
      {icon ? <span className="ob-state__icon" aria-hidden="true">{icon}</span> : null}
      <div>
        <p className="ob-state__title">{title}</p>
        {description ? <p className="ob-state__desc">{description}</p> : null}
      </div>
      {action ? <div className="ob-state__action">{action}</div> : null}
    </div>
  );
}

export interface ErrorStateProps {
  title?: ReactNode;
  message: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
  inline?: boolean;
}

/** Shared error state with an optional retry (20261202-buddy C1-1). */
export function ErrorState({ title = "出错了", message, onRetry, retryLabel = "重试", inline }: ErrorStateProps) {
  return (
    <div className={"ob-state ob-state--error" + (inline ? " ob-state--inline" : "")} role="alert">
      <div>
        <p className="ob-state__title">{title}</p>
        <p className="ob-state__desc">{message}</p>
      </div>
      {onRetry ? <div className="ob-state__action"><Button size="sm" onClick={onRetry}>{retryLabel}</Button></div> : null}
    </div>
  );
}

export interface LoadingStateProps {
  label?: ReactNode;
  inline?: boolean;
}

/** Shared loading state (20261202-buddy C1-1). */
export function LoadingState({ label = "加载中…", inline }: LoadingStateProps) {
  return (
    <div className={"ob-state" + (inline ? " ob-state--inline" : "")} role="status" aria-live="polite">
      <span className="ob-spinner" aria-hidden="true" />
      <p className="ob-state__desc">{label}</p>
    </div>
  );
}
