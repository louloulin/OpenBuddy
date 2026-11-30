import type { Ref } from "react";
import type { MarkdownConfig } from "@openbuddy/markdown";
import type { ChatNode } from "@openbuddy/chat-core/turns";
import type { Ai2uiAction } from "@openbuddy/protocol/ai2ui";
import type { ChatMessage, RetryState } from "@/features/chat/state/session-store";
import type { ModelOption } from "../../models/ModelSelector";
import { TurnView } from "../TurnView";
import { SubagentCards } from "../SubagentCards";
import { ErrorCard } from "../ErrorCard";
import { UserNode, NoticeRow } from "./rows";
import { isFindHit } from "../FindBar";

export interface ChatTranscriptProps {
  nodes: ChatNode[];
  start: number;
  lastTurnIndex: number;
  lastNodeIsTurn: boolean;
  streaming: boolean;
  sessionId: string | null;
  cwd?: string;
  markdownConfig?: MarkdownConfig;
  retry?: RetryState | null;
  compacting?: string | null;
  turnStartedAt?: number | null;
  error?: string | null;
  models?: ModelOption[];
  findOpen: boolean;
  findHits: string[];
  findCurrent: string | null;
  toast: (msg: string) => void;
  putInComposer: (text: string) => void;
  sendWithMode: (text: string, attachments?: { path: string }[], ai2uiAction?: Ai2uiAction) => void | Promise<void>;
  onAi2uiAction?: (action: Ai2uiAction) => void;
  /** §10.1: put a preview-repair prompt into the composer. */
  onAskFix?: (prompt: string) => void;
  quoteTurnAnswer: (text: string) => void;
  spacerRef: Ref<HTMLDivElement>;
  onEditFrom: (messageId: string, text: string, resend: boolean) => Promise<void>;
  onRewindFrom: (messageId: string) => Promise<void>;
  onDeleteFrom: (messageId: string) => Promise<void>;
  onRetry: (modelId?: string) => void | Promise<void>;
  onCompact: () => void | Promise<void>;
  onContinue: () => void | Promise<void>;
  onFork: () => void | Promise<void>;
}

/** The transcript rows: notices, user prompts, assistant turns, sub-agent cards and pre-reply errors. */
export function ChatTranscript(props: ChatTranscriptProps) {
  const { nodes, start, lastTurnIndex, lastNodeIsTurn, streaming, sessionId, cwd, markdownConfig, retry, compacting, turnStartedAt, error, models, findOpen, findHits, findCurrent, toast, putInComposer, sendWithMode, onAi2uiAction, onAskFix, quoteTurnAnswer, spacerRef, onEditFrom, onRewindFrom, onDeleteFrom, onRetry, onCompact, onContinue, onFork } = props;
  // Turns far from the end skip layout and paint until scrolled near (long sessions stay fast).
  const settledClass = (index: number) => (index < nodes.length - 4 ? " msg-wrap--settled" : "");
  const findClass = (ids: string[]) => {
    if (!findOpen || !ids.some((id) => isFindHit(findHits, id))) return "";
    return ids.includes(findCurrent ?? "") ? " msg-wrap--find-current" : " msg-wrap--find-hit";
  };
  return (
    <>
      {nodes.slice(start).map((node, offset) => {
        const index = start + offset;
        if (node.kind === "notice") return <NoticeRow key={node.key} message={node.message} />;
        if (node.kind === "user") {
          return (
            <div key={node.key} className={"msg-wrap" + settledClass(index) + findClass([node.message.id])} data-msg-ids={node.message.id} data-role="user">
              <UserNode message={node.message as ChatMessage} editable={!streaming} onEditFrom={onEditFrom} onRewindFrom={onRewindFrom} onDeleteFrom={onDeleteFrom} onToast={toast} />
            </div>
          );
        }
        const ids = node.messages.map((m) => m.id);
        const isLast = index === lastTurnIndex && lastNodeIsTurn;
        return (
          <div key={node.key} className={"msg-wrap" + settledClass(index) + findClass(ids)} data-msg-ids={ids.join(" ")}>
            <TurnView
              messages={node.messages}
              user={node.user}
              running={streaming && isLast}
              isLast={isLast}
              sessionId={sessionId ?? ""}
              cwd={cwd}
              markdownConfig={markdownConfig}
              retry={isLast ? retry : null}
              compacting={isLast ? compacting : null}
              turnStartedAt={isLast ? turnStartedAt : null}
              error={isLast ? error : null}
              onRetry={isLast && !streaming ? onRetry : undefined}
              onCompact={isLast && !streaming ? onCompact : undefined}
              onContinue={isLast && !streaming ? onContinue : undefined}
              onDeleteTurn={!streaming ? onDeleteFrom : undefined}
              models={models}
              onFork={!streaming ? onFork : undefined}
              onInsertPrompt={putInComposer}
              onSendPrompt={!streaming ? sendWithMode : undefined}
              onAi2uiAction={!streaming ? onAi2uiAction : undefined}
              onAskFix={onAskFix}
              onQuoteAnswer={quoteTurnAnswer}
              onToast={toast}
            />
          </div>
        );
      })}
      {/* 子代理 (W3.4): the cards of the children this session spawned. */}
      {sessionId && <SubagentCards sessionId={sessionId} />}
      {/* Manual /compact runs outside a turn. */}
      {compacting && !streaming && (
        <div className="chat-compacting" role="status"><span className="ob-shining-text">正在压缩上下文…</span></div>
      )}
      {/* Errors before any reply exists (send rejected, load failed). */}
      {error && !streaming && !lastNodeIsTurn && (
        <div className="msg-wrap"><ErrorCard error={error} onToast={toast} onCompact={sessionId ? onCompact : undefined} onRetry={nodes.some((n) => n.kind === "user") ? onRetry : undefined} /></div>
      )}
      <div ref={spacerRef} className="chatview__spacer" aria-hidden="true" />
    </>
  );
}
