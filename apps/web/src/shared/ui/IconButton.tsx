import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import "./primitives.css";

export type IconButtonVariant = "ghost" | "secondary" | "danger";
export type IconButtonSize = "sm" | "md" | "lg";

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "aria-label"> {
  /** Required accessible name. A pure icon button without a name is a bug. */
  label: string;
  icon: ReactNode;
  variant?: IconButtonVariant;
  size?: IconButtonSize;
  /** Optional native tooltip; defaults to the accessible label. */
  tooltip?: string;
}

/**
 * Icon-only button with a required accessible name (20261202-buddy C1-1/C3-1).
 * The `label` prop is required by the type system so new call sites cannot
 * silently ship an unnamed icon button.
 */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, variant = "ghost", size = "md", tooltip, className, type = "button", ...rest },
  ref,
) {
  const classes = [
    "ob-icon-btn",
    `ob-icon-btn--${variant}`,
    `ob-icon-btn--${size}`,
    className ?? "",
  ].filter(Boolean).join(" ");
  return (
    <button
      ref={ref}
      type={type}
      className={classes}
      aria-label={label}
      title={tooltip ?? label}
      {...rest}
    >
      {icon}
    </button>
  );
});
