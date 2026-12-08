import { createPortal } from "react-dom";
import type { ChatMessage } from "@/features/chat/state/session-store";
import { ChatToolbar } from "./ChatToolbar";
import { FindBar } from "../FindBar";

export interface ChatChromeProps {
  toolbarSlot: HTMLElement | null;
  cwd?: string;
  homeCwd?: string;
  findOpen: boolean;
  onToggleFind: () => void;
  messages: ChatMessage[];
  title?: string;
  sessionId: string | null;
  onToast?: (msg: string) => void;
  panelOpen: boolean;
  onTogglePanel: () => void;
  onOpenBrowser: () => void;
  artifactCount: number;
  onJumpToMessage: (id: string) => void;
  onCloseFind: () => void;
  onHitsChange: (ids: string[]) => void;
  onActiveChange: (id: string | null) => void;
}

/** Topbar portal (toolbar + find toggle) and the in-chat find bar. */
export function ChatChrome({
  toolbarSlot, cwd, homeCwd, findOpen, onToggleFind, messages, title, sessionId, onToast, panelOpen, onTogglePanel,
  onOpenBrowser, artifactCount, onJumpToMessage, onCloseFind, onHitsChange, onActiveChange,
}: ChatChromeProps) {
  return (
    <>
      {toolbarSlot && createPortal(
        <ChatToolbar
          workspaceLabel={!cwd ? "" : cwd === homeCwd ? "默认空间" : cwd.split(/[\\/]/).pop() || cwd}
          cwd={cwd}
          findOpen={findOpen}
          onToggleFind={onToggleFind}
          messages={messages}
          title={title}
          sessionId={sessionId ?? undefined}
          onToast={onToast}
          panelActive={panelOpen}
          onTogglePanel={onTogglePanel}
          onOpenBrowser={onOpenBrowser}
          artifactCount={artifactCount}
          onJumpToMessage={onJumpToMessage}
        />,
        toolbarSlot,
      )}
      <FindBar
        messages={messages} sessionId={sessionId} onRequestOpen={onToggleFind}
        open={findOpen}
        onClose={onCloseFind}
        onHitsChange={onHitsChange}
        onActiveChange={onActiveChange}
      />
    </>
  );
}
