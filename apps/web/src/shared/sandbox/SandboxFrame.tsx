import { useEffect, useRef, useState } from "react";
import { inlinePreviewUrl } from "@openbuddy/client/api/files";

/**
 * 统一沙箱 (20261128-ui §10.3): every place that runs HTML (workbench file preview,
 * code-block preview, inline artifacts) goes through this frame.
 *
 * - The document always comes from `ob-preview://` (its own origin, CSP from the host);
 *   `html` is served by the `inline` route, `src` is a file URL from `previewUrl`.
 * - `sandbox="allow-scripts"` only: no same-origin, forms, modals, popups or top navigation.
 * - Inline documents carry a small runtime that posts height and errors; only messages
 *   whose `source` is this iframe's window are accepted.
 */
export const SANDBOX = "allow-scripts";

export type SandboxMessage =
  | { type: "height"; height: number }
  | { type: "error"; message: string; line?: number }
  | { type: "console"; level: "error"; text: string }
  /** §10.4 选中修改：iframe 内运行时回传被点选元素的 CSS 选择器与可读文本。 */
  | { type: "select"; selector: string; label?: string; text?: string };

/** 父窗口 → iframe：打开 / 关闭元素选择模式（运行时脚本据此高亮并拾取元素）。 */
export function sandboxPickerCommand(enabled: boolean): { source: string; type: "picker"; enabled: boolean } {
  return { source: "ob-sandbox-parent", type: "picker", enabled };
}

export function parseSandboxMessage(data: unknown): SandboxMessage | null {
  if (!data || typeof data !== "object") return null;
  const m = data as Record<string, unknown>;
  if (m.source !== "ob-sandbox") return null;
  if (m.type === "height" && typeof m.height === "number" && Number.isFinite(m.height) && m.height >= 0) return { type: "height", height: m.height };
  if (m.type === "error" && typeof m.message === "string") return { type: "error", message: m.message.slice(0, 500), line: typeof m.line === "number" ? m.line : undefined };
  if (m.type === "console" && m.level === "error" && typeof m.text === "string") return { type: "console", level: "error", text: m.text.slice(0, 500) };
  if (m.type === "select" && typeof m.selector === "string" && m.selector.trim()) {
    return {
      type: "select",
      selector: m.selector.slice(0, 500),
      label: typeof m.label === "string" ? m.label.slice(0, 80) : undefined,
      text: typeof m.text === "string" ? m.text.slice(0, 200) : undefined,
    };
  }
  return null;
}

type SandboxFrameProps = {
  title: string;
  /** HTML that only exists in the chat. */
  html?: string;
  /** A file preview URL (`previewUrl(path)`). */
  src?: string;
  className?: string;
  style?: React.CSSProperties;
  /** Grow with the document (inline documents only), clamped to [minHeight, maxHeight]. */
  autoHeight?: { min: number; max: number };
  onError?: (message: string) => void;
  /** §10.4 选中修改：打开后由运行时高亮并可点选元素。 */
  picker?: boolean;
  onSelectElement?: (info: { selector: string; label?: string; text?: string }) => void;
};

export function SandboxFrame({ title, html, src, className, style, autoHeight, onError, picker, onSelectElement }: SandboxFrameProps) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState<number | undefined>(undefined);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const onSelectRef = useRef(onSelectElement);
  onSelectRef.current = onSelectElement;

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!ref.current || event.source !== ref.current.contentWindow) return;
      const message = parseSandboxMessage(event.data);
      if (!message) return;
      if (message.type === "height") setHeight(message.height);
      else if (message.type === "select") onSelectRef.current?.({ selector: message.selector, label: message.label, text: message.text });
      else onErrorRef.current?.(message.type === "error" ? message.message : message.text);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // Tell the runtime when picker mode turns on/off (and once the document loads).
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    const send = () => {
      try { frame.contentWindow?.postMessage(sandboxPickerCommand(Boolean(picker)), "*"); } catch { /* frame not ready */ }
    };
    send();
    frame.addEventListener("load", send);
    return () => frame.removeEventListener("load", send);
  }, [picker, html, src]);

  const url = html !== undefined ? inlinePreviewUrl(html) : src;
  const sized = autoHeight
    ? { height: `${Math.min(Math.max(height ?? autoHeight.min, autoHeight.min), autoHeight.max)}px` }
    : undefined;
  return (
    <iframe
      ref={ref}
      className={className}
      style={{ ...style, ...sized }}
      src={url}
      title={title}
      sandbox={SANDBOX}
      referrerPolicy="no-referrer"
      data-sandbox-frame=""
    />
  );
}
