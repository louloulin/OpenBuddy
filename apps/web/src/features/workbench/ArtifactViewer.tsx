import { useCallback, useEffect, useRef, useState } from "react";
import { MoreHorizontal, ExternalLink, Pencil, Save } from "@/shared/icons/lucide";
import { invoke, save as saveDialog } from "@openbuddy/client/ipc";
import { artifactSave, checkpointList, checkpointRead, checkpointRestore, exportTextFile, type ArtifactInfo, type CheckpointRecord } from "@openbuddy/client/agent-client";
import { copyText } from "@openbuddy/platform/clipboard";
import { renamePath } from "@openbuddy/client/api/files";
import { friendlyError } from "@openbuddy/chat-core/error-format";
import { appConfirm } from "../../shared/ui/AppDialog";
import { ArtifactPreview, useFileContent, type PreviewMode } from "./ArtifactPreview";
import { ArtifactFallbackBody, useArtifactFallback } from "./ArtifactFallback";
import { ArtifactReader } from "./ArtifactReader";
import { ArtifactShare } from "./ArtifactShare";
import { DiffBlock } from "./DiffBlock";
import { SheetDiff } from "./SheetDiff";
import { SheetEditor } from "./SheetEditor";
import { diffWorkbookBase64, type SheetDiffResult } from "./sheet-diff";
import { AskEditBar } from "./AskEditBar";
import { formatAskEditSelection, type AskEditRequest, type AskEditTarget } from "./ask-edit";
import { benchKind, formatSize, isSheetEditable, isTextKind, KIND_LABEL } from "./bench-kind";

function clock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
const SOURCE_LABEL: Record<CheckpointRecord["source"], string> = { tool: "Buddy 修改", user: "你的编辑", restore: "还原前", apply: "从回答应用" };

