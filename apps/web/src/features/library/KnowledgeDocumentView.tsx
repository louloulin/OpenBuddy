import type { ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import { Columns3, Eye, FileText, PencilLine, Trash2 } from "@/shared/icons/lucide";
import type { KnowledgeDocument } from "@openbuddy/client/agent-client";
import { remarkWikiLink, wikiTarget } from "./remark-wikilink";

/** 标题的纯文本（用于检索命中回溯时按文字定位标题）。 */
function nodeText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  if (typeof node === "object") {
    const element = node as { props?: { children?: ReactNode } };
    return nodeText(element.props?.children);
  }
  return "";
}

const heading = (tag: "h1" | "h2" | "h3" | "h4" | "h5" | "h6") =>
  function Heading({ children }: { children?: ReactNode }) {
    const Tag = tag;
    return <Tag data-heading={nodeText(children)}>{children}</Tag>;
  };

/** 稳定引用：避免每次渲染生成新组件类型导致标题 DOM 重挂载（高亮类会丢）。 */
const HEADING_COMPONENTS = {
  h1: heading("h1"),
  h2: heading("h2"),
  h3: heading("h3"),
  h4: heading("h4"),
  h5: heading("h5"),
  h6: heading("h6"),
};

export type KnowledgeViewMode = "edit" | "split" | "preview";
export type KnowledgeSaveState = "idle" | "saving" | "saved" | "conflict";

const SAVE_TEXT: Record<KnowledgeSaveState, string> = {
  idle: "",
  saving: "保存中…",
  saved: "已保存",
  conflict: "有冲突",
};

/**
 * 中栏：文档头部（路径 / 标签 / 保存状态 / 视图切换）+ 编辑与预览 + 状态栏。
 *
 * 与工作区解耦：所有写操作都通过回调交给上层，组件本身不直接调命令层。
 */
export function KnowledgeDocumentView({
  doc,
  view,
  onViewChange,
  draft,
  onEdit,
  saveState,
  dirty,
  conflict,
  onLoadDisk,
  onOverwrite,
  onRename,
  onRemove,
  onOpenNote,
}: {
  doc: KnowledgeDocument;
  view: KnowledgeViewMode;
  onViewChange: (mode: KnowledgeViewMode) => void;
  draft: string;
  onEdit: (value: string) => void;
  saveState: KnowledgeSaveState;
  dirty: boolean;
  conflict: { currentContent: string } | null;
  onLoadDisk: () => void;
  onOverwrite: () => void;
  onRename: () => void;
  onRemove: () => void;
  onOpenNote: (path: string) => void;
}) {
  const wordCount = doc.body.replace(/\s/g, "").length;
  return (
    <>
      <div className="kbw__docbar">
        <span className="kbw__docbar-title" title={doc.path}>
          <FileText size={14} strokeWidth={1.7} className="kbw__docbar-icon" aria-hidden="true" />
          <span className="kbw__docbar-path">{doc.path}</span>
        </span>
        <div className="kbw__docbar-tags">
          {doc.tags.slice(0, 3).map((tag) => (
            <span key={tag} className="kbw__tag">
              #{tag}
            </span>
          ))}
        </div>
        <div className="kbw__docbar-right">
          {(saveState !== "idle" || dirty) && (
            <span className={`kbw__save kbw__save--${saveState}`} role="status">
              <span className="kbw__save-dot" aria-hidden="true" />
              {SAVE_TEXT[saveState] || "未保存"}
            </span>
          )}
          <div className="kbw__segmented" role="group" aria-label="视图切换">
            {(
              [
                ["edit", "编辑", PencilLine],
                ["split", "分栏", Columns3],
                ["preview", "预览", Eye],
              ] as const
            ).map(([mode, label, Icon]) => (
              <button
                key={mode}
                type="button"
                className={`kbw__segmented-btn${view === mode ? " is-on" : ""}`}
                aria-pressed={view === mode}
                onClick={() => onViewChange(mode)}
                title={label}
              >
                <Icon size={13} strokeWidth={1.8} />
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="kbw__iconbtn kbw__iconbtn--ghost"
            onClick={onRename}
            aria-label="重命名笔记"
            title="重命名"
          >
            <PencilLine size={14} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            className="kbw__iconbtn kbw__iconbtn--ghost kbw__iconbtn--danger"
            onClick={onRemove}
            aria-label="删除笔记"
            title="删除"
          >
            <Trash2 size={14} strokeWidth={1.8} />
          </button>
        </div>
      </div>

      {conflict && (
        <div className="kbw__conflict" role="alert">
          <span>这个文件在外部被改过（Obsidian / 编辑器 / 同步盘）。当前内容不会覆盖磁盘上的版本。</span>
          <div className="kbw__conflict-actions">
            <button type="button" className="kbw__btn" onClick={onLoadDisk}>
              载入磁盘版本
            </button>
            <button type="button" className="kbw__btn kbw__btn--danger" onClick={onOverwrite}>
              仍然覆盖
            </button>
          </div>
        </div>
      )}

      <div className={`kbw__panes kbw__panes--${view}`}>
        {view !== "preview" && (
          <textarea
            className="kbw__editor"
            value={draft}
            onChange={(e) => onEdit(e.target.value)}
            spellCheck={false}
            aria-label="Markdown 编辑器"
          />
        )}
        {view !== "edit" && (
          <div className="kbw__preview">
            <ReactMarkdown
              remarkPlugins={[remarkGfm, remarkBreaks, remarkWikiLink]}
              // react-markdown 默认只放行 http(s)/mailto；`kb-wiki:` 会被清空，
              // 这里保留它，但仍然拦掉 javascript: 之类的危险协议。
              urlTransform={(url) => (url.startsWith("kb-wiki:") ? url : defaultUrlTransform(url))}
              components={{
                ...HEADING_COMPONENTS,
                a: ({ href, children, ...rest }) => {
                  const target = wikiTarget(href ?? "");
                  if (target) {
                    return (
                      <a
                        {...rest}
                        href="#"
                        className="kb-wiki-link"
                        onClick={(e) => {
                          e.preventDefault();
                          onOpenNote(target);
                        }}
                      >
                        {children}
                      </a>
                    );
                  }
                  return (
                    <a {...rest} href={href} target="_blank" rel="noreferrer">
                      {children}
                    </a>
                  );
                },
              }}
            >
              {doc.body}
            </ReactMarkdown>
          </div>
        )}
      </div>

      <div className="kbw__statusbar">
        <span>{wordCount} 字</span>
        <span className="kbw__dot" aria-hidden="true" />
        <span>{doc.headings.length} 个标题</span>
        <span className="kbw__dot" aria-hidden="true" />
        <span>{doc.links.length} 条双链</span>
        <span className="kbw__statusbar-spacer" />
        <span>更新于 {formatUpdated(doc.updatedAt)}</span>
      </div>
    </>
  );
}

/** 相对时间（更新于）。 */
function formatUpdated(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "—";
  const diff = Date.now() - ts;
  const min = Math.floor(diff / 60_000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day} 天前`;
  return new Date(ts).toLocaleDateString();
}
