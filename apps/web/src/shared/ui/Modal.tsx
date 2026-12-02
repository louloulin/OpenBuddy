import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { IconButton } from "./IconButton";
import { useFocusTrap } from "./use-focus-trap";
import "./primitives.css";

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg";
  closeLabel?: string;
  className?: string;
  testId?: string;
}

/**
 * Accessible modal primitive (20261202-buddy C1-1/C1-2): focus trap, Esc,
 * scroll lock, aria-modal, focus restore. Reuses the existing .ob-modal shell
 * so current theme/polish rules keep applying.
 */
export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = "md",
  closeLabel = "关闭",
  className,
  testId,
}: ModalProps) {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, open);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previous; };
  }, [open]);

  if (!open) return null;
  return createPortal(
    <div
      className="ob-modal__overlay"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div
        ref={dialogRef}
        className={["ob-modal", `ob-modal--${size}`, className ?? ""].filter(Boolean).join(" ")}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        data-testid={testId}
      >
        <div className="ob-modal__head">
          <h2 className="ob-modal__title" id={titleId}>{title}</h2>
          <IconButton label={closeLabel} icon={<span aria-hidden="true">×</span>} className="ob-modal__close" onClick={onClose} />
        </div>
        {description ? <p className="ob-modal__desc" id={descId}>{description}</p> : null}
        <div className="ob-modal__body">{children}</div>
        {footer ? <div className="ob-modal__foot">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}
