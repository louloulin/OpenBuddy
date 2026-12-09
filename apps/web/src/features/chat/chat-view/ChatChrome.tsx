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
  /** 工作台当前是否停在浏览器类目（顶栏地球按钮据此高亮）。 */
  browserActive: boolean;
  onOpenComputer: () => void;
  /** 工作台当前是否停在电脑类目（顶栏电脑按钮据此高亮）。 */
  computerActive: boolean;
  artifactCount: number;
  onJumpToMessage: (id: string) => void;
  onCloseFind: () => void;
  onHitsChange: (ids: string[]) => void;
  onActiveChange: (id: string | null) => void;
}

/** Topbar portal (toolbar + find toggle) and the in-chat find bar. */
export function ChatChrome({
  toolbarSlot, cwd, homeCwd, findOpen, onToggleFind, messages, title, sessionId, onToast, panelOpen, onTogglePanel,
  onOpenBrowser, browserActive, onOpenComputer, computerActive, artifactCount, onJumpToMessage, onCloseFind, onHitsChange, onActiveChange,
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
          browserActive={browserActive}
          onTogglePanel={onTogglePanel}
          onOpenBrowser={onOpenBrowser}
          computerActive={computerActive}
          onOpenComputer={onOpenComputer}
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
