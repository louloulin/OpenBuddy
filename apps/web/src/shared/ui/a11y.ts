import type { KeyboardEvent } from "react";

/**
 * Keyboard support for non-button click targets (20261202-buddy C3-2).
 * Prefer a real `<button>`; use this only where the layout requires a div/span.
 */
export function pressableProps(onClick: () => void, label?: string) {
  return {
    role: "button" as const,
    tabIndex: 0,
    ...(label ? { "aria-label": label } : {}),
    onClick,
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onClick();
      }
    },
  };
}
