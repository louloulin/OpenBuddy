import { useCallback, useEffect, useRef, useState } from "react";
import { appConfirm } from "../../../shared/ui/AppDialog";
import { useSessionsStore } from "@/features/sessions/state/sessions-store";
import {
  agentRenameSession,
  agentDeleteSession,
  agentSetSessionPinned,
  agentSetSessionArchived,
} from "@openbuddy/client/agent-client";
import type { SessionSummary } from "@openbuddy/protocol/dto";

/**
 * 侧栏会话操作（从 Sidebar.tsx 拆出，B0-5 文件上限）：任务筛选下拉、右键菜单、
 * 批量选择以及重命名 / 删除 / 置顶 / 归档的乐观更新。行为与拆分前一致。
 */
export function useSidebarActions({ allSessions, onToast }: {
  allSessions: SessionSummary[];
  onToast?: (message: string) => void;
}) {
  const upsertSession = useSessionsStore((s) => s.upsert);
  const removeSession = useSessionsStore((s) => s.remove);

  const [filterOpen, setFilterOpen] = useState(false);
  const filterRef = useRef<HTMLDivElement>(null);

  // Close filter dropdown on outside click / Escape
  useEffect(() => {
    if (!filterOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (filterRef.current && !filterRef.current.contains(e.target as Node)) setFilterOpen(false);
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFilterOpen(false);
    };
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [filterOpen]);

  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    sessionId: string;
    sessionTitle: string;
    isPinned: boolean;
  } | null>(null);

  // G1-30 批量选择：归档/删除多个任务；删除需要一次确认。
  const [selectionMode, setSelectionMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const exitSelection = useCallback(() => { setSelectionMode(false); setSelected(new Set()); }, []);
  const toggleSelected = useCallback((sessionId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(sessionId)) next.delete(sessionId); else next.add(sessionId);
      return next;
    });
  }, []);

  const handleContextMenu = useCallback((e: React.MouseEvent, sessionId: string, sessionTitle: string, isPinned: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, sessionId, sessionTitle, isPinned });
  }, []);

  // SessionSummaryGenerated on success (agent://summary → store upsert); we also
  // update optimistically to avoid flicker.
  const handleRename = useCallback(async (sessionId: string, newTitle: string) => {
    const session = allSessions.find(s => s.sessionId === sessionId);
    if (!session) return;
    try {
      await agentRenameSession(sessionId, newTitle, session.cwd);
      upsertSession({ ...session, title: newTitle });
    } catch (e) {
      onToast?.(`重命名失败：${String(e).replace(/^Error:\s*/, "")}`);
    }
  }, [allSessions, upsertSession, onToast]);

  // directory. Only drop the sidebar entry once the backend confirms.
  const handleDelete = useCallback(async (sessionId: string) => {
    const session = allSessions.find(s => s.sessionId === sessionId);
    const cwd = session?.cwd;
    const name = session?.title?.trim() || "未命名任务";
    const ok = await appConfirm({
      title: `删除任务「${name.length > 24 ? name.slice(0, 24) + "…" : name}」？`,
      message: "对话记录会从本机删除且无法恢复。如只是不想在列表中看到，可以选择归档。",
      confirmLabel: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await agentDeleteSession(sessionId, cwd);
      removeSession(sessionId);
    } catch (e) {
      onToast?.(`删除失败：${String(e).replace(/^Error:\s*/, "")}`);
    }
  }, [allSessions, removeSession, onToast]);

  const handlePin = useCallback(async (sessionId: string, pinned: boolean) => {
    const session = allSessions.find(s => s.sessionId === sessionId);
    if (!session) return;
    try {
      await agentSetSessionPinned(sessionId, pinned);
      upsertSession({ ...session, pinned });
    } catch (e) {
      onToast?.(`置顶失败：${String(e).replace(/^Error:\s*/, "")}`);
    }
  }, [allSessions, upsertSession, onToast]);

  // Archive — OpenBuddy-only state; archived sessions are filtered out of
  // list_sessions, so drop the sidebar entry immediately on success.
  const handleArchive = useCallback(async (sessionId: string) => {
    try {
      await agentSetSessionArchived(sessionId, true);
      removeSession(sessionId);
    } catch (e) {
      onToast?.(`归档失败：${String(e).replace(/^Error:\s*/, "")}`);
    }
  }, [removeSession, onToast]);

  /** G1-30: archive every selected task; one toast summarises partial failures. */
  const handleBulkArchive = useCallback(async () => {
    if (!selected.size || bulkBusy) return;
    setBulkBusy(true);
    const ids = [...selected];
    let failed = 0;
    for (const id of ids) {
      try {
        await agentSetSessionArchived(id, true);
        removeSession(id);
      } catch { failed++; }
    }
    setBulkBusy(false);
    exitSelection();
    onToast?.(failed ? `已归档 ${ids.length - failed} 个任务，${failed} 个失败` : `已归档 ${ids.length} 个任务`);
  }, [selected, bulkBusy, removeSession, exitSelection, onToast]);

  /** G1-30: delete every selected task after a single confirmation. */
  const handleBulkDelete = useCallback(async () => {
    if (!selected.size || bulkBusy) return;
    const ids = [...selected];
    const ok = await appConfirm({
      title: `删除选中的 ${ids.length} 个任务？`,
      message: "对话记录会从本机删除且无法恢复。如只是不想在列表中看到，可以选择归档。",
      confirmLabel: "删除",
      danger: true,
    });
    if (!ok) return;
    setBulkBusy(true);
    let failed = 0;
    for (const id of ids) {
      try {
        await agentDeleteSession(id, allSessions.find((s) => s.sessionId === id)?.cwd);
        removeSession(id);
      } catch { failed++; }
    }
    setBulkBusy(false);
    exitSelection();
    onToast?.(failed ? `已删除 ${ids.length - failed} 个任务，${failed} 个失败` : `已删除 ${ids.length} 个任务`);
  }, [selected, bulkBusy, allSessions, removeSession, exitSelection, onToast]);

  // Open the row's context menu anchored to its 更多 hover button.
  const openMenuFromButton = useCallback((e: React.MouseEvent, sessionId: string, sessionTitle: string, isPinned: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setContextMenu({ x: rect.left, y: rect.bottom + 4, sessionId, sessionTitle, isPinned });
  }, []);

  return {
    filterOpen, setFilterOpen, filterRef,
    contextMenu, setContextMenu,
    selectionMode, setSelectionMode, selected, setSelected, bulkBusy,
    exitSelection, toggleSelected,
    handleContextMenu, openMenuFromButton,
    handleRename, handleDelete, handlePin, handleArchive, handleBulkArchive, handleBulkDelete,
  };
}
