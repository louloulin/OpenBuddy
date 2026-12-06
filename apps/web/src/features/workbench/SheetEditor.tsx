import { useEffect, useMemo, useRef, useState } from "react";
import { Save } from "@/shared/icons/lucide";
import { artifactEditCells } from "@openbuddy/client/agent-client";
import { friendlyError } from "@openbuddy/chat-core/error-format";
import { useFileContent } from "./ArtifactPreview";
import { AskEditBar } from "./AskEditBar";
import { formatAskEditSelection, type AskEditRequest } from "./ask-edit";
import { colIndex, colLabel, parseCellInput, readWorkbookGrids } from "./sheet-grid";

/** 超过这个规模只渲染前若干行列，避免大表卡住界面。 */
const MAX_ROWS = 200;
const MAX_COLS = 26;

type CellValue = string | number | boolean | null;
interface PendingEdit {
  sheet: string;
  ref: string;
  value: CellValue;
}

/** base64 → bytes（容忍 data: 前缀与空白）。 */
function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/^data:[^;]*;base64,/, "").replace(/\s/g, "");
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 文件字节的 sha256；不可用时返回 undefined（不阻断保存）。 */
async function sha256Hex(bytes: Uint8Array): Promise<string | undefined> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", bytes.buffer as ArrayBuffer);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return undefined;
  }
}

const displayOf = (value: CellValue): string =>
  value === null ? "" : typeof value === "boolean" ? (value ? "TRUE" : "FALSE") : String(value);

/**
 * XLSX 单元格编辑（OF-2）。加载 base64 → 解析出每张表的网格；点击单元格就地编辑，
 * 保存时只提交改动过的单元格，并带上读到文件时的 sha256 以防外部修改后盲存。
 */
