import { useCallback, useEffect, useMemo } from "react";
import type { BenchTarget } from "../../workbench";
import type { ChatMessage } from "@/features/chat/state/session-store";

/**
 * 模型在会话里第一次真正调用浏览器工具时，把右侧浏览器舱推到眼前（对标 Codex / Lumos）。
 *
 * - 每个会话只自动打开一次，标记写入 sessionStorage：从首页重进同一会话也不反复抢焦点。
 * - 面板已开在其它标签时也会切到浏览器标签，而不是只置标记什么都不做。
 * - 用户手动关闭后写入标记，后续模型再用浏览器不会重开；顶栏地球入口仍在。
 */
export function useBrowserAutoOpen(opts: {
  sessionId: string | null;
  messages: ChatMessage[];
  showBench: (target: BenchTarget) => void;
  setPanelOpen: (open: boolean) => void;
}): () => void {
  const { sessionId, messages, showBench, setPanelOpen } = opts;
  const usedBrowser = useMemo(
    () => messages.some((message) => (message.parts ?? []).some(
      (part) => part.kind === "tool_call" && (part.toolCall.kind === "ob_browser_use" || part.toolCall.title === "ob_browser_use"),
    )),
    [messages],
  );
  const key = sessionId ? `openbuddy.browser.auto.${sessionId}` : null;

  useEffect(() => {
    if (!sessionId || !usedBrowser || !key) return;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, "1");
    } catch {
      // 隐私模式 / 存储不可用时退化为每次挂载最多一次。
    }
    showBench({ kind: "browser" });
  }, [sessionId, usedBrowser, key, showBench]);

  return useCallback(() => {
    if (key) {
      try { sessionStorage.setItem(key, "1"); } catch { /* ignore */ }
    }
    setPanelOpen(false);
  }, [key, setPanelOpen]);
}
