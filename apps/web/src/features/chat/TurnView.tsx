import { ArtifactCards, useArtifacts } from "./ArtifactCards";
import "./turn.css";
import "./citation.css";
import { agentAbortRetry, openUrl } from "@openbuddy/client/agent-client";
import { filesTouchedBy } from "../workbench";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { ChatMessage, RetryState, ToolCallView } from "@/features/chat/state/session-store";
import { usePermissionStore } from "../approvals";
import { Markdown, type MarkdownConfig } from "@openbuddy/markdown";
import { InlineDecisionSlot } from "../decisions";
import { LoadingRow } from "./LoadingRow";
import { StreamingStatus, phaseForTool, type StreamingPhase } from "./StreamingStatus";
import { ActivityLine } from "./activity/ActivityLine";
import { groupActivity } from "@openbuddy/chat-core/activity-group";
import { Ai2uiSurfaceView } from "../ai2ui";
import type { RevertToolChange } from "../../shared/agent-ui/ToolCallCard";
import type { Ai2uiAction, Ai2uiSurface } from "@openbuddy/protocol/ai2ui";
import "./ai2ui-cards.css";
import { useTheme } from "@openbuddy/ui/ThemeProvider";
import { copyText } from "@openbuddy/platform/clipboard";
import { formatDuration } from "@openbuddy/chat-core/tool-summary";
import { useSmoothText } from "@/features/chat/use-smooth-text";
import { splitMarkdownBlocks } from "@openbuddy/markdown/markdown-blocks";
import { useUiPrefs } from "@/app/state/ui-prefs-store";
import { extractToolCallText } from "@openbuddy/chat-core/extract-text";
import { collectCitations, linkCitations, type Citation } from "@openbuddy/chat-core/citations";
import { financeCardsOf } from "@openbuddy/chat-core/finance-card";
import { FinanceDataCards } from "./FinanceDataCards";
import { AppRecommendCard, recommendationOf } from "./AppRecommendCard";
import { RecommendCard, recommendationsOf } from "./RecommendCard";
import { PluginDraftCard, pluginDraftOf } from "./PluginDraftCard";
import { suggestFollowUps } from "@openbuddy/chat-core/follow-up-suggestions";
import { detectToolRenderer } from "@openbuddy/chat-core/tool-renderers";
import { estimateConversationTokens, estimateTextTokens } from "@openbuddy/chat-core/token-estimate";
import { selectFindFocus, useFindFocusStore } from "./state/find-focus-store";
import { splitTurn, turnError, turnMarkdown, turnModel, turnTiming } from "@openbuddy/chat-core/turns";
import { ErrorCard } from "./ErrorCard";
import { FeedbackButtons } from "./FeedbackButtons";
import { TurnFooter } from "./TurnFooter";
import { FollowupChips } from "./FollowupChips";
import { BranchMenuItems, BranchSwitcher, useBranchRefresh } from "./BranchSwitcher";
import { CopyGlyph, MoreGlyph, RetryGlyph } from "../../shared/agent-ui/icons";
import { getActiveTts } from "../composer/voice-contract";
import { useLocale } from "../../shared/i18n";
import { Square, Volume2 } from "@/shared/icons/lucide";
import { reportImplicitSignal } from "./state/feedback-store";
import { TurnEvolutionNote } from "../evolution";
import logoMarkUrl from "@/assets/openbuddy-logo.png";

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function clock(ms?: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** §8 M2-5: a successful `ob_render_ui` carries the validated surface in its details. */
function renderedSurface(tc: ToolCallView): { surface: Ai2uiSurface; title?: string } | undefined {
  if (tc.kind !== "ob_render_ui" || tc.status !== "completed") return undefined;
  const details = tc.details as { ok?: boolean; surface?: Ai2uiSurface } | undefined;
  return details?.ok && details.surface?.surfaceId ? { surface: details.surface, title: details.surface.title } : undefined;
}

/**
 * Markdown whose streamed text is revealed at a steady pace while live. Rendered
 * block by block: finished blocks keep their parse, only the tail is re-parsed,
 * and finishing the stream only flips the last block to complete.
 */
function LiveMarkdown({ text, live, markdownConfig }: { text: string; live: boolean; markdownConfig?: MarkdownConfig }) {
  const { theme } = useTheme();
  const shown = useSmoothText(text, live);
  const blocks = useMemo(() => splitMarkdownBlocks(shown), [shown]);
  return (
    <div className="md-blocks">
      {blocks.map((block, index) => (
        <Markdown key={index} complete={!live || index < blocks.length - 1} markdownTheme="loose" theme={theme} config={markdownConfig}>{block}</Markdown>
      ))}
    </div>
  );
}

export interface TurnViewProps {
  messages: ChatMessage[];
  user?: ChatMessage;
  /** This is the turn currently streaming. */
  running: boolean;
  isLast: boolean;
  sessionId: string;
  cwd?: string;
  markdownConfig?: MarkdownConfig;
  retry?: RetryState | null;
  compacting?: string | null;
  turnStartedAt?: number | null;
  /** Session-level error to show at the end of the last turn. */
  error?: string | null;
  /** §7.2: tokens produced so far, from the session usage when available (else estimated). */
  streamingTokens?: number;
  /** 重新生成；给了模型就换成那个模型重新生成（G1-27）。 */
  onRetry?: (modelId?: string) => void;
  /** G1-28: context overflow errors can compact the session in place. */
  onCompact?: () => void;
  /** G1-27: 回答被输出上限截断时，从断点继续生成。 */
  onContinue?: () => void;
  /** G1-27: 删除本轮问答（连同这一轮的提问）。 */
  onDeleteTurn?: (userMessageId: string) => void;
  /** 换模型重新生成时可选的模型（只用到 id 和显示名，不依赖模型选择器这个 feature）。 */
  models?: Array<{ id: string; label?: string; modelId?: string }>;
  onFork?: () => void;
  /** 逐条回答 (pii W1.8): put the questions found in this answer back into the composer. */
  onInsertPrompt?: (text: string) => void;
  /** G1-27: quote this whole answer into the composer (appended to the draft). */
  onQuoteAnswer?: (text: string) => void;
  /** §7.3: send a follow-up suggestion directly (falls back to inserting it). */
  onSendPrompt?: (text: string) => void;
  /** §8 M2-6: send an AI2UI action as a user message. */
  onAi2uiAction?: (action: Ai2uiAction) => void;
  /** §8 M2-6: purely local AI2UI actions (export CSV / PNG …). */
  onAi2uiLocal?: (action: Ai2uiAction) => void;
  /** §10.1: put a repair prompt back into the composer when an inline preview fails. */
  onAskFix?: (prompt: string) => void;
  onToast?: (msg: string) => void;
}

/**
 * One assistant turn. While running, the steps stream in place; once done the
 * steps fold into "已完成 · 用时 Xs ›" and only the final answer stays visible.
 */
export const TurnView = memo(TurnViewInner, (prev, next) => {
  // Turns only change when one of their messages does (the store keeps untouched messages identical).
  for (const key of Object.keys(next) as Array<keyof TurnViewProps>) {
    if (key === "messages") continue;
    if (prev[key] !== next[key]) return false;
  }
  return prev.messages.length === next.messages.length && prev.messages.every((m, i) => m === next.messages[i]);
});

function TurnViewInner(props: TurnViewProps) {
  const { messages, user, running, isLast, sessionId, cwd, markdownConfig, retry, compacting, turnStartedAt, error, streamingTokens, onRetry, onCompact, onContinue, onDeleteTurn, models, onFork, onInsertPrompt, onQuoteAnswer, onSendPrompt, onAi2uiAction, onAi2uiLocal, onAskFix, onToast } = props;
  const concise = useUiPrefs((s) => s.conciseMode);
  const followupsEnabled = useUiPrefs((s) => s.followupSuggestions);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const { locale } = useLocale();
  const [speaking, setSpeaking] = useState(false);
  const [followUpsHidden, setFollowUpsHidden] = useState(false);
  const [allCardsShown, setAllCardsShown] = useState(false);
  // §7.7: the citation popover opened from an inline [n] or a source pill.
  const [citeOpen, setCiteOpen] = useState<{ index: number; x: number; y: number } | null>(null);
  useEffect(() => {
    const onCite = (event: Event) => {
      const detail = (event as CustomEvent<{ index: number; x: number; y: number }>).detail;
      if (detail && Number.isFinite(detail.index)) setCiteOpen(detail);
    };
    window.addEventListener("openbuddy:cite", onCite);
    return () => window.removeEventListener("openbuddy:cite", onCite);
  }, []);
  const ttsStopRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { ttsStopRef.current?.(); }, []);
  const content = useMemo(() => splitTurn(messages), [messages]);
  // §8 M2-5: successful ob_render_ui calls become cards, not activity steps.
  const visibleProcess = useMemo(
    () => content.process.filter((item) => !(item.part.kind === "tool_call" && renderedSurface(item.part.toolCall))),
    [content.process],
  );
  // §7.1: consecutive thinking/tool steps between two body paragraphs fold into one activity group.
  const segments = useMemo(() => groupActivity(visibleProcess), [visibleProcess]);
  const activitySegments = useMemo(() => segments.filter((segment) => segment.kind === "activity"), [segments]);
  const activityGroupCount = activitySegments.length;
  const lastActivityKey = activitySegments.at(-1)?.key;
  // U3.5: when the find bar's current hit lies in a folded group, unfold it.
  const findQuery = useFindFocusStore(useMemo(() => selectFindFocus(messages.map((m) => m.id)), [messages])).toLowerCase();
  const segmentHit = (segment: (typeof segments)[number]) => {
    if (!findQuery) return false;
    if (segment.kind === "text") return segment.text.toLowerCase().includes(findQuery);
    return segment.steps.some((step) => (step.kind === "thought" ? step.text : extractToolCallText(step.toolCall)).toLowerCase().includes(findQuery));
  };
  const artifactsApi = useArtifacts();
  const turnToolIds = useMemo(() => messages.flatMap((m) => m.parts).flatMap((p) => (p.kind === "tool_call" ? [p.toolCall.toolCallId] : [])), [messages]);
  const turnArtifacts = useMemo(() => (artifactsApi && turnToolIds.length ? filesTouchedBy(artifactsApi.all, turnToolIds) : []), [artifactsApi, turnToolIds]);
  const pending = usePermissionStore((s) => s.queues[sessionId]);
  const pendingByTool = useMemo(() => new Map((pending ?? []).map((request) => [request.toolCallId, request])), [pending]);
  const now = useNow(running);
  const timing = turnTiming(messages, user);
  const started = running ? turnStartedAt ?? timing.start : timing.start;
  const elapsed = started ? (running ? now : timing.end ?? started) - started : undefined;
  const failure = turnError(messages);
  const aborted = !running && failure.stopReason === "aborted";
  // G1-27: 回答被输出上限截断（Pi 的 stopReason "length"）→ 可以从断点继续生成。
  const truncated = !running && failure.stopReason === "length";
  const inlineError = (isLast ? error : null) ?? (failure.stopReason === "error" ? failure.errorMessage : undefined);
  const awaiting = running && (pending?.length ?? 0) > 0;
  const hasAnything = content.process.length > 0 || !!content.answer;
  const userTimestamp = user?.meta?.pending ? undefined : user?.meta?.timestamp;
  useBranchRefresh(sessionId, isLast && !running, userTimestamp);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: MouseEvent) => { if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);

  // Real countdown to the next attempt (§5.1); then "正在重试".
  const retryLeft = retry ? Math.ceil((retry.delayMs - (now - retry.startedAt)) / 1000) : 0;
  // No event for a minute while running: say so instead of shimmering forever.
  const lastChange = useRef(Date.now());
  useEffect(() => { lastChange.current = Date.now(); }, [messages, retry, compacting, pending]);
  const idleFor = running && !retry && !compacting && !awaiting ? now - lastChange.current : 0;
  // §7.2: pick the phase for the streaming status line from existing state.
  const lastProcessPart = content.process.at(-1)?.part;
  const streamingPhase: StreamingPhase = retry
    ? "retrying"
    : compacting
      ? "compacting"
      : awaiting
        ? "awaiting"
        : content.answer
          ? "answering"
          : lastProcessPart?.kind === "thought"
            ? "thinking"
            : lastProcessPart?.kind === "tool_call"
              ? phaseForTool(lastProcessPart.toolCall.kind)
              : "preparing";
  const liveTokens = streamingTokens ?? (content.answer ? estimateTextTokens(content.answer) : undefined);
  const retryStatus = retry
    ? retryLeft > 0 ? `请求失败，${retryLeft} 秒后重试（${retry.attempt}/${retry.maxAttempts}）` : `请求失败，正在重试（${retry.attempt}/${retry.maxAttempts}）`
    : "";
  const idleStatus = idleFor >= 60_000 ? `已有 ${Math.floor(idleFor / 60_000)} 分钟没有新进展` : "";
  const answerText = content.answer || messages.flatMap((m) => m.parts).filter((p) => p.kind === "text").map((p) => (p.kind === "text" ? p.text : "")).join("\n\n");
  const tts = getActiveTts();
  const toggleSpeak = () => {
    if (!tts) return;
    if (speaking) {
      ttsStopRef.current?.();
      ttsStopRef.current = null;
      setSpeaking(false);
      return;
    }
    ttsStopRef.current = tts.speak(answerText, locale === "zh-CN" ? "zh-CN" : "en-US", {
      onEnd: () => { setSpeaking(false); ttsStopRef.current = null; },
    });
    setSpeaking(true);
  };
  // 来源（§7.7）：web_search / search_knowledge / 读文件统一编号，正文 [n] 与之对应。
  const toolKinds = content.process.flatMap((item) => (item.part.kind === "tool_call" ? [item.part.toolCall.kind] : []));
  // §7.3: a turn that edited files or ran commands gets no follow-up suggestions.
  const toolTurn = toolKinds.some((kind) => {
    const renderer = detectToolRenderer(kind);
    return renderer === "edit" || renderer === "command" || renderer === "defer-execute";
  });
  // 投研数据卡 (U5 / UP-5.2)：只认带来源信封的工具结果；推荐卡 (UP-6.2) 来自 ob_app_recommend 的 details。
  // 都在回答完成后展示；随会话记录保存，重开/分叉后仍在。
  const turnToolCalls = useMemo(() => messages.flatMap((m) => m.parts).flatMap((p) => (p.kind === "tool_call" ? [p.toolCall] : [])), [messages]);
  const financeCards = useMemo(() => (running ? [] : financeCardsOf(turnToolCalls)), [turnToolCalls, running]);
  const recommendation = useMemo(() => (running ? null : recommendationOf(turnToolCalls)), [turnToolCalls, running]);
  const recommendations = useMemo(() => (running ? [] : recommendationsOf(turnToolCalls)), [turnToolCalls, running]);
  const pluginDraft = useMemo(() => (running ? null : pluginDraftOf(turnToolCalls)), [turnToolCalls, running]);
  // §8 M2-5: one card per surfaceId (a later render of the same id replaces the earlier one).
  const ai2uiCards = useMemo(() => {
    if (running) return { cards: [] as Array<{ surface: Ai2uiSurface; title?: string; key: string }>, updated: [] as string[] };
    const map = new Map<string, { surface: Ai2uiSurface; title?: string; key: string }>();
    const updated = new Set<string>();
    for (const tc of turnToolCalls) {
      const rendered = renderedSurface(tc);
      if (!rendered) continue;
      if (map.has(rendered.surface.surfaceId)) updated.add(rendered.surface.surfaceId);
      map.set(rendered.surface.surfaceId, { ...rendered, key: tc.toolCallId });
    }
    return { cards: [...map.values()], updated: [...updated] };
  }, [turnToolCalls, running]);
  const citations = useMemo(() => (running ? [] : collectCitations(turnToolCalls)), [turnToolCalls, running]);
  const answerWithCitations = useMemo(() => linkCitations(content.answer, citations), [content.answer, citations]);
  const activeCitation = citeOpen ? citations.find((citation) => citation.index === citeOpen.index) : undefined;
  const openCitation = (citation: Citation, event: React.MouseEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setCiteOpen({ index: citation.index, x: rect.left, y: rect.bottom });
  };
  const openCitationTarget = (citation: Citation) => {
    setCiteOpen(null);
    if (citation.kind === "file" && citation.path) artifactsApi?.open(citation.path);
    else if (citation.url) void openUrl(citation.url).catch(() => onToast?.("无法打开链接"));
  };
  const suggestions = !running && isLast && !inlineError && followupsEnabled && !toolTurn
    ? suggestFollowUps({ answer: answerText, artifactCount: turnArtifacts.length, toolKinds, hadError: !!inlineError })
    : [];
  // 逐轮 token 为本地估算（Pi 的累计 stats 无法精确切到单轮），UI 明确标注估算。
  const turnTokens = estimateConversationTokens(user ? [...messages, user] : messages);
  // §7.3 回合尾统计：改动 = 被修改的文件，产物 = 新建的文件。
  const changedFileCount = turnArtifacts.filter((artifact) => artifact.status === "modified").length;
  const createdArtifactCount = turnArtifacts.filter((artifact) => artifact.status === "created").length;
  const openChanges = artifactsApi && turnArtifacts.length
    ? () => {
        const first = turnArtifacts[0];
        if (first) artifactsApi.openChanges(first.path);
        else artifactsApi.openList();
      }
    : undefined;
  // §7.6: tool-detail actions. The line number cannot be located by the current file preview,
  // so only the path is forwarded; no terminal panel exists, so onOpenTerminal is not passed.
  const openToolPath = (path: string) => artifactsApi?.open(path);
  const showToolChanges = artifactsApi ? (path: string) => artifactsApi.openChanges(path) : undefined;
  const revertToolChange = artifactsApi && !running
    ? (change: RevertToolChange) => {
        const files = turnArtifacts.filter((artifact) => !change.path || artifact.path === change.path);
        artifactsApi.revert([change.toolCallId], files);
      }
    : undefined;
  const sendFollowUp = (prompt: string) => {
    reportImplicitSignal("followup_clicked", sessionId, turnKey);
    if (onSendPrompt) onSendPrompt(prompt);
    else onInsertPrompt?.(prompt);
  };
  // §7.7: stopped turn → continue with the unfinished steps as context.
  const resumePrompt = () => {
    const pending = content.process.flatMap((item) => {
      if (item.part.kind !== "tool_call") return [];
      const tc = item.part.toolCall;
      if (tc.status === "completed") return [];
      return [`- ${tc.title || tc.kind}（${tc.status === "failed" ? "失败" : "未完成"}）`];
    });
    return pending.length
      ? `请继续完成上一条回答。未完成的步骤：\n${pending.slice(0, 8).join("\n")}`
      : "请继续完成上一条回答。";
  };
  // §7.7: retry a failed tool step (read-only) or ask the model to redo it (side effects).
  const retryStep = (tc: ToolCallView) => {
    const renderer = detectToolRenderer(tc.kind);
    const readOnly = renderer === "read" || renderer === "search";
    const errorText = tc.content
      .flatMap((c) => (c.type === "text" ? [c.text] : c.type === "command_output" ? [c.output] : []))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 300);
    const prompt = readOnly
      ? `请重试上一条回答里失败的工具步骤：${tc.title || tc.kind}。`
      : `上一条回答里的工具步骤「${tc.title || tc.kind}」失败了${errorText ? `：${errorText}` : ""}。请重新处理这一步，并说明如何避免同样的失败。`;
    if (onSendPrompt) onSendPrompt(prompt);
    else onInsertPrompt?.(prompt);
  };
  /** 逐条回答 (W1.8): collect question lines from this answer into a numbered prompt. */
  const askOneByOne = () => {
    if (!onInsertPrompt) return;
    const questions = answerText
      .split("\n")
      .map((line) => line.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, ""))
      .filter((line) => /[?？]$/.test(line))
      .slice(0, 20);
    if (!questions.length) { onToast?.("这条回答里没有找到问题"); return; }
    onInsertPrompt(["请逐条回答以下问题：", ...questions.map((question, index) => `${index + 1}. ${question}`)].join("\n"));
  };
  const model = turnModel(messages);
  const turnKey = `t${user?.meta?.timestamp ?? messages[0]?.meta?.timestamp ?? messages[0]?.id}`;

  return (
    <div className={"turn" + (running ? " turn--running" : "") + (isLast ? " turn--last" : "")}>
      <div className="turn__head">
        <img className="msg__avatar msg__avatar--logo" src={logoMarkUrl} alt="" aria-hidden="true" draggable={false} />
        <span className="msg__name">Buddy</span>
        {running && retryStatus && (
          <span className="turn__status" role="status">
            <span className={retryLeft > 0 ? "" : "ob-shining-text"}>{retryStatus}</span>
            {elapsed !== undefined && elapsed >= 1000 && <span className="turn__elapsed"> · {formatDuration(elapsed)}</span>}
          </span>
        )}
        {running && !retryStatus && idleStatus && (
          <span className="turn__status" role="status">{idleStatus}</span>
        )}
        {running && !retryStatus && !idleStatus && (content.process.length > 0 || !!content.answer || !!compacting || awaiting) && (
          <span className="turn__status">
            <StreamingStatus phase={streamingPhase} elapsedMs={elapsed} tokens={liveTokens} shining={!awaiting} />
          </span>
        )}
        {running && retry && (
          <button type="button" className="turn__stop-retry" onClick={() => void agentAbortRetry(sessionId).catch(() => onToast?.("停止重试失败"))}>停止重试</button>
        )}
        {/* WorkBuddy 消息头：完成后在同一行显示用时（`已完成 1m9s`）。 */}
        {!running && elapsed !== undefined && elapsed >= 1000 && (
          <span className="turn__done">已完成 {formatDuration(elapsed)}</span>
        )}
      </div>
      <div className="turn__body">
        {content.process.length > 0 && (
          <div className={"turn__process" + (running ? "" : " turn__process--folded")}>
            {segments.map((segment) => {
              if (segment.kind === "text") {
                return (
                  <div key={segment.key} className="turn__interim">
                    <LiveMarkdown text={segment.text} live={running} markdownConfig={markdownConfig} />
                  </div>
                );
              }
              return (
                <ActivityLine
                  key={segment.key}
                  group={segment}
                  running={running}
                  stopped={aborted}
                  elapsedMs={activityGroupCount === 1 ? elapsed : undefined}
                  defaultOpen={running ? segment.key === lastActivityKey : !concise}
                  cwd={cwd}
                  onOpenPath={openToolPath}
                  onShowChanges={showToolChanges}
                  onRevertChange={revertToolChange}
                  markdownConfig={markdownConfig}
                  findHit={segmentHit(segment)}
                  findQuery={findQuery || undefined}
                  renderToolExtra={(tc) => (
                    <InlineDecisionSlot toolCallId={tc.toolCallId} request={pendingByTool.get(tc.toolCallId)} cwd={cwd} />
                  )}
                  onRetryStep={retryStep}
                />
              );
            })}
          </div>
        )}
        {content.answer && (
          <div
            className={"turn__answer" + (running ? " turn__answer--live" : "")}
            role={running ? "log" : undefined}
            aria-live={running ? "polite" : undefined}
            aria-atomic="false"
          >
            <LiveMarkdown text={answerWithCitations} live={running} markdownConfig={markdownConfig} />
          </div>
        )}
        {ai2uiCards.cards.length > 0 && (
          <div className="turn-ai2ui" aria-label="AI2UI 卡片">
            {(allCardsShown ? ai2uiCards.cards : ai2uiCards.cards.slice(0, 4)).map((card) => (
              <div className="turn-ai2ui__card" key={card.key}>
                {ai2uiCards.updated.includes(card.surface.surfaceId) && (
                  <button
                    type="button"
                    className="turn-ai2ui__updated"
                    onClick={() => document.querySelector(`[data-ai2ui-surface="${card.surface.surfaceId}"]`)?.scrollIntoView({ block: "center" })}
                  >
                    已更新上方的『{card.title ?? "卡片"}』卡片 ↑
                  </button>
                )}
                <Ai2uiSurfaceView surface={card.surface} onSubmit={onAi2uiAction} onLocal={onAi2uiLocal} />
              </div>
            ))}
            {!allCardsShown && ai2uiCards.cards.length > 4 && (
              <button type="button" className="turn-ai2ui__more" onClick={() => setAllCardsShown(true)}>
                还有 {ai2uiCards.cards.length - 4} 张卡片
              </button>
            )}
          </div>
        )}
        {financeCards.length > 0 && <FinanceDataCards cards={financeCards} onInsertPrompt={onInsertPrompt} onToast={onToast} />}
        {recommendation && <AppRecommendCard key={recommendation.toolCallId} rec={recommendation.rec} onInsertPrompt={onInsertPrompt} onToast={onToast} />}
        {recommendations.length > 0 && <RecommendCard key="ob-recommend" recs={recommendations} onInsertPrompt={onInsertPrompt} onToast={onToast} />}
        {pluginDraft && <PluginDraftCard key={pluginDraft.toolCallId} draft={pluginDraft.draft} onSendPrompt={onSendPrompt} onToast={onToast} />}
        {running && !hasAnything && !retry && !compacting && <LoadingRow />}
        {aborted && !content.process.length && <div className="turn__stopped">已停止</div>}
        {!running && artifactsApi && turnArtifacts.length > 0 && <ArtifactCards items={turnArtifacts} total={artifactsApi.all.length} api={artifactsApi} onAskFix={onAskFix} />}
        {inlineError && !running && <ErrorCard error={inlineError} onRetry={isLast ? onRetry : undefined} onCompact={isLast ? onCompact : undefined} onToast={onToast} />}
        {!running && citations.length > 0 && (
          <div className="turn-citations" aria-label="引用来源">
            {citations.map((citation) => (
              <button
                key={`${citation.kind}-${citation.url ?? citation.path}`}
                type="button"
                className={"cite-pill cite-pill--" + citation.kind}
                onClick={(event) => openCitation(citation, event)}
                title={[citation.title, citation.domain ?? citation.path, citation.snippet].filter(Boolean).join(" · ")}
              >
                <span className="cite-pill__num">{citation.index}</span>
                <span className="cite-pill__title">{citation.title}</span>
                {(citation.domain ?? citation.path) && <span className="cite-pill__meta">{citation.domain ?? citation.path}</span>}
              </button>
            ))}
          </div>
        )}
        {!running && !followUpsHidden && suggestions.length > 0 && (
          <FollowupChips suggestions={suggestions} onSend={sendFollowUp} onHide={() => setFollowUpsHidden(true)} />
        )}
        {!running && hasAnything && <TurnEvolutionNote messages={messages} sessionId={sessionId} turnKey={turnKey} onToast={onToast} />}
        {!running && hasAnything && (
          <TurnFooter
            stats={{ changedFiles: changedFileCount, artifacts: createdArtifactCount, durationMs: elapsed, onOpenChanges: openChanges, onOpenArtifacts: artifactsApi?.openList }}
          >
          <div className="turn__actions">
            <BranchSwitcher sessionId={sessionId} userTimestamp={userTimestamp} onToast={onToast} />
            <button type="button" className="turn-action" onClick={() => { reportImplicitSignal("artifact_copied", sessionId, turnKey, { value: "answer" }); void copyText(answerText).then(() => onToast?.("已复制"), () => onToast?.("复制失败")); }} aria-label="复制" data-tip="复制"><CopyGlyph /></button>
            {tts && answerText.trim() && (
              <button type="button" className={"turn-action" + (speaking ? " turn-action--active" : "")} onClick={toggleSpeak} aria-label={speaking ? "停止朗读" : "朗读回答"} aria-pressed={speaking} data-tip={speaking ? "停止朗读" : "朗读回答"}>
                {speaking ? <Square size={13} strokeWidth={2.4} /> : <Volume2 size={15} strokeWidth={2} />}
              </button>
            )}
            {isLast && onRetry && <button type="button" className="turn-action" onClick={() => onRetry()} aria-label="重试" data-tip="重新生成"><RetryGlyph /></button>}
            {truncated && onContinue && <button type="button" className="turn-action turn-action--text" onClick={onContinue} aria-label="继续生成">继续生成</button>}
            {aborted && onSendPrompt && <button type="button" className="turn-action turn-action--text" onClick={() => onSendPrompt(resumePrompt())} aria-label="继续">继续</button>}
            <FeedbackButtons sessionId={sessionId} turnKey={turnKey} />
            <div className="turn-action__menu" ref={menuRef}>
              <button type="button" className="turn-action" onClick={() => setMenuOpen((v) => !v)} aria-label="更多" aria-expanded={menuOpen} data-tip="更多"><MoreGlyph /></button>
              {menuOpen && (
                <div className="turn-menu" role="menu">
                  <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); reportImplicitSignal("artifact_copied", sessionId, turnKey, { value: "markdown" }); void copyText(turnMarkdown(messages)).then(() => onToast?.("已复制 Markdown"), () => onToast?.("复制失败")); }}>复制 Markdown</button>
                  {onQuoteAnswer && answerText.trim() && <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onQuoteAnswer(answerText); }}>引用这条回答</button>}
                  {onFork && <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onFork(); }}>复制为新任务</button>}
                  {onInsertPrompt && <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); askOneByOne(); }}>逐条回答</button>}
                  {onDeleteTurn && user && <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onDeleteTurn(user.id); }}>删除本轮问答</button>}
                  {onRetry && models && models.length > 1 && (
                    <div className="turn-menu__group" role="group" aria-label="换模型重新生成">
                      <span className="turn-menu__group-label">换模型重新生成</span>
                      {models.slice(0, 8).map((model) => (
                        <button key={model.id} type="button" role="menuitem" onClick={() => { setMenuOpen(false); onRetry(model.id); }}>{model.label || model.modelId || model.id}</button>
                      ))}
                    </div>
                  )}
                  <BranchMenuItems sessionId={sessionId} userTimestamp={userTimestamp} onToast={onToast} onDone={() => setMenuOpen(false)} />
                  {artifactsApi && turnArtifacts.length > 0 && (
                    <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); artifactsApi.revert(turnToolIds, turnArtifacts); }}>撤销本轮的文件改动（{turnArtifacts.length}）</button>
                  )}
                </div>
              )}
            </div>
            <span className="turn__meta" title="token 为本地估算，不是上游账单">
              {[clock(timing.end ?? timing.start), elapsed !== undefined && elapsed >= 1000 ? `用时 ${formatDuration(elapsed)}` : "", model, turnTokens > 0 ? `≈${turnTokens} tokens` : ""].filter(Boolean).join(" · ")}
            </span>
          </div>
          </TurnFooter>
        )}
      </div>
      {citeOpen && activeCitation && (
        <>
          <div className="cite-pop__backdrop" onClick={() => setCiteOpen(null)} />
          <div
            className="cite-pop"
            role="dialog"
            aria-label={`来源 ${activeCitation.index}`}
            style={{ left: Math.min(citeOpen.x, (typeof window !== "undefined" ? window.innerWidth : 800) - 340), top: citeOpen.y + 8 }}
          >
            <div className="cite-pop__head">
              <span className="cite-pop__num">{activeCitation.index}</span>
              <span className="cite-pop__title">{activeCitation.title}</span>
            </div>
            <div className="cite-pop__meta">{activeCitation.domain ?? activeCitation.path}</div>
            {activeCitation.snippet && <p className="cite-pop__snippet">{activeCitation.snippet}</p>}
            <div className="cite-pop__actions">
              <button type="button" className="cite-pop__btn" onClick={() => openCitationTarget(activeCitation)}>
                {activeCitation.kind === "file" ? "打开文件" : "打开链接"}
              </button>
              <button type="button" className="cite-pop__btn" onClick={() => setCiteOpen(null)}>关闭</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
