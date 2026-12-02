import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import "./primitives.css";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
}

/**
 * Shared button primitive (20261202-buddy C1-1).
 *
 * Every variant consumes the --ob-* component tokens from primitives.css; pages
 * must not re-declare heights, radii or colours for buttons.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "secondary",
    size = "md",
    loading = false,
    leadingIcon,
    trailingIcon,
    className,
    children,
    disabled,
    type = "button",
    ...rest
  },
  ref,
) {
  const classes = [
    "ob-btn",
    `ob-btn--${variant}`,
    `ob-btn--${size}`,
    loading ? "ob-btn--loading" : "",
    className ?? "",
  ].filter(Boolean).join(" ");

  return (
    <button
      ref={ref}
      type={type}
      className={classes}
      disabled={disabled || loading}
      {...rest}
      aria-busy={loading || undefined}
    >
      {loading && <span className="ob-btn__spinner" aria-hidden="true" />}
      {leadingIcon && <span className="ob-btn__icon" aria-hidden="true">{leadingIcon}</span>}
      {children != null && children !== false && <span className="ob-btn__label">{children}</span>}
      {trailingIcon && <span className="ob-btn__icon" aria-hidden="true">{trailingIcon}</span>}
    </button>
  );
});
