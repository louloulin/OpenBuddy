import { Children, cloneElement, isValidElement, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMarkdownHost } from "./host";
import "./table.css";

/** Serialize a rendered <table> back into a GFM Markdown table. */
export function tableToMarkdown(table: HTMLTableElement | null): string {
  if (!table) return "";
  const rows = [...table.querySelectorAll("tr")].map((row) =>
    [...row.querySelectorAll("th,td")].map((cell) =>
      (cell.textContent ?? "").replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ").trim(),
    ),
  );
  if (!rows.length) return "";
  const width = Math.max(...rows.map((row) => row.length));
  const pad = (row: string[]) => [...row, ...Array(width - row.length).fill("")];
  const [head, ...body] = rows.map(pad);
  const lines = [
    `| ${head.join(" | ")} |`,
    `| ${Array(width).fill("---").join(" | ")} |`,
    ...body.map((row) => `| ${row.join(" | ")} |`),
  ];
  return lines.join("\n");
}

/** RFC 4180 CSV: cell-internal newlines collapse to spaces; cells with comma/quote are quoted. */
export function tableToCsv(table: HTMLTableElement | null): string {
  if (!table) return "";
  const rows = [...table.querySelectorAll("tr")].map((row) =>
    [...row.querySelectorAll("th,td")].map((cell) => {
      const value = (cell.textContent ?? "").replace(/\s*\n\s*/g, " ").trim();
      return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
    }),
  );
  return rows.map((row) => row.join(",")).join("\n");
}

/**
 * Table block actions (WorkBuddy parity, 20261124 §0.4-M; 20261128-ui §7.5):
 * a floating menu at the table's top-right with 引用 / 复制为 CSV / 在右侧面板打开,
 * plus 放大 / 下载. The table scrolls horizontally with its first column pinned.
 */
export const MarkdownTable = memo(function MarkdownTable({
  children,
  onAddToChat,
  onOpenPanel,
}: {
  children: ReactNode;
  onAddToChat?: (markdown: string) => void;
  /** 「在右侧面板打开」由 app 接线 (20261128-ui §7.5)；未提供时不渲染该按钮。 */
  onOpenPanel?: (markdown: string) => void;
}) {
  const host = useMarkdownHost();
  const tableRef = useRef<HTMLTableElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  // The renderer hands us the <table> element; we only attach a ref to read it back.
  const child = Children.only(children);
  const table = isValidElement(child)
    ? cloneElement(child as React.ReactElement<{ ref?: React.Ref<HTMLTableElement> }>, { ref: tableRef })
    : child;

  const markdown = useMemo(() => tableToMarkdown(tableRef.current), [expanded]);

  const download = useCallback(async () => {
    try {
      const target = await host.saveDialog({ title: "下载表格", defaultPath: "table.md" });
      if (!target) return;
      await host.exportTextFile(target, tableToMarkdown(tableRef.current));
    } catch {
      /* the host decides how to report; the button simply does nothing */
    }
  }, [host]);

  const copyCsv = useCallback(() => {
    const csv = tableToCsv(tableRef.current);
    if (!csv) return;
    host.copyText(csv).then(() => setCopied(true)).catch(() => {
      /* clipboard unavailable: leave the label unchanged */
    });
  }, [host]);

  const openPanel = useCallback(() => {
    onOpenPanel?.(tableToMarkdown(tableRef.current));
  }, [onOpenPanel]);

  return (
    <>
      <div className="md-table-wrapper">
        <div className="md-table-actions">
          {onAddToChat && (
            <button
              type="button"
              className="md-table-action"
              onClick={() => onAddToChat(tableToMarkdown(tableRef.current))}
              aria-label="添加到对话"
            >
              引用
            </button>
          )}
          <button type="button" className="md-table-action" onClick={copyCsv} aria-label="复制为 CSV">
            {copied ? "已复制" : "复制为 CSV"}
          </button>
          {onOpenPanel && (
            <button type="button" className="md-table-action" onClick={openPanel} aria-label="在右侧面板打开">
              在右侧面板打开
            </button>
          )}
          <button type="button" className="md-table-action" onClick={() => setExpanded(true)} aria-label="放大表格">放大</button>
          <button type="button" className="md-table-action" onClick={() => void download()} aria-label="下载表格">下载</button>
        </div>
        <div className="md-table-scroll">{table}</div>
      </div>
      {expanded && (
        <div className="md-table-expanded" role="dialog" aria-modal="true" aria-label="放大的表格" onClick={() => setExpanded(false)}>
          <div className="md-table-expanded__panel" onClick={(event) => event.stopPropagation()}>
            <div className="md-table-expanded__head">
              <span>表格</span>
              <button type="button" className="md-table-action" onClick={() => setExpanded(false)} aria-label="关闭">关闭</button>
            </div>
            <pre className="md-table-expanded__body">{markdown || tableToMarkdown(tableRef.current)}</pre>
          </div>
        </div>
      )}
    </>
  );
});
