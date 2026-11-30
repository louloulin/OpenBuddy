import { afterEach, describe, expect, it, vi } from "vitest";
import { scrollChatToMessage, scrollChatToTop } from "../chat-navigation";

afterEach(() => { document.body.innerHTML = ""; });

function mountScroll(inner = ""): { container: HTMLDivElement; scrollTo: ReturnType<typeof vi.fn> } {
  const container = document.createElement("div");
  container.className = "chatview__scroll";
  const scrollTo = vi.fn();
  (container as unknown as { scrollTo: typeof scrollTo }).scrollTo = scrollTo;
  container.innerHTML = inner;
  document.body.appendChild(container);
  return { container, scrollTo };
}

describe("对话导航 §11", () => {
  it("没有对话区时返回 false", () => {
    expect(scrollChatToTop()).toBe(false);
    expect(scrollChatToMessage("m1")).toBe(false);
  });

  it("回到顶部会平滑滚到 top: 0", () => {
    const { scrollTo } = mountScroll();
    expect(scrollChatToTop()).toBe(true);
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
  });

  it("按 data-msg-ids 定位回合并滚动到其位置", () => {
    const { scrollTo } = mountScroll('<div data-msg-ids="m1 m2"></div>');
    expect(scrollChatToMessage("m2")).toBe(true);
    expect(scrollTo).toHaveBeenCalledTimes(1);
    const arg = scrollTo.mock.calls[0][0] as { top: number; behavior: string };
    expect(arg.behavior).toBe("smooth");
    expect(typeof arg.top).toBe("number");
  });

  it("找不到消息时返回 false 且不滚动", () => {
    const { scrollTo } = mountScroll('<div data-msg-ids="m1"></div>');
    expect(scrollChatToMessage("missing")).toBe(false);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("减少动态效果时用 auto 瞬时滚动（§12）", () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try {
      const { scrollTo } = mountScroll();
      expect(scrollChatToTop()).toBe(true);
      expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
    } finally {
      window.matchMedia = original;
    }
  });
});
