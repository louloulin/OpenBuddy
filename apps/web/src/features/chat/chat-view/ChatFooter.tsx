import { agentFollowUp, agentSteer, type AgentMode } from "@openbuddy/client/agent-client";
import { ArrowDown } from "@/shared/icons/lucide";
import { Composer } from "../../composer/Composer";
import { QueuePanel } from "../../composer/QueuePanel";
import { usePiQueueStore } from "@/features/composer/state/pi-queue-store";
import { DecisionDock } from "../../decisions";
import { PlanPanel } from "../PlanPanel";
import { BackgroundTaskCapsule } from "../BackgroundTaskCapsule";
import { SkillRecommendBar } from "./SkillRecommendBar";
import { useExperiments } from "@/app/state/experiments-store";
import type { ModelOption } from "../../models/ModelSelector";
import type { AgentEntry } from "@openbuddy/protocol/dto";
import type { WorkspaceInfo } from "@openbuddy/client/agent-client";
import type { HomeModeId } from "../../../shared/content/scenes";

export interface ChatFooterExtensionUi {
  status: Record<string, string>;
  widgets: Record<string, string[]>;
  below?: Record<string, true>;
  working?: string;
  title?: string;
}

export interface ChatFooterProps {
  streaming: boolean;
  showJump: boolean;
  unseen: number;
  grew: boolean;
  jumpToBottom: (force?: boolean) => void;
  extensionUi?: ChatFooterExtensionUi;
  sessionId: string | null;
  putInComposer: (text: string) => void;
  onOpenSession?: (sessionId: string) => void;
  toast: (msg: string) => void;
  sendWithMode: (text: string, attachments?: { path: string }[]) => void | Promise<void>;
  mode: AgentMode;
  changeMode: (mode: AgentMode) => void;
  onCancel: () => void;
  modelId?: string;
  models?: ModelOption[];
  onModelChange?: (id: string) => void | Promise<void>;
  cwd?: string;
  workspaces?: WorkspaceInfo[];
  onSelectWorkspace?: (path: string) => void;
  onToast?: (msg: string) => void;
  draft: string;
  setDraft: (sessionId: string, text: string) => void;
  resendText?: string;
  resendNonce: number;
  onSelectMode?: (modeId: HomeModeId) => void;
  onSelectExpert?: (agent: AgentEntry) => void;
  onNavigateConnectors?: () => void;
  activeEntry?: { expertName?: string; expertAvatar?: string };
  messagesCount: number;
  /** Last user message text, used by the skill recommendation bar (C5-6). */
  lastUserText?: string;
  planReady: boolean;
  runPlan: () => Promise<void>;
  setPlanDismissed: (id: string) => void;
  lastUserId: string;
}

