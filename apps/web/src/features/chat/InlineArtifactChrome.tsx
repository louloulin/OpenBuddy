import { useEffect, useRef, useState, type ReactNode } from "react";
import { useFocusTrap } from "@/shared/ui/use-focus-trap";

/**
 * §10.1 内联产物的外围控件：全屏模态、更多菜单、类型缩略卡。
 * 复用 polish.css 已有的 `.ob-modal` 外壳与 shared 的焦点陷阱；不新增全局样式。
 */

/** 全屏预览：焦点锁在层内、Esc 关闭并归还焦点、点遮罩关闭。 */
export function ArtifactFullscreen({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, true);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div
      className="ob-modal__overlay inline-artifact__fs-overlay"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div ref={ref} className="ob-modal inline-artifact__fs" role="dialog" aria-modal="true" aria-label={`全屏预览：${title}`}>
        <header className="inline-artifact__fs-head">
          <span className="inline-artifact__fs-title">{title}</span>
          <button type="button" className="ob-modal__close" aria-label="关闭全屏预览" onClick={onClose}>✕</button>
        </header>
        <div className="inline-artifact__fs-body">{children}</div>
      </div>
    </div>
  );
}

/** 「更多」菜单：在工作区打开 / 下载 / 复制路径 / 让 AI 修复（无错误时禁用）。 */
export function ArtifactMoreMenu({
  path,
  onOpen,
  onDownload,
  canDownload,
  onAskFix,
  askFixEnabled,
}: {
  path: string;
  onOpen: () => void;
  onDownload?: () => void;
  canDownload: boolean;
  onAskFix?: () => void;
  askFixEnabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const copy = async () => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) await navigator.clipboard.writeText(path);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* 剪贴板不可用时静默 */
    }
  };

  return (
    <div className="inline-artifact__more-wrap" ref={ref}>
      <button
        type="button"
        className="artifact-card__op"
        aria-label="更多操作"
        aria-haspopup="menu"
        aria-expanded={open}
        data-tip="更多"
        onClick={() => setOpen((value) => !value)}
      >
        ⋯
      </button>
      {open && (
        <div className="inline-artifact__menu" role="menu" aria-label="更多操作">
          <button type="button" role="menuitem" onClick={() => { setOpen(false); onOpen(); }}>在工作区打开</button>
          <button type="button" role="menuitem" disabled={!canDownload} onClick={() => { setOpen(false); onDownload?.(); }}>下载</button>
          <button type="button" role="menuitem" onClick={() => void copy()}>复制路径</button>
          <button
            type="button"
            role="menuitem"
            disabled={!askFixEnabled}
            title={askFixEnabled ? "让 AI 修复预览中的运行错误" : "预览无错误时不可用"}
            onClick={() => { setOpen(false); onAskFix?.(); }}
          >
            让 AI 修复
          </button>
          {copied && <span className="inline-artifact__menu-note" role="status">已复制</span>}
        </div>
      )}
    </div>
  );
}

/** pptx/pdf/docx/xlsx(sheet) 的类型缩略卡：不引入新依赖，用类型字母块。 */
export function ArtifactThumbnail({ kind, glyph, label, fileName }: { kind: string; glyph: string; label: string; fileName: string }) {
  return (
    <div className="inline-artifact__thumb" data-testid="inline-artifact-thumb" data-kind={kind}>
      <span className="inline-artifact__thumb-glyph" aria-hidden>{glyph}</span>
      <span className="inline-artifact__thumb-text">
        <span className="inline-artifact__thumb-label">{label}</span>
        <span className="inline-artifact__thumb-name" title={fileName}>{fileName}</span>
      </span>
    </div>
  );
}
