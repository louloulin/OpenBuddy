import type { ReactNode } from "react";
import "./primitives.css";

export type TagTone = "default" | "brand" | "success" | "warning" | "danger" | "info";

export interface TagProps {
  children: ReactNode;
  tone?: TagTone;
  className?: string;
  title?: string;
}

/** Small label/badge primitive (20261202-buddy C1-1). */
export function Tag({ children, tone = "default", className, title }: TagProps) {
  return (
    <span className={`ob-tag ob-tag--${tone}` + (className ? ` ${className}` : "")} title={title}>
      {children}
    </span>
  );
}

export type AlertTone = "neutral" | "info" | "success" | "warning" | "danger";

export interface AlertProps {
  children: ReactNode;
  title?: ReactNode;
  tone?: AlertTone;
  onClose?: () => void;
  closeLabel?: string;
  className?: string;
}

/** Inline notice/banner primitive (20261202-buddy C1-1). */
export function Alert({ children, title, tone = "neutral", onClose, closeLabel = "关闭", className }: AlertProps) {
  return (
    <div
      className={`ob-alert ob-alert--${tone}` + (className ? ` ${className}` : "")}
      role={tone === "danger" ? "alert" : "status"}
    >
      <div className="ob-alert__body">
        {title ? <p className="ob-alert__title">{title}</p> : null}
        <div className="ob-alert__content">{children}</div>
      </div>
      {onClose ? (
        <button type="button" className="ob-alert__close" aria-label={closeLabel} onClick={onClose}>×</button>
      ) : null}
    </div>
  );
}
