import { afterEach, describe, expect, it } from "vitest";
import { preferredScrollBehavior, prefersReducedMotion } from "../reduced-motion";

const original = window.matchMedia;
afterEach(() => { window.matchMedia = original; });

function stubMatchMedia(reduce: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: reduce && query.includes("prefers-reduced-motion"),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

describe("§12 reduced-motion 工具", () => {
  it("默认（无偏好）返回 smooth", () => {
    stubMatchMedia(false);
    expect(prefersReducedMotion()).toBe(false);
    expect(preferredScrollBehavior()).toBe("smooth");
  });

  it("系统开启减少动态效果时返回 auto", () => {
    stubMatchMedia(true);
    expect(prefersReducedMotion()).toBe(true);
    expect(preferredScrollBehavior()).toBe("auto");
  });
});