/** Chat footer: jump button, extension status, queue/plan, composer and the decision dock (§7.4). */
export function ChatFooter({
  streaming, showJump, unseen, grew, jumpToBottom, extensionUi, sessionId, putInComposer, onOpenSession, toast,
  sendWithMode, mode, changeMode, onCancel, modelId, models, onModelChange, cwd, workspaces, onSelectWorkspace, onToast,
  draft, setDraft, resendText, resendNonce, onSelectMode, onSelectExpert, onNavigateConnectors, activeEntry, messagesCount,
  lastUserText, planReady, runPlan, setPlanDismissed, lastUserId,
}: ChatFooterProps) {
  // 实验室开关 (C5-11)：关掉后不再渲染技能推荐栏。
  const skillRecommend = useExperiments((s) => s.skillRecommend);
  return (
    <div className="chatview__footer">
      {/* Anchored to the footer's top edge, so a taller footer (approval, plan bar, queue) never covers it. */}
      {showJump && (
        <button type="button" className={"chatview__jump" + (streaming ? " chatview__jump--live" : "") + (unseen > 0 || grew ? " chatview__jump--count" : "")} onClick={() => jumpToBottom(true)} aria-label={unseen > 0 ? `回到最新（${unseen} 条新内容）` : grew ? "回到最新（有新内容）" : "回到最新"} data-tip={unseen > 0 || grew ? undefined : "回到底部"}>
          <ArrowDown size={16} strokeWidth={2} />
          {(unseen > 0 || grew) && <span className="chatview__jump-count">{unseen > 0 ? `${unseen} 条新内容` : "有新内容"}</span>}
        </button>
      )}
      {extensionUi && (extensionUi.title || extensionUi.working || Object.keys(extensionUi.status).length > 0 || Object.keys(extensionUi.widgets).length > 0) && (
        <aside className="extension-status" aria-label="扩展状态">
          {extensionUi.title && <strong>{extensionUi.title}</strong>}
          {extensionUi.working && <p role="status">{extensionUi.working}</p>}
          {Object.entries(extensionUi.status).map(([key, text]) => <p key={key} role="status">{text}</p>)}
          {Object.entries(extensionUi.widgets).filter(([key]) => !extensionUi.below?.[key]).map(([key, lines]) => (
            <div key={key} className="extension-widget">{lines.map((line, i) => <div key={i} className="extension-widget__line">{line || "\u00a0"}</div>)}</div>
          ))}
        </aside>
      )}
      {sessionId && <QueuePanel key={sessionId} sessionId={sessionId} onEdit={putInComposer} />}
      {sessionId && <PlanPanel sessionId={sessionId} running={streaming} onModify={putInComposer} onDismiss={() => setPlanDismissed(lastUserId)} />}
      <BackgroundTaskCapsule currentSessionId={sessionId ?? undefined} onOpenSession={onOpenSession} onToast={toast} />
      {skillRecommend && <SkillRecommendBar lastUserText={lastUserText} cwd={cwd} onPick={putInComposer} disabled={streaming} />}
      <Composer
        streaming={streaming}
        onSend={sendWithMode}
        agentMode={mode}
        onAgentModeChange={sessionId ? changeMode : undefined}
        onEnqueue={sessionId ? async (text, attachments, queueMode) => {
          const actual = await (queueMode === "steer" ? agentSteer : agentFollowUp)(sessionId, text, attachments);
          // Keep the queued attachments on the UI item (pii W1.8).
          usePiQueueStore.getState().applyEnqueued(sessionId, actual, text, attachments ?? [], queueMode === "steer" ? "steer" : "followUp");
        } : undefined}
        onCancel={onCancel}
        modelId={modelId}
        models={models}
        onModelChange={onModelChange}
        cwd={cwd}
        workspaces={workspaces}
        onSelectWorkspace={onSelectWorkspace}
        showDisclaimer
        permissionInline
        onToast={onToast}
        draft={draft}
        draftKey={sessionId ?? undefined}
        onDraftChange={sessionId ? (t) => setDraft(sessionId, t) : undefined}
        externalText={resendText}
        externalTextNonce={resendNonce}
        onSelectMode={onSelectMode}
        onSelectExpert={onSelectExpert}
        onNavigateConnectors={onNavigateConnectors}
        activeExpertName={activeEntry?.expertName}
        activeExpertAvatar={activeEntry?.expertAvatar}
        usageSessionId={sessionId ?? undefined}
        usageMsgCount={streaming ? undefined : messagesCount}
        dockSlot={
          <DecisionDock
            sessionId={sessionId}
            cwd={cwd}
            plan={sessionId ? { ready: planReady, onExecute: () => void runPlan(), onModify: putInComposer, onDismiss: () => setPlanDismissed(lastUserId) } : undefined}
            onPutInComposer={putInComposer}
          />
        }
      />
      {extensionUi?.below && Object.keys(extensionUi.below).length > 0 && (
        <aside className="extension-status extension-status--below" aria-label="扩展信息">
          {Object.keys(extensionUi.below).map((key) => extensionUi.widgets[key] && (
            <div key={key} className="extension-widget">{extensionUi.widgets[key].map((line, i) => <div key={i} className="extension-widget__line">{line || "\u00a0"}</div>)}</div>
          ))}
        </aside>
      )}
    </div>
  );
}