/** One artifact tab: title bar with actions, then preview / editor / versions. */
export function ArtifactViewer({ path, sessionId, info, version, cwd, onChanged, onRenamed, onAddToChat, onAskEdit, onShowChanges, onToast }: {
  path: string;
  sessionId: string;
  info?: ArtifactInfo;
  /** Task workspace root: rename is scoped to it (G3-7). */
  cwd?: string;
  /** The file was renamed: the workbench moves the tab to the new path. */
  onRenamed?: (nextPath: string) => void;
  /** Bumped when the file changes (agent writes, restores). */
  version: number;
  onChanged: () => void;
  onAddToChat: (path: string) => void;
  onAskEdit: (path: string, selected: string, mode: "edit" | "comment") => void;
  onShowChanges: (path: string) => void;
  onToast: (msg: string) => void;
}) {
  const kind = benchKind(path);
  const name = path.split(/[\\/]/).pop() ?? path;
  const [mode, setMode] = useState<PreviewMode>("rendered");
  const [view, setView] = useState<"preview" | "edit" | "versions">("preview");
  const [readerOpen, setReaderOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  /** G3-7: inline rename (name only, same folder) with a conflict message. */
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [selected, setSelected] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);
  // 外部修改检测 (U1.9): compare size + mtime from path_stat against the last loaded version.
  const [external, setExternal] = useState(false);
  /** The file was removed outside the app (B3d): still readable from checkpoints. */
  const [vanished, setVanished] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const baseline = useRef<{ size: number; mtimeMs: number } | null>(null);
  /** 版本条 (§10.5): chronological snapshots of this file, shown in the title bar. */
  const [snapshots, setSnapshots] = useState<CheckpointRecord[] | null>(null);
  /** §10.4 局部修改：html 元素选择模式与当前选中的元素。 */
  const [pickMode, setPickMode] = useState(false);
  const [elementTarget, setElementTarget] = useState<AskEditTarget | null>(null);
  /** 「与上一版对比」：最近两个快照的 diff（表格为单元格级）。 */
  const [compare, setCompare] = useState<{ before: string; after: string; sheet?: SheetDiffResult } | null>(null);
  const [compareBusy, setCompareBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    checkpointList(sessionId, path).then(
      (list) => { if (alive) setSnapshots([...list].filter((record) => !record.skipped).sort((a, b) => a.at - b.at)); },
      () => { if (alive) setSnapshots([]); },
    );
    return () => { alive = false; };
  }, [sessionId, path, version]);

  const statNow = async () => {
    const stat = await invoke<{ exists?: boolean; size?: number; mtimeMs?: number }>("path_stat", { path });
    return stat?.exists && typeof stat.mtimeMs === "number" ? { size: stat.size ?? 0, mtimeMs: stat.mtimeMs } : null;
  };

  useEffect(() => {
    let alive = true;
    baseline.current = null;
    setExternal(false);
    setVanished(false);
    statNow().then((value) => { if (alive) baseline.current = value; }, () => { /* binary / vanished: no banner */ });
    return () => { alive = false; };
  }, [path, version]); // 依赖有意只列触发条件

  useEffect(() => {
    if (view === "edit") return;
    const check = async () => {
      if (!baseline.current) return;
      try {
        const current = await statNow();
        if (current && (current.size !== baseline.current.size || current.mtimeMs !== baseline.current.mtimeMs)) setExternal(true);
        if (!current) setVanished(true);
        else setVanished(false);
      } catch { /* stat failed: keep the preview as-is */ }
    };
    const onFocus = () => { void check(); };
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => { void check(); }, 4000);
    return () => { window.removeEventListener("focus", onFocus); window.clearInterval(timer); };
  }, [path, version, view]); // 依赖有意只列触发条件

  const reloadExternal = async () => {
    setReloadKey((key) => key + 1);
    setExternal(false);
    baseline.current = await statNow().catch(() => null);
    setVanished(baseline.current === null);
  };
  const dismissExternal = async () => {
    setExternal(false);
    baseline.current = await statNow().catch(() => null);
  };

  useEffect(() => { setView("preview"); setSelected(""); setPickMode(false); setElementTarget(null); setCompare(null); }, [path]);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);

  const openDefault = () => invoke("open_path", { path }).catch((e) => onToast(`无法打开：${friendlyError(e)}`));
  const reveal = () => invoke("reveal_in_folder", { path }).catch(() => onToast("无法打开文件夹"));
  const copyContent = async () => {
    try {
      const text = await invoke<string>("read_text_file", { path, maxBytes: 8 * 1024 * 1024 });
      await copyText(text);
      onToast(kind === "markdown" ? "已复制 Markdown" : "已复制内容");
    } catch (e) { onToast(`复制失败：${friendlyError(e)}`); }
  };
  const saveAs = async () => {
    try {
      const target = await saveDialog({ title: "另存为", defaultPath: name });
      if (!target) return;
      const text = await invoke<string>("read_text_file", { path, maxBytes: 16 * 1024 * 1024 });
      await exportTextFile(target, text);
      onToast("已另存");
    } catch (e) { onToast(`另存失败：${friendlyError(e)}`); }
  };
  const commitRename = async () => {
    if (!cwd || !renaming) return;
    const next = renaming.trim();
    if (!next || next === name) { setRenaming(null); setRenameError(null); return; }
    const dir = path.slice(0, Math.max(0, path.length - name.length));
    const target = `${dir}${next}`;
    try {
      await renamePath(cwd, path, target);
      setRenaming(null);
      setRenameError(null);
      onToast("已重命名；版本历史仍按原路径记录");
      onRenamed?.(target);
    } catch (error) {
      setRenameError(friendlyError(error));
    }
  };
  const status = info ? (info.exists ? (info.status === "created" ? "新建" : "修改") : "已删除") : "";
  /** Known to be gone (reverted / deleted / removed outside): don't try to read it. */
  const gone = info?.exists === false || vanished;
  const fallback = useArtifactFallback(sessionId, path, gone, version);
  const stats = info && (info.added || info.removed) ? `+${info.added} −${info.removed}` : "";

  /** §10.4：把「选区/选择器 + 修改要求」交给既有 onAskEdit 通道（发送逻辑在聊天侧）。 */
  const submitAskEdit = (request: AskEditRequest) => {
    onAskEdit(path, formatAskEditSelection(request, request.instruction), "edit");
    setSelected("");
    setElementTarget(null);
    setPickMode(false);
  };
  const commentSelection = () => {
    if (!selected) return;
    onAskEdit(path, selected, "comment");
    setSelected("");
  };
  const compareLatest = async () => {
    const list = snapshots ?? [];
    if (list.length < 2) { onToast("还没有两个版本可以对比"); return; }
    setCompareBusy(true);
    try {
      const [previous, latest] = list.slice(-2);
      if (benchKind(path) === "sheet") {
        const readBytes = async (hash: string | null) => (hash ? (await checkpointRead(sessionId, hash)).base64 ?? null : null);
        const [before, after] = await Promise.all([readBytes(previous.after), readBytes(latest.after)]);
        setCompare({ before: "", after: "", sheet: diffWorkbookBase64(before, after) });
      } else {
        const read = async (hash: string | null) => (hash ? (await checkpointRead(sessionId, hash)).text ?? "（二进制内容）" : "（该版本之后文件不存在）");
        const before = await read(previous.after);
        const after = await read(latest.after);
        setCompare({ before, after });
      }
    } catch (error) {
      onToast(`对比失败：${friendlyError(error)}`);
    } finally {
      setCompareBusy(false);
    }
  };

  const menu: Array<{ label: string; run: () => void; hidden?: boolean }> = [
    { label: "用默认应用打开", run: () => void openDefault() },
    { label: "在文件夹中显示", run: () => void reveal() },
    { label: "复制路径", run: () => void copyText(path).then(() => onToast("已复制路径")) },
    { label: "加入对话", run: () => onAddToChat(path) },
    { label: kind === "markdown" ? "复制 Markdown" : "复制内容", run: () => void copyContent(), hidden: !isTextKind(kind) },
    { label: "另存为…", run: () => void saveAs(), hidden: !isTextKind(kind) },
    { label: "重命名…", run: () => { setRenameError(null); setRenaming(name); }, hidden: !cwd },
    { label: "独立阅读", run: () => setReaderOpen(true) },
    { label: "分享…", run: () => setShareOpen(true) },
    { label: "版本历史", run: () => setView("versions") },
    { label: "查看变更", run: () => onShowChanges(path), hidden: !info },
  ];

  return (
    <div className="bench-viewer">
      <div className="bench-viewer__bar">
        {renaming !== null ? (
          <form
            className="bench-rename"
            onSubmit={(event) => { event.preventDefault(); void commitRename(); }}
          >
            <input
              className="bench-rename__input"
              aria-label="新文件名"
              value={renaming}
              autoFocus
              onChange={(event) => setRenaming(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Escape") { setRenaming(null); setRenameError(null); } }}
            />
            <button type="submit" className="bench-btn">确定</button>
            <button type="button" className="bench-btn" onClick={() => { setRenaming(null); setRenameError(null); }}>取消</button>
            {renameError && <span className="bench-rename__error" role="alert">{renameError}</span>}
          </form>
        ) : (
          <div className="bench-viewer__title" title={path}>
            <span className="bench-viewer__name">{name}</span>
            <span className="bench-viewer__meta">
              {[status, stats, KIND_LABEL[kind], formatSize(info?.size)].filter(Boolean).join(" · ")}
            </span>
          </div>
        )}
        {view !== "edit" && snapshots && snapshots.length > 0 && (
          <div className="bench-version-bar" role="group" aria-label={`版本 ${snapshots.length} 个`}>
            {snapshots.slice(-6).map((record, index, shown) => {
              const versionNumber = snapshots.length - shown.length + index + 1;
              const latest = index === shown.length - 1;
              return (
                <button
                  key={record.id}
                  type="button"
                  className={"bench-version-bar__chip" + (latest ? " is-latest" : "")}
                  aria-current={latest ? "true" : undefined}
                  title={`${clock(record.at)} · ${SOURCE_LABEL[record.source]}`}
                  onClick={() => setView("versions")}
                >v{versionNumber}</button>
              );
            })}
            {snapshots.length > 6 && <span className="bench-version-bar__more">共 {snapshots.length} 个</span>}
          </div>
        )}
        {view === "edit" ? null : (
          <>
            {(isTextKind(kind) || (kind === "sheet" && isSheetEditable(path))) && !gone && (
              <button type="button" className="bench-btn" onClick={() => setView("edit")} aria-label="编辑"><Pencil size={14} /> 编辑</button>
            )}
            {!gone && <button type="button" className="bench-icon" onClick={() => void openDefault()} aria-label="用默认应用打开" data-tip="用默认应用打开"><ExternalLink size={15} /></button>}
            {kind === "html" && view === "preview" && (
              <button
                type="button"
                className={"bench-btn" + (pickMode ? " bench-btn--primary" : "")}
                aria-pressed={pickMode}
                onClick={() => { setPickMode((value) => !value); setElementTarget(null); }}
              >{pickMode ? "退出选中修改" : "选中修改"}</button>
            )}
            {snapshots && snapshots.length >= 2 && (
              <button type="button" className="bench-btn" disabled={compareBusy} onClick={() => void compareLatest()}>
                {compareBusy ? "对比中…" : "与上一版对比"}
              </button>
            )}
            <div className="bench-menu" ref={menuRef}>
              <button type="button" className="bench-icon" onClick={() => setMenuOpen((v) => !v)} aria-label="更多操作" aria-expanded={menuOpen} data-tip="更多"><MoreHorizontal size={16} /></button>
              {menuOpen && (
                <div className="bench-menu__pop ob-pop" role="menu">
                  {menu.filter((m) => !m.hidden).map((m) => (
                    <button key={m.label} type="button" role="menuitem" onClick={() => { setMenuOpen(false); m.run(); }}>{m.label}</button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>
      {external && view !== "edit" && (
        <div className="bench-external" role="status">
          <span className="bench-external__text">文件已在外部被修改，预览可能不是最新的。</span>
          <button type="button" className="bench-btn" onClick={() => void reloadExternal()}>重新加载</button>
          <button type="button" className="bench-btn bench-btn--ghost" onClick={() => void dismissExternal()}>忽略</button>
        </div>
      )}
      {selected && view === "preview" && (
        <AskEditBar
          target={{ path, selected }}
          onCancel={() => setSelected("")}
          onComment={commentSelection}
          onSubmit={submitAskEdit}
        />
      )}
      {elementTarget && view === "preview" && (
        <AskEditBar target={elementTarget} onCancel={() => setElementTarget(null)} onSubmit={submitAskEdit} />
      )}
      {compare && view === "preview" && (
        <div className="bench-compare-panel" role="region" aria-label="与上一版对比">
          <div className="bench-compare-panel__head">
            <span>与上一版对比</span>
            <button type="button" className="bench-icon" aria-label="关闭对比" onClick={() => setCompare(null)}>×</button>
          </div>
          {compare.sheet ? <SheetDiff result={compare.sheet} /> : <DiffBlock before={compare.before} after={compare.after} />}
        </div>
      )}
      <div className="bench-viewer__body">
        {view === "edit" ? (
          kind === "sheet" && isSheetEditable(path)
            ? <SheetEditor path={path} sessionId={sessionId} version={version} onClose={() => setView("preview")} onSaved={onChanged} onToast={onToast} onAskEdit={onAskEdit} />
            : <ArtifactEditor path={path} sessionId={sessionId} onClose={() => setView("preview")} onSaved={onChanged} onToast={onToast} />
        ) : view === "versions" ? (
          <VersionList path={path} sessionId={sessionId} onBack={() => setView("preview")} onRestored={onChanged} onToast={onToast} />
        ) : gone ? (
          <div className="bench-gone">
            <div className="bench-reader__banner" role="status">
              文件已不在磁盘上。下面是最后保存的版本，仍可复制、另存或独立阅读。
            </div>
            <ArtifactFallbackBody path={path} state={fallback} />
            <div className="bench-gone__actions">
              <button type="button" className="bench-btn" onClick={() => setView("versions")}>打开版本历史</button>
              <button type="button" className="bench-btn" onClick={() => setReaderOpen(true)}>独立阅读</button>
            </div>
          </div>
        ) : (
          <ArtifactPreview
            path={path}
            version={version + reloadKey}
            mode={mode}
            onModeChange={setMode}
            onSelectText={isTextKind(kind) ? setSelected : undefined}
            picker={kind === "html" && pickMode}
            onSelectElement={kind === "html" ? (info) => setElementTarget({ path, selector: info.selector, label: info.label, text: info.text }) : undefined}
            sessionId={sessionId}
            onSaved={onChanged}
            onToast={onToast}
          />
        )}
      </div>
      {readerOpen && (
        <ArtifactReader path={path} sessionId={sessionId} info={info} version={version + reloadKey}
          onClose={() => setReaderOpen(false)} onToast={onToast} />
      )}
      {shareOpen && <ArtifactShare path={path} available={!gone} onClose={() => setShareOpen(false)} onToast={onToast} />}
    </div>
  );
}

/** Plain-text editor with save state; saving goes through the checkpointed artifact_save. */
function ArtifactEditor({ path, sessionId, onClose, onSaved, onToast }: { path: string; sessionId: string; onClose: () => void; onSaved: () => void; onToast: (msg: string) => void }) {
  const loaded = useFileContent(path, "text", 0);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** Content as last saved from here (the file on disk). */
  const [base, setBase] = useState<string | null>(null);
  const original = base ?? loaded?.text ?? "";
  const value = draft ?? original;
  const dirty = draft !== null && draft !== original;

  const save = useCallback(async () => {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      await artifactSave(sessionId, path, value);
      // Stay in the editor (Ctrl/Cmd+S is pressed mid-edit); the state shows 已保存.
      setBase(value);
      setDraft(null);
      onSaved();
    } catch (e) {
      onToast(`保存失败：${friendlyError(e)}`);
    } finally {
      setSaving(false);
    }
  }, [dirty, saving, sessionId, path, value, onToast, onSaved]);

  const leave = async () => {
    if (dirty && !(await appConfirm({ title: "放弃未保存的修改？", confirmLabel: "放弃", danger: true }))) return;
    onClose();
  };

  if (!loaded) return <div className="bench-skeleton"><span /><span /><span /></div>;
  if (loaded.error) return <div className="bench-empty"><div className="bench-empty__title">无法读取这个文件</div><div className="bench-empty__hint">{loaded.error}</div></div>;
  return (
    <div className="bench-editor">
      <div className="bench-editor__bar">
        <span className={"bench-editor__state" + (dirty ? " bench-editor__state--dirty" : "")}>{dirty ? "未保存" : "已保存"}</span>
        <span className="bench-editor__hint">Ctrl/Cmd+S 保存 · 保存前会自动留存旧版本</span>
        <button type="button" className="bench-btn" onClick={() => void leave()}>{dirty ? "取消" : "完成"}</button>
        <button type="button" className="bench-btn bench-btn--primary" disabled={!dirty || saving} onClick={() => void save()}><Save size={14} /> 保存</button>
      </div>
      <textarea
        className="bench-editor__input"
        value={value}
        spellCheck={false}
        aria-label={`编辑 ${path.split(/[\\/]/).pop()}`}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void save(); }
          if (e.key === "Tab") {
            e.preventDefault();
            const el = e.currentTarget;
            const { selectionStart: a, selectionEnd: b } = el;
            const next = value.slice(0, a) + "  " + value.slice(b);
            setDraft(next);
            requestAnimationFrame(() => el.setSelectionRange(a + 2, a + 2));
          }
        }}
      />
    </div>
  );
}

/** Snapshots of one file: what each change did, and restore to before it. */
function VersionList({ path, sessionId, onBack, onRestored, onToast }: { path: string; sessionId: string; onBack: () => void; onRestored: () => void; onToast: (msg: string) => void }) {
  const [records, setRecords] = useState<CheckpointRecord[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [diff, setDiff] = useState<{ before: string; after: string } | null>(null);
  // 任意两版对比 (U2.2): pick two records, diff their "after" content.
  const [compare, setCompare] = useState<string[]>([]);
  const [compareDiff, setCompareDiff] = useState<{ before: string; after: string } | null>(null);
  // 表格版本用单元格级差异（OF-5）。
  const [sheetDiff, setSheetDiff] = useState<SheetDiffResult | null>(null);
  const [sheetCompare, setSheetCompare] = useState<SheetDiffResult | null>(null);
  const isSheet = benchKind(path) === "sheet";
  const load = useCallback(() => {
    checkpointList(sessionId, path).then((list) => setRecords([...list].sort((a, b) => b.at - a.at)), () => setRecords([]));
  }, [sessionId, path]);
  useEffect(load, [load]);

  useEffect(() => {
    if (compare.length !== 2 || !records) { setCompareDiff(null); setSheetCompare(null); return; }
    let alive = true;
    const picked = records.filter((record) => compare.includes(record.id)).sort((a, b) => a.at - b.at);
    if (picked.length !== 2) return;
    if (isSheet) {
      const readBytes = async (hash: string | null) => (hash ? (await checkpointRead(sessionId, hash)).base64 ?? null : null);
      Promise.all([readBytes(picked[0].after), readBytes(picked[1].after)]).then(
        ([before, after]) => { if (alive) { setSheetCompare(diffWorkbookBase64(before, after)); setCompareDiff(null); } },
        (e) => { if (alive) { setSheetCompare(null); onToast(`对比失败：${friendlyError(e)}`); } },
      );
      return () => { alive = false; };
    }
    const read = async (hash: string | null) => (hash ? (await checkpointRead(sessionId, hash)).text ?? "（二进制内容）" : "（该版本之后文件不存在）");
    Promise.all([read(picked[0].after), read(picked[1].after)]).then(
      ([before, after]) => { if (alive) { setCompareDiff({ before, after }); setSheetCompare(null); } },
      (e) => { if (alive) { setCompareDiff(null); onToast(`对比失败：${friendlyError(e)}`); } },
    );
    return () => { alive = false; };
  }, [compare, records, sessionId, onToast, isSheet]);

  const toggleCompare = (record: CheckpointRecord) => {
    setCompare((current) => current.includes(record.id)
      ? current.filter((id) => id !== record.id)
      : current.length >= 2 ? [current[1], record.id] : [...current, record.id]);
  };

  const show = async (record: CheckpointRecord) => {
    if (open === record.id) { setOpen(null); return; }
    setOpen(record.id);
    setDiff(null);
    setSheetDiff(null);
    const read = async (hash: string | null) => (hash ? (await checkpointRead(sessionId, hash)).text ?? "（二进制内容）" : "");
    const readBytes = async (hash: string | null) => (hash ? (await checkpointRead(sessionId, hash)).base64 ?? null : null);
    try {
      if (isSheet) setSheetDiff(diffWorkbookBase64(await readBytes(record.before), await readBytes(record.after)));
      else setDiff({ before: await read(record.before), after: await read(record.after) });
    } catch (e) { onToast(`读取版本失败：${friendlyError(e)}`); }
  };
  const restore = async (record: CheckpointRecord) => {
    const undo = record.source === "restore";
    const ok = await appConfirm({
      title: undo ? "撤销这次还原，回到还原前的内容？" : record.before ? "还原到这次修改之前？" : "这次修改新建了该文件，还原会把它移到废纸篓",
      message: "当前内容会先留存为一个版本，可以再还原回来。",
      confirmLabel: undo ? "撤销还原" : "还原",
    });
    if (!ok) return;
    try { await checkpointRestore(sessionId, path, record.before); onToast("已还原"); onRestored(); load(); } catch (e) { onToast(`还原失败：${friendlyError(e)}`); }
  };

  return (
    <div className="bench-versions">
      <div className="bench-versions__head">
        <button type="button" className="bench-btn" onClick={onBack}>← 返回预览</button>
        <span className="bench-versions__title">版本历史</span>
      </div>
      {compare.length > 0 && (
        <div className="bench-compare" role="status">
          <span>已选 {compare.length}/2 个版本{compare.length === 2 ? "，对比它们的修改后内容" : "，再选一个开始对比"}</span>
          <button type="button" className="bench-btn bench-btn--ghost" onClick={() => setCompare([])}>清除</button>
        </div>
      )}
      {sheetCompare ? <SheetDiff result={sheetCompare} /> : compareDiff && <DiffBlock before={compareDiff.before} after={compareDiff.after} />}
      {!records ? <div className="bench-skeleton"><span /><span /></div> : records.length === 0 ? (
        <div className="bench-empty"><div className="bench-empty__title">还没有版本记录</div><div className="bench-empty__hint">Buddy 修改文件或你在这里保存时，会自动留存修改前的内容。</div></div>
      ) : (
        <ol className="bench-versions__list">
          {records.map((r) => (
            <li key={r.id} className="bench-version">
              <div className="bench-version__row">
                <button type="button" className="bench-version__main" onClick={() => void show(r)} aria-expanded={open === r.id}>
                  <span className="bench-version__time">{clock(r.at)}</span>
                  <span className="bench-version__source">{SOURCE_LABEL[r.source]}{r.before === null ? " · 新建" : ""}</span>
                  {r.skipped && <span className="bench-version__skip">文件过大，未留存</span>}
                </button>
                <button
                  type="button"
                  className={"bench-btn" + (compare.includes(r.id) ? " bench-btn--primary" : "")}
                  onClick={() => toggleCompare(r)}
                  aria-pressed={compare.includes(r.id)}
                  disabled={!compare.includes(r.id) && compare.length >= 2}
                >{compare.includes(r.id) ? "已选" : "对比"}</button>
                {!r.skipped && (r.source !== "restore" || r.before !== null) && (
                  <button type="button" className="bench-btn" onClick={() => void restore(r)}>{r.source === "restore" ? "撤销这次还原" : "还原到此前"}</button>
                )}
              </div>
              {open === r.id && (isSheet
                ? sheetDiff ? <SheetDiff result={sheetDiff} /> : <div className="bench-skeleton"><span /></div>
                : diff ? <DiffBlock before={diff.before} after={diff.after} /> : <div className="bench-skeleton"><span /></div>)}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
