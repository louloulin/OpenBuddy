/**
 * DOCX 内置预览（20261206 OF-3）—— 高保真、离线的只读展示。
 *
 * 数据来自 `packages/client` 的 `office_preview_docx`：宿主把 DOCX 解析成结构化
 * 文档（标题 / 段落 / 列表 / 表格 / 图片 / 分页），这里只负责渲染。
 * 图片以 data URI 内联，不发任何网络请求。
 */
import { useEffect, useState, type ReactNode } from "react";
import { artifactEditDocx, officePreviewDocx } from "@openbuddy/client/api/artifacts";
import { openUrl } from "@openbuddy/client/api/files";
import { copyText } from "@openbuddy/platform/clipboard";
import { friendlyError } from "@openbuddy/chat-core/error-format";
import type { DocxBlock, DocxCell, DocxPreview, DocxRun } from "@openbuddy/protocol/office-preview";
import "./docx-preview.css";

type Mode = "rendered" | "source";

const HEADING_TAG: Record<number, "h1" | "h2" | "h3" | "h4" | "h5" | "h6"> = {
  1: "h1", 2: "h2", 3: "h3", 4: "h4", 5: "h5", 6: "h6",
};

export function DocxPreview({ path, version = 0, sessionId, onSaved, onToast }: {
  path: string;
  /** Bumped when the file changes; forces a reload. */
  version?: number;
  /** Needed to save paragraph edits; without it the document stays read-only. */
  sessionId?: string;
  /** The host accepted an edit: the workbench should pick up the new version. */
  onSaved?: () => void;
  onToast?: (message: string) => void;
}) {
  const [doc, setDoc] = useState<DocxPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("rendered");
  /** Internal reload after a save (the host may not bump `version` yet). */
  const [reloadKey, setReloadKey] = useState(0);
  /** The paragraph currently being edited (0-based, from `block.paragraph`). */
  const [editing, setEditing] = useState<{ paragraph: number; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    setDoc(null);
    setError(null);
    setEditing(null);
    officePreviewDocx(path).then(
      (value) => { if (alive) setDoc(value); },
      (e) => { if (alive) setError(friendlyError(e)); },
    );
    return () => { alive = false; };
  }, [path, version, reloadKey]);

  const save = async () => {
    if (!doc || !sessionId || !editing || saving) return;
    setSaving(true);
    try {
      await artifactEditDocx({
        sessionId,
        path,
        edits: [{ paragraph: editing.paragraph, text: editing.text }],
        expectedHash: doc.meta.hash,
      });
      setEditing(null);
      onToast?.("已保存段落");
      setReloadKey((key) => key + 1);
      onSaved?.();
    } catch (e) {
      const message = friendlyError(e);
      onToast?.(`保存失败：${message}`);
      // 文件已被外部修改：丢掉草稿并重新载入，避免用过期内容覆盖。
      if (message.includes("stale_file")) {
        setEditing(null);
        setReloadKey((key) => key + 1);
      }
    } finally {
      setSaving(false);
    }
  };

  const copy = async () => {
    if (!doc) return;
    try {
      await copyText(doc.text);
      onToast?.("已复制全文");
    } catch (e) {
      onToast?.(`复制失败：${friendlyError(e)}`);
    }
  };

  if (error) {
    return (
      <div className="bench-preview bench-preview--empty">
        <div className="bench-empty">
          <div className="bench-empty__title">无法预览这个 Word 文档</div>
          <div className="bench-empty__hint">{error}</div>
        </div>
      </div>
    );
  }
  if (!doc) {
    return (
      <div className="bench-preview bench-preview--doc">
        <div className="bench-skeleton" aria-label="正在解析文档"><span /><span /><span /></div>
      </div>
    );
  }

  return (
    <div className="bench-preview bench-preview--doc">
      <div className="bench-preview__toolbar">
        <div className="bench-seg" role="tablist" aria-label="Word 显示方式">
          <button type="button" role="tab" aria-selected={mode === "rendered"} className={"bench-seg__opt" + (mode === "rendered" ? " bench-seg__opt--on" : "")} onClick={() => setMode("rendered")}>排版</button>
          <button type="button" role="tab" aria-selected={mode === "source"} className={"bench-seg__opt" + (mode === "source" ? " bench-seg__opt--on" : "")} onClick={() => setMode("source")}>原文</button>
        </div>
        <div className="docx-preview__meta">
          <span>{doc.meta.partCount} 个部件</span>
          {doc.meta.imageCount > 0 && <span>{doc.meta.imageCount} 张图片</span>}
          <button type="button" className="bench-btn bench-btn--ghost" onClick={() => void copy()}>复制全文</button>
        </div>
      </div>
      {doc.meta.warnings.length > 0 && (
        <div className="docx-preview__warnings" role="status">
          {doc.meta.warnings.map((warning) => <span key={warning}>{warning}</span>)}
        </div>
      )}
      {editing && (
        <div className="docx-preview__editor" role="dialog" aria-label="编辑段落">
          <div className="docx-preview__editor-head">
            <span>第 {editing.paragraph + 1} 段</span>
            <span className="docx-preview__editor-hint">只改文字，保留原格式；换行用回车</span>
          </div>
          <textarea
            className="docx-preview__textarea"
            value={editing.text}
            autoFocus
            onChange={(event) => setEditing({ paragraph: editing.paragraph, text: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Escape") { event.preventDefault(); if (!saving) setEditing(null); }
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void save(); }
            }}
          />
          <div className="docx-preview__editor-actions">
            <button type="button" className="bench-btn" disabled={saving} onClick={() => setEditing(null)}>取消</button>
            <button type="button" className="bench-btn bench-btn--primary" disabled={saving} onClick={() => void save()}>
              {saving ? "保存中…" : "保存段落"}
            </button>
          </div>
        </div>
      )}
      {mode === "source" ? (
        <pre className="docx-preview__source">{doc.text}</pre>
      ) : (
        <article className="docx-preview__doc">
          <Blocks blocks={doc.blocks} onEdit={sessionId ? (paragraph, text) => setEditing({ paragraph, text }) : undefined} />
        </article>
      )}
      {doc.meta.truncated && <div className="bench-preview__note">文档较大，预览只显示部分内容；用「用默认应用打开」查看完整文件。</div>}
    </div>
  );
}