export function SheetEditor({ path, sessionId, version, onClose, onSaved, onToast, onAskEdit }: {
  path: string;
  sessionId: string;
  version: number;
  onClose: () => void;
  onSaved: () => void;
  onToast: (msg: string) => void;
  /** 选区 → 「让 AI 修改这里」：沿用聊天侧既有的 onAskEdit 通道。 */
  onAskEdit?: (path: string, selected: string, mode: "edit" | "comment") => void;
}) {
  const loaded = useFileContent(path, "sheet", version);
  const grids = useMemo(() => (loaded?.base64 ? readWorkbookGrids(loaded.base64) : []), [loaded?.base64]);
  const [active, setActive] = useState(0);
  const [edits, setEdits] = useState<Map<string, PendingEdit>>(new Map());
  const [editing, setEditing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const hashRef = useRef<string | undefined>(undefined);
  /** 选区（OF-5）：anchor 是起点，focus 是拖到 / Shift 点到的一端。 */
  const [anchor, setAnchor] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const dragged = useRef(false);

  useEffect(() => { setActive(0); setEdits(new Map()); setEditing(null); setAnchor(null); setFocus(null); setAskOpen(false); }, [path]);
  useEffect(() => { setAnchor(null); setFocus(null); setAskOpen(false); }, [active]);
  useEffect(() => { hashRef.current = undefined; }, [loaded?.base64]);
  useEffect(() => {
    if (!loaded?.base64) return;
    let alive = true;
    void sha256Hex(base64ToBytes(loaded.base64)).then((hash) => { if (alive) hashRef.current = hash; });
    return () => { alive = false; };
  }, [loaded?.base64]);

  const sheet = grids[Math.min(active, Math.max(0, grids.length - 1))];
  const pendingForActive = useMemo(
    () => [...edits.values()].filter((edit) => edit.sheet === sheet?.name),
    [edits, sheet?.name],
  );
  const dirtySheets = useMemo(() => new Set([...edits.values()].map((edit) => edit.sheet)), [edits]);

  /** 选区边界（A1 地址 → 列/行范围）。 */
  const bounds = useMemo(() => {
    if (!anchor) return null;
    const a = /^([A-Z]{1,3})(\d+)$/.exec(anchor);
    const b = /^([A-Z]{1,3})(\d+)$/.exec(focus ?? anchor);
    if (!a || !b) return null;
    const col1 = colIndex(a[1]);
    const row1 = Number(a[2]);
    const col2 = colIndex(b[1]);
    const row2 = Number(b[2]);
    return { c1: Math.min(col1, col2), c2: Math.max(col1, col2), r1: Math.min(row1, row2), r2: Math.max(row1, row2) };
  }, [anchor, focus]);
  const rangeLabel = !bounds
    ? ""
    : bounds.c1 === bounds.c2 && bounds.r1 === bounds.r2
      ? `${colLabel(bounds.c1)}${bounds.r1}`
      : `${colLabel(bounds.c1)}${bounds.r1}:${colLabel(bounds.c2)}${bounds.r2}`;
  const selection = useMemo(() => {
    if (!bounds || !sheet) return [];
    const cells: Array<{ ref: string; value: string }> = [];
    for (let row = bounds.r1; row <= bounds.r2 && cells.length < 200; row += 1) {
      for (let col = bounds.c1; col <= bounds.c2 && cells.length < 200; col += 1) {
        const ref = `${colLabel(col)}${row}`;
        cells.push({ ref, value: sheet.cells.get(ref)?.display ?? "" });
      }
    }
    return cells;
  }, [bounds, sheet]);
  const inRange = (ref: string): boolean => {
    if (!bounds) return false;
    const match = /^([A-Z]{1,3})(\d+)$/.exec(ref);
    if (!match) return false;
    const col = colIndex(match[1]);
    const row = Number(match[2]);
    return col >= bounds.c1 && col <= bounds.c2 && row >= bounds.r1 && row <= bounds.r2;
  };
  const askTarget = sheet && rangeLabel
    ? { path, sheet: sheet.name, range: rangeLabel, cells: selection, version, ...(hashRef.current ? { fileHash: hashRef.current } : {}) }
    : null;
  const submitAsk = (request: AskEditRequest) => {
    if (!onAskEdit || !askTarget) return;
    onAskEdit(path, formatAskEditSelection(askTarget, request.instruction), "edit");
    setAskOpen(false);
    setAnchor(null);
    setFocus(null);
  };

  const commit = (ref: string, raw: string) => {
    if (!sheet) return;
    setEditing(null);
    const value = parseCellInput(raw);
    const original = sheet.cells.get(ref)?.display ?? "";
    setEdits((current) => {
      const next = new Map(current);
      const key = `${sheet.name}!${ref}`;
      if (displayOf(value) === original) next.delete(key);
      else next.set(key, { sheet: sheet.name, ref, value });
      return next;
    });
  };

  const save = async () => {
    if (!sheet || !pendingForActive.length || saving) return;
    setSaving(true);
    try {
      await artifactEditCells({
        sessionId,
        path,
        sheet: sheet.name,
        edits: pendingForActive.map(({ ref, value }) => ({ ref, value })),
        ...(hashRef.current ? { expectedHash: hashRef.current } : {}),
      });
      setEdits((current) => {
        const next = new Map(current);
        for (const edit of pendingForActive) next.delete(`${edit.sheet}!${edit.ref}`);
        return next;
      });
      onToast("已保存到表格");
      onSaved();
    } catch (error) {
      const message = friendlyError(error);
      onToast(`保存失败：${message}`);
      // 文件已被外部修改：重新加载后再编辑，避免用过期草稿覆盖。
      if (message.includes("stale_file")) {
        setEdits(new Map());
        onSaved();
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  if (!loaded) return <div className="bench-skeleton"><span /><span /><span /></div>;
  if (loaded.error) return <div className="bench-empty"><div className="bench-empty__title">无法读取这个表格</div><div className="bench-empty__hint">{loaded.error}</div></div>;
  if (!sheet) return <div className="bench-empty"><div className="bench-empty__title">这个文件里没有可编辑的工作表</div></div>;

  const rows = Math.min(sheet.rowCount, MAX_ROWS);
  const cols = Math.min(sheet.colCount, MAX_COLS);
  const rowNumbers = Array.from({ length: rows }, (_, i) => i + 1);
  const colNumbers = Array.from({ length: cols }, (_, i) => i + 1);
  const truncated = sheet.rowCount > MAX_ROWS || sheet.colCount > MAX_COLS;

  return (
    <div className="sheet-editor">
      <div className="bench-editor__bar">
        <span className={"bench-editor__state" + (edits.size ? " bench-editor__state--dirty" : "")}>
          {edits.size ? `未保存 ${edits.size} 处` : "已保存"}
        </span>
        <span className="bench-editor__hint">点击单元格直接修改 · 公式单元格只读 · 保存前自动留存旧版本</span>
        <button type="button" className="bench-btn" onClick={onClose}>关闭</button>
        <button type="button" className="bench-btn bench-btn--primary" disabled={!pendingForActive.length || saving} onClick={() => void save()}>
          <Save size={14} /> {saving ? "保存中…" : "保存"}
        </button>
      </div>
      {grids.length > 1 && (
        <div className="bench-seg sheet-editor__tabs" role="tablist" aria-label="工作表">
          {grids.map((grid, index) => (
            <button
              key={grid.name}
              type="button"
              role="tab"
              aria-selected={index === active}
              className={"bench-seg__opt" + (index === active ? " bench-seg__opt--on" : "")}
              onClick={() => { setEditing(null); setActive(index); }}
            >
              {grid.name}{dirtySheets.has(grid.name) ? " *" : ""}
            </button>
          ))}
        </div>
      )}
      {/* 选区栏始终占位：第一次按下就插入会让表格下移，click 落到 tbody，首次单击进不了编辑。 */}
      <div className="sheet-editor__selection" role="status">
        {rangeLabel ? (
          <>
            <span>已选 {sheet.name}!{rangeLabel} · {selection.length} 格（拖动或 Shift+点击可扩选）</span>
            {onAskEdit && <button type="button" className="bench-btn bench-btn--primary" onClick={() => setAskOpen(true)}>让 AI 修改选区</button>}
            <button type="button" className="bench-btn bench-btn--ghost" onClick={() => { setAnchor(null); setFocus(null); setAskOpen(false); }}>清除选择</button>
          </>
        ) : (
          <span>点击单元格编辑；拖动或 Shift+点击可扩选</span>
        )}
      </div>
      {askOpen && askTarget && onAskEdit && (
        <AskEditBar target={askTarget} onSubmit={submitAsk} onCancel={() => setAskOpen(false)} />
      )}
      <div className="sheet-editor__scroll">
        <table className="sheet-editor__table">
          <thead>
            <tr>
              <th className="sheet-editor__corner" aria-hidden="true" />
              {colNumbers.map((col) => <th key={col}>{colLabel(col)}</th>)}
            </tr>
          </thead>
          <tbody>
            {rowNumbers.map((row) => (
              <tr key={row}>
                <th className="sheet-editor__rownum">{row}</th>
                {colNumbers.map((col) => {
                  const ref = `${colLabel(col)}${row}`;
                  const cell = sheet.cells.get(ref);
                  const pending = edits.get(`${sheet.name}!${ref}`);
                  const value = pending ? displayOf(pending.value) : cell?.display ?? "";
                  const formula = cell?.formula ?? false;
                  const key = `${sheet.name}!${ref}`;
                  if (editing === key) {
                    return (
                      <td key={col} className="sheet-editor__cell is-editing">
                        <input
                          className="sheet-editor__input"
                          autoFocus
                          defaultValue={value}
                          aria-label={`编辑 ${ref}`}
                          onBlur={(event) => commit(ref, event.currentTarget.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") { event.preventDefault(); commit(ref, event.currentTarget.value); }
                            if (event.key === "Escape") { event.preventDefault(); setEditing(null); }
                          }}
                        />
                      </td>
                    );
                  }
                  return (
                    <td
                      key={col}
                      className={"sheet-editor__cell" + (formula ? " is-formula" : "") + (pending ? " is-dirty" : "") + (inRange(ref) ? " is-selected" : "")}
                      title={formula ? "公式单元格只读" : undefined}
                      onMouseDown={(event) => {
                        if (event.button !== 0 || (event.target as HTMLElement).tagName === "INPUT") return;
                        dragged.current = false;
                        setAnchor(ref);
                        setFocus(ref);
                      }}
                      onMouseEnter={(event) => {
                        if (!anchor || event.buttons !== 1) return;
                        dragged.current = true;
                        setFocus(ref);
                      }}
                      onMouseUp={() => {
                        // 点击事件紧跟 mouseup；先让 click 读到拖动标记，再清掉。
                        if (dragged.current) window.setTimeout(() => { dragged.current = false; }, 0);
                      }}
                    >
                      <button
                        type="button"
                        className="sheet-editor__button"
                        disabled={formula}
                        onClick={(event) => {
                          if (event.shiftKey && anchor) { setFocus(ref); return; }
                          if (dragged.current) return;
                          setAnchor(ref);
                          setFocus(ref);
                          setEditing(key);
                        }}
                      >
                        {value || (formula ? "ƒ" : "")}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {truncated && <div className="bench-preview__note">大表只显示前 {MAX_ROWS} 行 / {MAX_COLS} 列</div>}
      </div>
    </div>
  );
}
