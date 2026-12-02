import { useEffect, useRef, useState } from "react";
import { ChevronDown, Check, Folder, FolderOpen } from "@/shared/icons/lucide";
import { open as openDialog } from "@openbuddy/client/ipc";
import type { WorkspaceInfo } from "@openbuddy/client/agent-client";
import { useSessionsStore } from "@/features/sessions/state/sessions-store";


export function WorkspacePicker({
  cwd,
  workspaces,
  onSelectWorkspace,
}: {
  /** Currently active cwd (highlighted in the list). */
  cwd?: string;
  workspaces: WorkspaceInfo[];
  onSelectWorkspace: (cwd: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const homeCwd = useSessionsStore((s) => s.homeCwd);
  // The built-in inbox reads as 默认空间 (as in the top bar); others show their last 2 path segments.
  const shortName = (p: string) => {
    if (homeCwd && p === homeCwd) return "默认空间";
    const parts = p.replace(/\\/g, "/").split("/").filter(Boolean);
    return parts.slice(-2).join("/") || p;
  };

  const triggerLabel = cwd ? shortName(cwd) : "选择工作空间";

  // 打开系统目录选择框,切换到任意文件夹(不限于历史工作空间)。
  const pickFolder = async () => {
    try {
      const selected = await openDialog({ directory: true, multiple: false });
      if (!selected || Array.isArray(selected)) return;
      onSelectWorkspace(selected);
      setOpen(false);
    } catch {
    }
  };

  return (
    <div className="workspace-picker" ref={ref}>
      <button
        className="workspace-picker__trigger"
        onClick={() => setOpen((o) => !o)}
        type="button"
      >
        <Folder size={14} strokeWidth={1.75} style={{ marginRight: 6 }} />
        <span className="workspace-picker__label">{triggerLabel}</span>
        <ChevronDown size={14} strokeWidth={1.75} className="workspace-picker__arrow" />
      </button>
      {open && (
        <ul className="workspace-picker__menu" role="listbox">
          <li>
            <button
              type="button"
              className="workspace-picker__item workspace-picker__item--browse"
              onClick={pickFolder}
            >
              <FolderOpen size={14} />
              <span className="workspace-picker__item-name">选择文件夹…</span>
            </button>
          </li>
          {workspaces.length === 0 && (
            <li className="workspace-picker__empty">暂无历史工作空间</li>
          )}
          {workspaces.map((w) => (
            <li key={w.cwd}>
              <button
                type="button"
                className={
                  "workspace-picker__item" +
                  (w.cwd === cwd ? " workspace-picker__item--active" : "")
                }
                onClick={() => {
                  onSelectWorkspace(w.cwd);
                  setOpen(false);
                }}
                role="option"
                aria-selected={w.cwd === cwd}
                title={w.cwd}
              >
                <span className="workspace-picker__item-name">{shortName(w.cwd)}</span>
                <span className="workspace-picker__item-meta">
                  {w.sessionCount} 个会话
                </span>
                {w.cwd === cwd && <Check size={14} className="workspace-picker__check" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