/** 渲染一组块（列表会合并成真正的列表）。 */
/** 段落上的列表信息（没有列表时为 null）。 */
function listOf(block: DocxBlock | undefined): { ordered: boolean; level: number } | null {
  return block && block.kind === "paragraph" && block.list ? block.list : null;
}

function Blocks({ blocks, onEdit }: { blocks: DocxBlock[]; onEdit?: (paragraph: number, text: string) => void }) {
  const out: ReactNode[] = [];
  let index = 0;
  while (index < blocks.length) {
    const block = blocks[index];
    const list = listOf(block);
    if (list) {
      const ordered = list.ordered;
      const items: DocxBlock[] = [];
      // 连续且同类型的列表项合成一个列表（有序与项目符号分开）。
      while (index < blocks.length && listOf(blocks[index])?.ordered === ordered) {
        items.push(blocks[index]);
        index += 1;
      }
      out.push(<List key={`list-${index}`} items={items} />);
      continue;
    }
    out.push(<BlockView key={`block-${index}`} block={block} onEdit={onEdit} />);
    index += 1;
  }
  return <>{out}</>;
}

/** 列表项（按层级嵌套）。 */
interface ListNode {
  runs: DocxRun[];
  level: number;
  children: ListNode[];
}

/** 把带层级的列表段落折成树。 */
function buildList(items: DocxBlock[]): ListNode[] {
  const roots: ListNode[] = [];
  const stack: ListNode[] = [];
  for (const item of items) {
    const level = item.kind === "paragraph" ? item.list?.level ?? 0 : 0;
    const node: ListNode = { runs: item.kind === "paragraph" ? item.runs : [], level, children: [] };
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
    else roots.push(node);
    stack.push(node);
  }
  return roots;
}

function renderList(nodes: ListNode[]): ReactNode[] {
  return nodes.map((node, i) => (
    <li key={i} className="docx-preview__li">
      <Runs runs={node.runs} />
      {node.children.length > 0 && renderList(node.children)}
    </li>
  ));
}

function List({ items }: { items: DocxBlock[] }) {
  const ordered = Boolean(items[0].kind === "paragraph" && items[0].list?.ordered);
  const Tag = ordered ? "ol" : "ul";
  return <Tag className="docx-preview__list">{renderList(buildList(items))}</Tag>;
}

