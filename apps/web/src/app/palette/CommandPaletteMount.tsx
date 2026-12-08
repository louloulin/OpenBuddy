import { useEffect, useState } from "react";
import { useTheme } from "@openbuddy/ui/ThemeProvider";
import type { SessionSummary } from "@openbuddy/protocol/dto";
import { artifactsWorkspaceList, type WorkspaceArtifact } from "@openbuddy/client/api/artifacts";
import { openPath } from "@openbuddy/client/api/files";
import { buildCommands } from "../../features/commands/commands";
import { scrollChatToTop } from "../../features/commands/chat-navigation";
import { SearchPalette } from "./ShortcutsPanel";

/**
 * §11 命令面板挂载点：把「命令表构造 + 主题切换 + 回到顶部」收在这里，
 * 让 App.tsx 只保留挂载与回调（控制 App 体积，避免超出边界 size 预算）。
 */
export function CommandPaletteMount({
  sessions,
  onOpen,
  onNewTask,
  onClose,
  onOpenSettings,
  onShowShortcuts,
  onToggleSidebar,
  onGoHome,
  onToast,
}: {
  sessions: SessionSummary[];
  onOpen: (s: Pick<SessionSummary, "sessionId" | "cwd">) => void;
  onNewTask: () => void;
  onClose: () => void;
  onOpenSettings: () => void;
  onShowShortcuts: () => void;
  onToggleSidebar: () => void;
  onGoHome: () => void;
  onToast?: (msg: string) => void;
}) {
  const { toggle: toggleTheme } = useTheme();
  // 全局产物检索 (Cmd+K)：host 端跨任务汇总磁盘 checkpoint，不依赖当前空间；
  // 面板打开时取一次，后续在本地按关键词过滤，避免每次按键都打 IPC。
  const [artifacts, setArtifacts] = useState<WorkspaceArtifact[]>([]);
  useEffect(() => {
    let alive = true;
    artifactsWorkspaceList().then(
      (list) => { if (alive) setArtifacts(Array.isArray(list) ? list : []); },
      () => { if (alive) setArtifacts([]); },
    );
    return () => { alive = false; };
  }, []);
  const openArtifact = (a: WorkspaceArtifact) => {
    void openPath(a.path).catch(() => onToast?.("无法打开这个产物（可能已被移动或删除）"));
  };
  const commands = buildCommands({
    newTask: onNewTask,
    openSettings: onOpenSettings,
    showShortcuts: onShowShortcuts,
    toggleSidebar: onToggleSidebar,
    toggleTheme,
    goHome: onGoHome,
    scrollToTop: () => { if (!scrollChatToTop()) onToast?.("当前没有可滚动的对话"); },
  });
  return (
    <SearchPalette
      sessions={sessions}
      commands={commands}
      artifacts={artifacts}
      onOpenArtifact={openArtifact}
      onOpen={onOpen}
      onNewTask={onNewTask}
      onClose={onClose}
    />
  );
}
