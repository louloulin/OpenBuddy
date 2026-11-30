import { useTheme } from "@openbuddy/ui/ThemeProvider";
import type { SessionSummary } from "@openbuddy/protocol/dto";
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
      onOpen={onOpen}
      onNewTask={onNewTask}
      onClose={onClose}
    />
  );
}
