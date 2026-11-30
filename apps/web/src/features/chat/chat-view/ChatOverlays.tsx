import { createPortal } from "react-dom";
import type { ArtifactInfo } from "@openbuddy/client/agent-client";
import { Workbench, type BenchTarget } from "../../workbench";
import { SelectionToolbar } from "./SelectionToolbar";
import type { useAnswerSelection } from "./use-answer-selection";
import { QuickQaSheet } from "../QuickQaSheet";

export interface ChatOverlaysProps {
  panelOpen: boolean;
  sessionId: string | null;
  cwd?: string;
  artifacts: ArtifactInfo[];
  artifactsVersion: number;
  benchFocus: BenchTarget;
  modelId?: string;
  onClosePanel: () => void;
  onRefreshArtifacts: () => void;
  onAddToChat: (path: string) => void;
  onAskEdit: (path: string, selected: string, mode: "edit" | "comment") => void;
  onToast: (msg: string) => void;
  answerPick: ReturnType<typeof useAnswerSelection>;
  quickQaQuote: string | null;
  onCloseQuickQa: () => void;
}

/** Right workbench panel, the answer-selection toolbar and the quick Q&A sheet. */
export function ChatOverlays({
  panelOpen, sessionId, cwd, artifacts, artifactsVersion, benchFocus, modelId, onClosePanel, onRefreshArtifacts,
  onAddToChat, onAskEdit, onToast, answerPick, quickQaQuote, onCloseQuickQa,
}: ChatOverlaysProps) {
  return (
    <>
      {panelOpen && sessionId && (
        <Workbench
          key={sessionId}
          sessionId={sessionId}
          cwd={cwd}
          artifacts={artifacts}
          version={artifactsVersion}
          focus={benchFocus}
          onClose={onClosePanel}
          onRefresh={onRefreshArtifacts}
          onAddToChat={onAddToChat}
          onAskEdit={onAskEdit}
          onToast={onToast}
        />
      )}
      {answerPick.pick && createPortal(
        <SelectionToolbar
          selection={answerPick.pick}
          onAsk={answerPick.ask}
          onQuote={answerPick.quote}
          onCopy={answerPick.copy}
          onQuickQa={answerPick.quickQa}
          onDismiss={answerPick.dismiss}
        />,
        document.body,
      )}
      {quickQaQuote && (
        <QuickQaSheet quote={quickQaQuote} cwd={cwd} modelId={modelId} onClose={onCloseQuickQa} onToast={onToast} />
      )}
    </>
  );
}
