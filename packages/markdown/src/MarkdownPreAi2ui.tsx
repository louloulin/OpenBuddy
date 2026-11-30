import { memo, useMemo } from "react";
import { validateAi2uiSurface } from "@openbuddy/protocol/ai2ui-validate";
import { ai2uiToMarkdown } from "@openbuddy/protocol/ai2ui-markdown";
import { useMarkdownHost } from "./host";
import "./ai2ui-block.css";

/**
 * ```` ```ai2ui ```` fenced block (20261128-ui §8.5 M2-5)。
 *
 * - 流式中（未闭合）只画骨架，避免把半截 JSON 当卡片解析。
 * - 闭合后解析 JSON → 校验：致命错误用 `ai2uiToMarkdown` 回退并标「简化显示」。
 * - 通过校验时交给宿主注入的渲染器（应用侧 `Ai2uiSurfaceView`）；未注入时同样回退文本。
 * - 解析失败给出明确提示，不抛错、不吞内容。
 */
export type Ai2uiParseResult = { surface: unknown } | { error: string };

export function parseAi2uiCode(content: string): Ai2uiParseResult {
  const text = content.trim();
  if (!text) return { error: "空内容" };
  try {
    return { surface: JSON.parse(text) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

type Props = {
  content?: string;
  complete?: boolean;
};

export const MarkdownPreAi2ui = memo(function MarkdownPreAi2ui({ content = "", complete = true }: Props) {
  const host = useMarkdownHost();
  const parsed = useMemo(() => (complete ? parseAi2uiCode(content) : null), [complete, content]);
  const validation = useMemo(
    () => (parsed && !("error" in parsed) ? validateAi2uiSurface(parsed.surface) : null),
    [parsed],
  );

  if (!complete) {
    return (
      <div className="md-ai2ui" data-ai2ui-skeleton="" aria-label="正在生成卡片" aria-busy="true">
        <div className="md-ai2ui__skeleton" aria-hidden="true"><span /><span /><span /></div>
        <div className="md-ai2ui__hint">正在生成卡片…</div>
      </div>
    );
  }

  if (!parsed || "error" in parsed) {
    return (
      <div className="md-ai2ui md-ai2ui--fallback" data-ai2ui-fallback="parse">
        <div className="md-ai2ui__note">卡片格式无法解析，已简化显示</div>
        <pre className="md-ai2ui__code">{content}</pre>
      </div>
    );
  }

  if (!validation || validation.fatal) {
    const markdown = validation ? ai2uiToMarkdown(validation.surface) : "";
    return (
      <div className="md-ai2ui md-ai2ui--fallback" data-ai2ui-fallback="fatal">
        <div className="md-ai2ui__note">该卡片无法显示，已简化显示</div>
        <pre className="md-ai2ui__markdown">{markdown}</pre>
      </div>
    );
  }

  if (host.renderAi2ui) {
    return (
      <div className="md-ai2ui" data-ai2ui-surface={validation.surface.surfaceId}>
        {host.renderAi2ui(parsed.surface)}
      </div>
    );
  }

  return (
    <div className="md-ai2ui md-ai2ui--fallback" data-ai2ui-fallback="host">
      <div className="md-ai2ui__note">卡片预览不可用，已简化显示</div>
      <pre className="md-ai2ui__markdown">{ai2uiToMarkdown(validation.surface)}</pre>
    </div>
  );
});