/** 单个块；可编辑的正文段落带一个「改这段」入口。 */
function BlockView({ block, onEdit }: { block: DocxBlock; onEdit?: (paragraph: number, text: string) => void }) {
  let runs: DocxRun[] | null = null;
  let paragraph: number | null = null;
  if (block.kind === "paragraph" || block.kind === "heading" || block.kind === "quote") {
    runs = block.runs;
    paragraph = typeof block.paragraph === "number" ? block.paragraph : null;
  }
  const body = renderBlock(block);
  if (!runs || paragraph === null || !onEdit) return body;
  return (
    <div className="docx-preview__block">
      {body}
      <button
        type="button"
        className="docx-preview__edit"
        aria-label={`编辑第 ${paragraph + 1} 段`}
        onClick={() => onEdit(paragraph, runs.map((run) => run.text).join(""))}
      >改这段</button>
    </div>
  );
}

function renderBlock(block: DocxBlock): ReactNode {
  if (block.kind === "paragraph") {
    return (
      <p className={"docx-preview__p" + (block.align ? ` docx-preview__p--${block.align}` : "")}>
        <Runs runs={block.runs} />
      </p>
    );
  }
  if (block.kind === "heading") {
    const level = Math.min(6, Math.max(1, block.level));
    const Tag = HEADING_TAG[level] ?? "h2";
    return <Tag className={"docx-preview__h" + (block.title ? " docx-preview__h--title" : "")}><Runs runs={block.runs} /></Tag>;
  }
  if (block.kind === "quote") {
    return <blockquote className="docx-preview__quote"><Runs runs={block.runs} /></blockquote>;
  }
  if (block.kind === "image") {
    return (
      <figure className="docx-preview__figure">
        <img
          className="docx-preview__image"
          src={block.src}
          alt={block.alt ?? ""}
          style={{ width: block.width ? `${block.width}px` : undefined, height: block.height ? `${block.height}px` : undefined }}
        />
        {block.alt && <figcaption className="docx-preview__caption">{block.alt}</figcaption>}
      </figure>
    );
  }
  if (block.kind === "pagebreak") {
    return <hr className="docx-preview__pagebreak" />;
  }
  return <TableView rows={block.rows} widths={block.widths} />;
}

/** 表格（含合并单元格与表头）。 */
function TableView({ rows, widths }: { rows: DocxCell[][]; widths?: number[] }) {
  if (!rows.length) return null;
  const header = rows[0]?.some((cell) => cell.header);
  return (
    <div className="docx-preview__table-wrap">
      <table className="docx-preview__table">
        {widths && widths.length > 0 && (
          <colgroup>{widths.map((width, i) => <col key={i} style={{ width: `${Math.round(width / 15)}px` }} />)}</colgroup>
        )}
        <tbody>
          {rows.map((row, ri) => (
            <tr key={ri}>
              {row.map((cell, ci) => {
                const Tag = header && ri === 0 ? "th" : "td";
                return (
                  <Tag
                    key={ci}
                    colSpan={cell.colspan}
                    rowSpan={cell.rowspan}
                    style={cell.background ? { backgroundColor: `#${cell.background}` } : undefined}
                  >
                    <Blocks blocks={cell.blocks} />
                  </Tag>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 行内片段。 */
function Runs({ runs }: { runs: DocxRun[] }) {
  return (
    <>
      {runs.map((run, i) => {
        let node: ReactNode = run.text;
        if (run.bold) node = <strong>{node}</strong>;
        if (run.italic) node = <em>{node}</em>;
        if (run.underline) node = <u>{node}</u>;
        if (run.strike) node = <s>{node}</s>;
        const style = {
          ...(run.color ? { color: `#${run.color}` } : {}),
          ...(run.fontSize ? { fontSize: `${run.fontSize / 2}px` } : {}),
        };
        if (run.link) {
          node = (
            <a
              href={run.link}
              rel="noreferrer noopener"
              onClick={(event) => {
                event.preventDefault();
                void openUrl(run.link!);
              }}
            >
              {node}
            </a>
          );
        }
        return <span key={i} style={style}>{node}</span>;
      })}
    </>
  );
}
