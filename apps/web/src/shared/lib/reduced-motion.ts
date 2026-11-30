/**
 * §12 性能与可访问性：减少动态效果（prefers-reduced-motion）。
 *
 * 只读系统偏好，不缓存，保证用户切换系统设置后立即生效。SSR / 测试环境无
 * matchMedia 时安全返回 false（保持默认动效）。
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** 滚动行为：减少动态效果时用 "auto"（瞬时），否则平滑滚动。 */
export function preferredScrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? "auto" : "smooth";
}
