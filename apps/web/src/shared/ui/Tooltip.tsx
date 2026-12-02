import type { ReactNode } from "react";
import "./primitives.css";

export type TooltipSide = "top" | "bottom" | "left" | "right";

export interface TooltipProps {
  content: string;
  children: ReactNode;
  side?: TooltipSide;
}

/**
 * Lightweight tooltip (20261202-buddy C1-1). It uses the native `title`
 * attribute so it works in every host without extra overlay/layer CSS; the
 * trigger must still carry its own accessible name (see IconButton).
 */
export function Tooltip({ content, children, side = "top" }: TooltipProps) {
  return (
    <span className="ob-tooltip-wrap" data-side={side} title={content}>
      {children}
    </span>
  );
}
