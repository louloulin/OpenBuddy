import { useEffect, useMemo } from "react";
import { createMarkdownHostConfig } from "@openbuddy/markdown/markdown-host";
import type { MarkdownConfig } from "@openbuddy/markdown";
import { citationIndexFromHref } from "@openbuddy/chat-core/citations";
import type { Ai2uiAction } from "@openbuddy/protocol/ai2ui";
import { ai2uiActionSummary } from "@openbuddy/protocol/ai2ui";
import { CodeBlockPreview } from "../CodeBlockPreview";

/** Markdown host config for the chat transcript (§7.5 / §7.7 / §8 / §10.2). */
export function useChatMarkdownConfig(opts: {
  cwd?: string;
  sessionId: string | null;
  toast: (msg: string) => void;
  insertComposerBlock: (markdown: string) => void;
  codeAutoPreview: boolean;
  sendAction: (action: Ai2uiAction) => void;
  streaming: boolean;
}): MarkdownConfig {
  const { cwd, sessionId, toast, insertComposerBlock, codeAutoPreview, sendAction, streaming } = opts;
  const base = useMemo(() => createMarkdownHostConfig({
    cwd,
    sessionId,
    onToast: toast,
    // WorkBuddy 表格块「添加到对话」：把表格 Markdown 放回输入框。
    onAddTableToChat: (markdown) => insertComposerBlock(markdown),
    // 代码块就地运行 (§10.2)：html/svg 预览由 app 持有的沙箱 + 产物链路渲染。
    codePreview: {
      autoPreview: codeAutoPreview,
      render: ({ code, language }) => (
        <CodeBlockPreview code={code} language={language} sessionId={sessionId ?? undefined} cwd={cwd} onToast={toast} />
      ),
    },
    // 独立成行 URL 渲染预览卡 (§7.5)：无主进程抓取时用骨架（域名 + 路径）。
    urlPreview: { enabled: true },
  }), [cwd, sessionId, toast, insertComposerBlock, codeAutoPreview]);

  const config = useMemo<MarkdownConfig>(() => ({
    ...base,
    customUrlSchemes: [{ scheme: "openbuddy-cite" }],
    onLinkClick: (info: Parameters<NonNullable<MarkdownConfig["onLinkClick"]>>[0]) => {
      const index = citationIndexFromHref(info.href);
      if (index !== undefined) {
        info.event.preventDefault();
        window.dispatchEvent(new CustomEvent("openbuddy:cite", { detail: { index, x: info.event.clientX, y: info.event.clientY } }));
        return false;
      }
      return base.onLinkClick?.(info);
    },
  }), [base]);

  // §8 M2-6: ```ai2ui blocks are rendered by the Markdown host; their actions come back here.
  useEffect(() => {
    const onAction = (event: Event) => {
      if (streaming) return;
      const action = (event as CustomEvent<Ai2uiAction>).detail;
      if (action?.surfaceId) sendAction(action);
    };
    window.addEventListener("openbuddy:ai2ui-action", onAction);
    return () => window.removeEventListener("openbuddy:ai2ui-action", onAction);
  }, [streaming, sendAction]);

  return config;
}

/** The visible capsule text for an AI2UI submit (used when sending the user message). */
export function ai2uiActionText(action: Ai2uiAction): string {
  return ai2uiActionSummary(action);
}
