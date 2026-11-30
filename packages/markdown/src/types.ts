import type { ReactNode, MouseEvent } from "react";

export type MarkdownTheme = "legacy" | "loose" | "reasoning";

export type PathType = "file" | "directory" | "symbol" | "unknown";

export type CodeBlockAction = {
  id: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  onClick: (code: string, language: string) => void;
  condition?: (code: string, language: string) => boolean;
};

/**
 * 代码块就地运行 (20261128-ui §10.2). The app supplies the renderer because it owns
 * the sandbox frame and the save dialog; the markdown package only decides when to
 * show the 预览 tab and whether to switch to it automatically.
 */
export type CodePreviewRenderer = {
  render: (props: {
    code: string;
    language: string;
    requestId?: string;
  }) => ReactNode;
  /** Auto-switch to preview once an html/svg fence closes. Default on. */
  autoPreview?: boolean;
  /** Fences larger than this stay on source (manual preview still works). Default 200 KB. */
  autoPreviewMaxChars?: number;
};

export type UrlPreviewConfig = {
  /** Off unless the app opts in (cards only make sense in the chat transcript). */
  enabled?: boolean;
  /** Optional main-process metadata. Absent / failing falls back to the skeleton. */
  resolve?: (url: string) => Promise<{ title?: string; description?: string } | null>;
};

export type PathClickHandler = {
  onPathClick: (
    path: string,
    type: PathType,
    range?: { start: number; end?: number },
  ) => void;
};

export type MarkdownConfig = {
  /** Workspace cwd for relative path resolution (Phase 3). */
  cwd?: string;
  requestId?: string;
  pathClickHandler?: PathClickHandler;
  resolveCode?: (
    requestId: string,
    code: string,
    paths?: string[],
  ) => Promise<PathType>;
  openCodeLink?: (requestId: string, code: string, type: PathType) => void;
  renderInlineCodePathIcon?: (info: {
    code: string;
    purePath: string;
    type: PathType;
  }) => ReactNode;
  /**
   * Apply code to a file. `preferredPath` comes from fence meta when present
   * (e.g. `ts:1:20:src/foo.ts` → `src/foo.ts`).
   */
  onApplyCode?: (
    code: string,
    language: string,
    preferredPath?: string,
  ) => void;
  onCodeBlockAction?: (
    action: string,
    code: string,
    language: string,
    requestId?: string,
  ) => void;
  codeBlockActions?: CodeBlockAction[];
  imageUrlResolver?: (src: string) => string;
  imageUrlResolverAsync?: (src: string) => Promise<string | null | undefined>;
  onImageResolveError?: (error: unknown, info: { src: string }) => void;
  customUrlSchemes?: Array<{
    scheme: string;
    linkifyValidate?: (text: string, pos: number) => number;
  }>;
  onLinkClick?: (info: {
    href: string;
    title?: string | null;
    children: ReactNode;
    event: MouseEvent<HTMLAnchorElement>;
  }) => boolean | void;
  onDownloadMermaid?: (svg: string, code: string) => void;
  onPreviewMermaid?: (svg: string, code: string) => void;
  /** 代码块就地运行：html/svg 预览 tab 的渲染器 (§10.2)。 */
  codePreview?: CodePreviewRenderer;
  /** 独立成行的 URL 渲染为预览卡 (§7.5)。 */
  urlPreview?: UrlPreviewConfig;
  /**
   * 表格块操作 (WorkBuddy 对齐): "add-to-chat" 把表格的 Markdown 放回输入框 (§7.5)。
   * "expand" / "download" 由 markdown 包自己处理（放大 / 另存为）。
   */
  onTableAction?: (action: "add-to-chat", markdown: string) => void;
  /**
   * 「在右侧面板打开」表格 (§7.5)。只有在宿主提供了右侧面板目标时才传入；
   * 未提供时不渲染该按钮，避免出现点了没反应的入口。
   */
  onTableOpenPanel?: (markdown: string) => void;
  expandThreshold?: number;
};

export type MarkdownProps = {
  children: string;
  /** When false, streaming is still in progress (gate mermaid etc.). */
  complete?: boolean;
  markdownTheme?: MarkdownTheme;
  config?: MarkdownConfig;
  /** Host UI theme for mermaid / diagrams (Phase 2). */
  theme?: "light" | "dark";
};
