import { useCallback, useEffect, useMemo } from "react";
import type { BenchTarget } from "../../workbench";
import type { ChatMessage } from "@/features/chat/state/session-store";

/**
 * 模型在会话里第一次真正调用浏览器 / 电脑工具时，把对应的右侧舱推到眼前（对标 Codex / Lumos）。
 *
 * - 每个会话、每类工具只自动打开一次，标记写入 sessionStorage：从首页重进同一会话也不反复抢焦点。
 * - 面板已开在其它标签时也会切到对应标签，而不是只置标记什么都不做。
 * - 用户手动关闭后写入标记，后续模型再用浏览器 / 电脑不会重开；顶栏入口仍在。
 */
export function useBrowserAutoOpen(opts: {
  sessionId: string | null;
  messages: ChatMessage[];
  showBench: (target: BenchTarget) => void;
  setPanelOpen: (open: boolean) => void;
  /** 当前工作台停在哪个固定类目：关闭时只标记这一类，避免误伤另一舱的自动打开。 */
  activeBenchTab: string | null;
}): () => void {
  const { sessionId, messages, showBench, setPanelOpen, activeBenchTab } = opts;
  const usesTool = (kind: string) => messages.some((message) => (message.parts ?? []).some(
    (part) => part.kind === "tool_call" && (part.toolCall.kind === kind || part.toolCall.title === kind),
  ));
  const usedBrowser = useMemo(() => usesTool("ob_browser_use"), [messages]);
  const usedComputer = useMemo(() => usesTool("ob_computer_use"), [messages]);
  const browserKey = sessionId ? `openbuddy.browser.auto.${sessionId}` : null;
  const computerKey = sessionId ? `openbuddy.computer.auto.${sessionId}` : null;

  useEffect(() => {
    if (!sessionId || !usedBrowser || !browserKey) return;
    try {
      if (sessionStorage.getItem(browserKey)) return;
      sessionStorage.setItem(browserKey, "1");
    } catch {
      // 隐私模式 / 存储不可用时退化为每次挂载最多一次。
    }
    showBench({ kind: "browser" });
  }, [sessionId, usedBrowser, browserKey, showBench]);

  useEffect(() => {
    if (!sessionId || !usedComputer || !computerKey) return;
    try {
      if (sessionStorage.getItem(computerKey)) return;
      sessionStorage.setItem(computerKey, "1");
    } catch {
      // 隐私模式 / 存储不可用时退化为每次挂载最多一次。
    }
    showBench({ kind: "computer" });
  }, [sessionId, usedComputer, computerKey, showBench]);

  return useCallback(() => {
    // 只标记用户真正关掉的那个舱；关在工作台其它标签时不写标记，后续工具调用仍可把舱推到眼前。
    const key = activeBenchTab === "browser" ? browserKey : activeBenchTab === "computer" ? computerKey : null;
    if (key) {
      try { sessionStorage.setItem(key, "1"); } catch { /* ignore */ }
    }
    setPanelOpen(false);
  }, [activeBenchTab, browserKey, computerKey, setPanelOpen]);
}
