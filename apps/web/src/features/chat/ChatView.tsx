import { useExtensionUiStore } from "../approvals";
import { useEffect, useMemo, useRef, useState, useCallback, useLayoutEffect } from "react";
import { useSessionStore } from "@/features/chat/state/session-store";
import { useSessionsStore } from "@/features/sessions";
import { reportImplicitSignal } from "@/features/chat/state/feedback-store";
import type { Ai2uiAction } from "@openbuddy/protocol/ai2ui";
import { ai2uiActionSummary } from "@openbuddy/protocol/ai2ui";
import { agentCompact, agentContinue, agentDeleteMessage, agentForkSession, agentRegenerate, rewindExecute, rewindPoints } from "@openbuddy/client/agent-client";
import { filesTouchedBy, revertToolCalls } from "../workbench";
import { ArtifactsContext } from "./ArtifactCards";
import { appConfirm, appConfirmWithOption } from "../../shared/ui/AppDialog";
import { friendlyError } from "@openbuddy/chat-core/error-format";
import { parseUserText, withModeInstruction } from "@openbuddy/chat-core/user-text";
import { useStableCallback, useTopbarSlot } from "./chat-view/hooks";
import { useSessionMode } from "./chat-view/use-session-mode";
import { STICK_THRESHOLD, ANCHOR_GAP, RENDER_WINDOW, charsOf, blocksOf, nodeIds } from "./chat-view/transcript-metrics";
import { ChatFooter } from "./chat-view/ChatFooter";
import { ChatTranscript } from "./chat-view/ChatTranscript";
import { ChatChrome } from "./chat-view/ChatChrome";
import { ChatOverlays } from "./chat-view/ChatOverlays";
import { useChatMarkdownConfig } from "./chat-view/use-chat-markdown-config";
import { useArtifactActions } from "./chat-view/use-artifact-actions";
import { useWorkbenchPanel } from "./chat-view/use-workbench-panel";
import { useAnnotationStore } from "@/shared/state/annotations-store";
import { HandoffBanner } from "./chat-view/HandoffBanner";
import { askEdit, quoteLines } from "./chat-view/annotation";
import { appendDraft, quotedAnswerBlock } from "./chat-view/selection";
import { useAnswerSelection } from "./chat-view/use-answer-selection";
import { buildNodes } from "@openbuddy/chat-core/turns";
import { openLightbox } from "@openbuddy/ui/ImageLightbox";
import { matchShortcut } from "@/shared/lib/shortcuts";
import { useUiPrefs } from "@/app/state/ui-prefs-store";
import { onTaskOverview } from "./task-overview-bus";
import type { ModelOption } from "@/features/models";
import type { HomeModeId } from "../../shared/content/scenes";
import type { AgentEntry } from "@openbuddy/protocol/dto";
import type { WorkspaceInfo } from "@openbuddy/client/agent-client";

/** Center chat column: grouped turns + composer; tools for the conversation live in the top bar. */
export function ChatView({
  onSend,
  onCancel,
  modelId,
  models,
  onModelChange,
  cwd,
  workspaces,
  onSelectWorkspace,
  onRewound,
  onForked,
  onToast,
  onSelectMode,
  onSelectExpert,
  onNavigateConnectors,
  handoffFrom, onOpenSession,
}: {
  onSend: (text: string, attachments?: { path: string }[], ai2uiAction?: Ai2uiAction) => void | Promise<void>;
  onCancel: () => void;
  modelId?: string;
  models?: ModelOption[];
  onModelChange?: (id: string) => void | Promise<void>;
  cwd?: string;
  workspaces?: WorkspaceInfo[];
  onSelectWorkspace?: (cwd: string) => void;
  /** History was rewritten by the engine — rebuild the transcript. */
  onRewound?: () => void | Promise<void>;
  /** Fork created a new session id — navigate to it. */
  onForked?: (newSessionId: string) => void;
  onToast?: (msg: string) => void;
  onSelectMode?: (modeId: HomeModeId) => void;
  onSelectExpert?: (agent: AgentEntry) => void;
  onNavigateConnectors?: (tab?: "experts" | "connectors") => void;
  /** 交接到新任务 (pii W1.7): the session this one was handed off from. */
  handoffFrom?: { sessionId: string; title?: string } | null;
  onOpenSession?: (sessionId: string) => void;
}) {
  const toast = useStableCallback((msg: string) => onToast?.(msg));
  const codeAutoPreview = useUiPrefs((s) => s.codeAutoPreview);
  const messages = useSessionStore((s) => s.messages);
  const lastUserText = useMemo(() => {
    const last = [...messages].reverse().find((message) => message.role === "user");
    if (!last) return "";
    const raw = last.parts.filter((part) => part.kind === "text").map((part) => part.text).join(" ");
    return parseUserText(raw).text;
  }, [messages]);
  const streaming = useSessionStore((s) => s.streaming);
  const error = useSessionStore((s) => s.error);
  const retry = useSessionStore((s) => s.retry);
  const compacting = useSessionStore((s) => s.compacting);
  const turnStartedAt = useSessionStore((s) => s.turnStartedAt);
  const sessionId = useSessionStore((s) => s.sessionId);
  const homeCwd = useSessionsStore((s) => s.homeCwd);
  const extensionUi = useExtensionUiStore(state => sessionId ? state.sessions[sessionId] : undefined);
  const nodes = useMemo(() => buildNodes(messages), [messages]);
  const lastTurnIndex = useMemo(() => nodes.map((n) => n.kind).lastIndexOf("turn"), [nodes]);
  const lastNodeIsTurn = nodes.at(-1)?.kind === "turn";
  // Opening a 200-turn session used to mount every turn (≈1s to interactive). Render the newest
  // RENDER_WINDOW nodes; older ones mount when scrolled near the top (or when find / 提问历史
  // jumps to them). Derived per session so the first render is already windowed.
  const [win, setWin] = useState<{ sid: string | null; start: number }>({ sid: null, start: 0 });
  const tailStart = Math.max(0, nodes.length - RENDER_WINDOW);
  if (nodes.length > 0 && win.sid !== sessionId) setWin({ sid: sessionId, start: tailStart });
  const start = win.sid === sessionId ? Math.min(win.start, tailStart) : tailStart;
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const toolbarSlot = useTopbarSlot();

  const [findOpen, setFindOpen] = useState(false);
  const [findHits, setFindHits] = useState<string[]>([]);
  const [findCurrent, setFindCurrent] = useState<string | null>(null);

  const setDraft = useSessionsStore((s) => s.setDraft);
  // Read once per session switch: the Composer only consumes `draft` when `draftKey`
  // changes, and subscribing would re-render the whole chat on every keystroke (§3 budget).
  const draft = useMemo(() => (sessionId ? useSessionsStore.getState().drafts[sessionId] ?? "" : ""), [sessionId]);
  const activeEntry = useSessionsStore((s) => {
    if (!sessionId) return undefined;
    return s.independent.find((x) => x.sessionId === sessionId)
      ?? Object.values(s.workspaceSessions).flat().find((x) => x.sessionId === sessionId);
  });

  // Text pushed into the composer (编辑重发 / extension setEditorText).
  const [resendText, setResendText] = useState<string | undefined>(undefined);
  const [resendNonce, setResendNonce] = useState(0);
  const putInComposer = useCallback((text: string) => {
    setResendText(text);
    setResendNonce((n) => n + 1);
  }, []);
  useEffect(() => {
    if (!extensionUi?.editor || !sessionId) return;
    const editor = extensionUi.editor;
    const current = useSessionsStore.getState().drafts[sessionId] ?? "";
    putInComposer(editor.action === "paste" ? current + editor.text : editor.text);
  }, [extensionUi?.editor, sessionId, putInComposer]);

  const insertComposerBlock = useStableCallback((block: string) => {
    const current = sessionId ? useSessionsStore.getState().drafts[sessionId] ?? "" : "";
    putInComposer(appendDraft(current, block));
  });
  const quoteTurnAnswer = useStableCallback((text: string) => insertComposerBlock(quotedAnswerBlock(text, quoteLines, "本轮回答")));

  // 重新生成: the engine branches before the last prompt and sends it again.
  const handleRetry = useStableCallback(async (modelId?: string) => {
    if (!sessionId || streaming) return;
    const lastUser = messages.map((m) => m.role).lastIndexOf("user");
    if (!(await maybeRevertAfter(lastUser, "重新生成这个回答？"))) return;
    const prompt = messages[lastUser];
    reportImplicitSignal("regenerate", sessionId, prompt?.meta?.timestamp ? `t${prompt.meta.timestamp}` : undefined);
    try {
      await agentRegenerate(sessionId, modelId);
    } catch (e) {
      onToast?.(`重新生成失败：${friendlyError(e)}`);
    }
  });
  // G1-28: a context-overflow error offers the same compaction as /compact.
  const handleCompact = useStableCallback(async () => {
    if (!sessionId || streaming || compacting) return;
    try {
      const result = await agentCompact(sessionId);
      onToast?.(result.tokensAfter !== undefined ? `已压缩上下文：${result.tokensBefore} → ${result.tokensAfter} tokens` : "已压缩上下文");
    } catch (e) {
      onToast?.(`压缩失败：${friendlyError(e)}`);
    }
  });

  // 编辑提问 (in place): drop that prompt and everything after it, then resend the
  // edited text — or put it back in the composer when files must be re-attached.
  const handleEditFrom = useStableCallback(async (messageId: string, text: string, resend: boolean) => {
    if (!sessionId || streaming) return;
    const ordinal = messages.filter((m) => m.role === "user" && !m.meta?.pending).findIndex((m) => m.id === messageId);
    if (!(await maybeRevertAfter(messages.findIndex((m) => m.id === messageId), "从这条提问重新开始？"))) return;
    try {
      const points = await rewindPoints(sessionId);
      const point = ordinal >= 0 ? points[ordinal] : undefined;
      if (!point) { putInComposer(text); onToast?.("无法从这条消息重新开始，已放回输入框"); return; }
      const { editorText } = await rewindExecute(sessionId, point.entryId);
      await onRewound?.();
      if (resend) {
        const edited = messages.find((m) => m.id === messageId);
        reportImplicitSignal("edit_resend", sessionId, edited?.meta?.timestamp ? `t${edited.meta.timestamp}` : undefined);
        await sendWithMode(text);
      }
      else putInComposer(text || parseUserText(editorText).text);
    } catch (e) {
      onToast?.(`编辑失败：${friendlyError(e)}`);
    }
  });

  // 回退到此消息前 (WorkBuddy 用户消息工具栏): Pi rewind 把对话与产物一起退回到这条提问之前。
  const handleRewindFrom = useStableCallback(async (messageId: string) => {
    if (!sessionId || streaming) return;
    const ordinal = messages.filter((m) => m.role === "user" && !m.meta?.pending).findIndex((m) => m.id === messageId);
    if (ordinal < 0) return;
    if (!(await maybeRevertAfter(messages.findIndex((m) => m.id === messageId), "把对话与产物回退到这条消息之前？"))) return;
    try {
      const points = await rewindPoints(sessionId);
      const point = points[ordinal];
      if (!point) { onToast?.("找不到要回到的位置，对话可能已经变化"); return; }
      await rewindExecute(sessionId, point.entryId);
      await onRewound?.();
      onToast?.("已回退到这条消息之前");
    } catch (e) {
      onToast?.(`回退失败：${friendlyError(e)}`);
    }
  });

  // 删除该消息 (G1-27): Pi 的 context_edit 把这一轮问答从对话和模型上下文里一起摘掉。
  const handleDeleteFrom = useStableCallback(async (messageId: string) => {
    if (!sessionId || streaming) return;
    const ordinal = messages.filter((m) => m.role === "user" && !m.meta?.pending).findIndex((m) => m.id === messageId);
    if (ordinal < 0) return;
    const ok = await appConfirm({
      title: "删除这一轮问答？",
      message: "这条提问和它的回答会从对话里移除，模型之后也不会再看到它们。",
      confirmLabel: "删除",
    });
    if (!ok) return;
    try {
      const points = await rewindPoints(sessionId);
      const point = points[ordinal];
      if (!point) { onToast?.("找不到要删除的消息，对话可能已经变化"); return; }
      await agentDeleteMessage(sessionId, point.entryId);
      await onRewound?.();
      onToast?.("已删除该消息");
    } catch (e) {
      onToast?.(`删除失败：${friendlyError(e)}`);
    }
  });

  // 继续生成 (G1-27): 回答被输出上限截断时，从断点接着写。
  const handleContinue = useStableCallback(async () => {
    if (!sessionId || streaming) return;
    try {
      await agentContinue(sessionId);
    } catch (e) {
      onToast?.(`继续生成失败：${friendlyError(e)}`);
    }
  });

  const handleFork = useStableCallback(async () => {
    if (!sessionId) return;
    try {
      onForked?.(await agentForkSession(sessionId));
      onToast?.("已复制为新任务");
    } catch (e) {
      onToast?.(`复制失败：${friendlyError(e)}`);
    }
  });

  // ---- 工作台 (right panel): artifacts / files / changes ----
  const { panelOpen, setPanelOpen, benchFocus, artifacts, artifactsVersion, refreshArtifacts, showBench, handleOpenArtifacts, revertTurn } = useWorkbenchPanel({ sessionId, streaming, toast });
  const openBrowser = useCallback(() => showBench({ kind: "browser" }), [showBench]);
  // 对标 Codex / Lumos：模型第一次真正用到浏览器时，自动把右侧浏览器舱推到眼前。
  // 每个会话只自动打开一次；用户手动关掉后不再抢焦点（保留 topbar 的地球入口）。
  const usedBrowser = useMemo(
    () => messages.some((message) => (message.parts ?? []).some(
      (part) => part.kind === "tool_call" && (part.toolCall.kind === "ob_browser_use" || part.toolCall.title === "ob_browser_use"),
    )),
    [messages],
  );
  const autoBrowserFor = useRef<string | null>(null);
  useEffect(() => {
    if (!sessionId || !usedBrowser || autoBrowserFor.current === sessionId) return;
    autoBrowserFor.current = sessionId;
    if (!panelOpen) showBench({ kind: "browser" });
  }, [sessionId, usedBrowser, panelOpen, showBench]);
  useEffect(() => { setFindOpen(false); }, [sessionId]);
  /**
   * Before regenerating / editing from message `index`: if later turns changed
   * files, offer to put them back too (checked by default, §9-D7).
   * Returns false when the user cancelled.
   */
  const maybeRevertAfter = async (index: number, title: string): Promise<boolean> => {
    if (!sessionId || index < 0) return true;
    const ids = messages.slice(index).flatMap((m) => m.parts).flatMap((p) => (p.kind === "tool_call" ? [p.toolCall.toolCallId] : []));
    const files = filesTouchedBy(artifacts, ids);
    if (!files.length) return true;
    const choice = await appConfirmWithOption({
      title,
      message: "之后的回答修改过文件。",
      confirmLabel: "继续",
      checkbox: { label: `同时还原这之后的文件改动（${files.length} 个文件）`, checked: true },
    });
    if (!choice.ok) return false;
    if (choice.checked) await revertToolCalls(sessionId, ids, { onToast: toast, onChanged: refreshArtifacts });
    return true;
  };
  // ---- 做一做 / 想一想 / 问一问 (§5.3, D6): the host keeps and restores it per branch (pii W0.5) ----
  const sessionMode = useSessionMode(sessionId, toast);
  const mode = sessionMode.mode;
  const changeMode = useStableCallback(sessionMode.changeMode);
  // Slash commands (/compact, /skill:…) are interpreted by the app, never wrapped.
  const sendWithMode = useStableCallback((text: string, attachments?: { path: string }[], ai2uiAction?: Ai2uiAction) =>
    onSend(ai2uiAction || text.trimStart().startsWith("/") ? text : withModeInstruction(text, mode), attachments, ai2uiAction));
  const lastUser = useMemo(() => messages.findLast((m) => m.role === "user"), [messages]);
  const lastUserId = lastUser?.id ?? "";
  const [planDismissed, setPlanDismissed] = useState("");
  const planReady = !streaming && !error && mode === "plan" && lastUser?.meta?.mode === "plan" && lastNodeIsTurn && planDismissed !== lastUserId;
  const runPlan = useStableCallback(async () => {
    await changeMode("craft");
    await onSend("按上面的计划执行。");
  });

  const relPath = useCallback((path: string) => (cwd && path.startsWith(cwd) ? path.slice(cwd.length).replace(/^[\\/]/, "") : path), [cwd]);
  const { artifactsApi, handleAddToChat } = useArtifactActions({ sessionId, artifacts, showBench, revertTurn, putInComposer, relPath, toast });
  // 选中文字 → 让 Buddy 改这段 / 批注: 改这段 quotes into the composer; 批注 goes to the tray (pii W1.9).
  const handleAskEdit = useStableCallback((path: string, selected: string, mode: "edit" | "comment") => askEdit({ sessionId, relPath, draft: () => (sessionId ? useSessionsStore.getState().drafts[sessionId] ?? "" : ""), putInComposer, addAnnotation: (sid, rel, text) => useAnnotationStore.getState().add(sid, rel, text) }, path, selected, mode));

  const markdownConfig = useChatMarkdownConfig({
    cwd, sessionId, toast, insertComposerBlock, codeAutoPreview, streaming,
    sendAction: (action) => void sendWithMode(ai2uiActionSummary(action), undefined, action),
  });

  // ---- scrolling: follow new content only while the reader is at the bottom ----
  const scrollRef = useRef<HTMLDivElement>(null);
  // G1-22 正文划词：选中回答里的文字后在浮层里问这段 / 引用 / 复制。
  // G1-31 快速问答：把选中的片段交给一次性会话，不占用当前对话的上下文。
  const [quickQaQuote, setQuickQaQuote] = useState<string | null>(null);
  const answerPick = useAnswerSelection({
    root: scrollRef,
    insertBlock: insertComposerBlock,
    source: activeEntry?.title ? `「${activeEntry.title}」` : "当前回答",
    onCopied: toast,
    onQuickQa: setQuickQaQuote,
  });
  const spacerRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  /** A prompt was just sent: keep it at the top while its reply fills the view. */
  const anchorRef = useRef(false);
  /** Ignore scroll events caused by our own smooth scroll. */
  const autoScrollUntil = useRef(0);
  /**
   * The reader just clicked inside the transcript (expanding a tool row, a
   * preview's code view…): the growth that follows is theirs, so keep what they
   * clicked where it is instead of following the bottom (20261128-ui §7.6).
   */
  const userLayoutUntil = useRef(0);
  const userAnchor = useRef<{ el: Element; top: number } | null>(null);
  /** Undo any shift of what the reader clicked (scroll follow, spacer refit). */
  const holdUserAnchor = useCallback(() => {
    const el = scrollRef.current;
    const anchor = userAnchor.current;
    if (!el || !anchor || !anchor.el.isConnected) return;
    const delta = anchor.el.getBoundingClientRect().top - anchor.top;
    if (Math.abs(delta) >= 0.5) el.scrollTop += delta;
  }, []);
  const [showJump, setShowJump] = useState(false);
  // "N 条新内容" on the jump button: paragraphs / steps that arrived while scrolled up (U3.7).
  // Counted only over the tail since the button appeared, so long sessions stay cheap.
  const seenRef = useRef({ index: 0, blocks: 0, chars: 0 });
  useEffect(() => {
    if (showJump) return;
    const index = Math.max(0, messages.length - 1);
    seenRef.current = { index, blocks: messages[index] ? blocksOf(messages[index]) : 0, chars: messages[index] ? charsOf(messages[index]) : 0 };
  }, [showJump, messages]);
  const { unseen, grew } = useMemo(() => {
    if (!showJump) return { unseen: 0, grew: false };
    const { index, blocks, chars } = seenRef.current;
    const tail = messages.slice(index);
    return {
      unseen: Math.max(0, tail.reduce((n, m) => n + blocksOf(m), 0) - blocks),
      // The current block (a long code block or table) grew without a new paragraph.
      grew: tail.length > 1 || tail.reduce((n, m) => n + charsOf(m), 0) > chars,
    };
  }, [showJump, messages]);
  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el || performance.now() < autoScrollUntil.current) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD;
    stickRef.current = atBottom;
    setShowJump(!atBottom);
  }, []);
  /**
   * Grok-style anchoring: pad the end of the transcript so that "scrolled to the
   * bottom" puts the newest prompt at the top of the view. The reply grows into
   * the padding (nothing moves); once it outgrows the view the usual
   * follow-the-bottom behaviour takes over.
   */
  const fitSpacer = useCallback(() => {
    const el = scrollRef.current;
    const spacer = spacerRef.current;
    if (!el || !spacer) return;
    // Nothing anchored and no padding left: skip the layout reads entirely.
    if (!anchorRef.current && (spacer.style.height === "" || spacer.style.height === "0px")) return;
    let height = 0;
    const prompts = el.querySelectorAll<HTMLElement>('[data-role="user"]');
    const prompt = prompts[prompts.length - 1];
    if (anchorRef.current && prompt) {
      const box = el.getBoundingClientRect();
      const promptTop = prompt.getBoundingClientRect().top - box.top + el.scrollTop;
      const contentEnd = spacer.getBoundingClientRect().top - box.top + el.scrollTop;
      const tail = el.scrollHeight - contentEnd - spacer.offsetHeight;
      height = Math.max(0, Math.round(el.clientHeight - (contentEnd - promptTop) - tail - ANCHOR_GAP));
      // The reply outgrew the view: normal follow-the-bottom from here on.
      if (height === 0) anchorRef.current = false;
    }
    if (spacer.style.height !== `${height}px`) spacer.style.height = `${height}px`;
  }, []);
  /** 提问历史: bring one prompt into view and flash it. */
  const [pendingJump, setPendingJump] = useState<string | null>(null);
  const jumpToMessage = useCallback((messageId: string) => {
    const root = scrollRef.current;
    if (!root) return;
    const target = [...root.querySelectorAll<HTMLElement>("[data-msg-ids]")].find((el) => (el.dataset.msgIds ?? "").split(" ").includes(messageId));
    if (!target) {
      // Not mounted yet (older than the render window): mount it, then jump.
      const index = nodesRef.current.findIndex((n) => nodeIds(n).includes(messageId));
      if (index >= 0) { setWin((w) => ({ ...w, start: Math.min(w.start, Math.max(0, index - 2)) })); setPendingJump(messageId); }
      return;
    }
    stickRef.current = false;
    target.scrollIntoView?.({ block: "center", behavior: "smooth" });
    target.classList.remove("msg-wrap--flash");
    void target.offsetWidth;
    target.classList.add("msg-wrap--flash");
    window.setTimeout(() => target.classList.remove("msg-wrap--flash"), 1600);
  }, []);
  useLayoutEffect(() => {
    if (!pendingJump) return;
    setPendingJump(null);
    jumpToMessage(pendingJump);
  }, [pendingJump, start, jumpToMessage]);
  // 任务概览 (top bar, pii W3.3): open an artifact / the artifact list, or jump to a turn.
  useEffect(() => onTaskOverview((t) => (t.messageId ? jumpToMessage(t.messageId) : showBench(t.path ? { kind: "file", path: t.path } : { kind: "list" }))), [jumpToMessage, showBench]);
  /** Images in answers open large; ←/→ steps through the ones in the same turn (U3.6). */
  const onImageClick = useCallback((e: React.MouseEvent) => {
    const img = e.target instanceof HTMLImageElement ? e.target : null;
    if (!img || !img.closest(".markdown-body") || img.closest("a")) return;
    const scope = img.closest("[data-msg-ids]") ?? img.parentElement;
    const all = [...(scope?.querySelectorAll<HTMLImageElement>(".markdown-body img") ?? [img])];
    openLightbox(all.map((x) => ({ src: x.currentSrc || x.src, alt: x.alt })), Math.max(0, all.indexOf(img)));
  }, []);
  /** Mount `count` more older nodes, keeping what is on screen where it is. */
  const prependFrom = useRef<number | null>(null);
  const loadEarlier = useCallback(() => {
    const el = scrollRef.current;
    if (el) prependFrom.current = el.scrollHeight - el.scrollTop;
    setWin((w) => ({ ...w, start: Math.max(0, w.start - RENDER_WINDOW) }));
  }, []);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const fromBottom = prependFrom.current;
    prependFrom.current = null;
    if (el && fromBottom !== null) el.scrollTop = el.scrollHeight - fromBottom;
  }, [start]);
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = scrollRef.current;
    const sentinel = moreRef.current;
    if (!root || !sentinel || start === 0 || typeof IntersectionObserver === "undefined") return;
    // Re-created per window so a sentinel that stays in range keeps loading.
    const observer = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) loadEarlier(); }, { root, rootMargin: "800px 0px 0px 0px" });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [start, loadEarlier]);
  const jumpToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    if (smooth && typeof el.scrollTo === "function") el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    else el.scrollTop = el.scrollHeight;
    stickRef.current = true;
    setShowJump(false);
  }, []);
  // A new prompt from the user glides to the top of the view; its reply streams in below.
  const pendingCount = messages.filter((m) => m.meta?.pending).length;
  const lastPending = useRef(0);
  useLayoutEffect(() => {
    const grew = pendingCount > lastPending.current;
    lastPending.current = pendingCount;
    if (!grew) return;
    anchorRef.current = true;
    fitSpacer();
    autoScrollUntil.current = performance.now() + 450;
    jumpToBottom(true);
  }, [pendingCount, fitSpacer, jumpToBottom]);
  useEffect(() => {
    anchorRef.current = false;
    fitSpacer();
    stickRef.current = true;
    jumpToBottom();
  }, [sessionId, fitSpacer, jumpToBottom]);
  useLayoutEffect(() => {
    fitSpacer();
    if (performance.now() < userLayoutUntil.current) holdUserAnchor();
    else if (stickRef.current && performance.now() >= autoScrollUntil.current) jumpToBottom();
  }, [messages, error, retry, compacting, fitSpacer, jumpToBottom, holdUserAnchor]);
  // Content can grow after render (markdown, images): refit and keep following while stuck.
  useEffect(() => {
    const el = scrollRef.current;
    const inner = el?.firstElementChild;
    if (!el || !inner || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      fitSpacer();
      if (performance.now() < userLayoutUntil.current) {
        holdUserAnchor();
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD;
        stickRef.current = atBottom;
        setShowJump(!atBottom);
        return;
      }
      if (stickRef.current && performance.now() >= autoScrollUntil.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(inner);
    observer.observe(el);
    return () => observer.disconnect();
  }, [fitSpacer, holdUserAnchor]);

  // ---- in-conversation search (Ctrl/Cmd+F) ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (matchShortcut(e, "find") && messages.length > 0) {
        e.preventDefault();
        setFindOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [messages.length]);
  useEffect(() => {
    if (!findCurrent) return;
    const index = nodesRef.current.findIndex((n) => nodeIds(n).includes(findCurrent));
    if (index >= 0 && index < start) { setWin((w) => ({ ...w, start: Math.max(0, index - 2) })); return; }
    const node = scrollRef.current?.querySelector(`[data-msg-ids~="${findCurrent}"]`);
    node?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [findCurrent, start]);

  return (
    <div className={"chatview" + (panelOpen ? " chatview--with-panel" : "")}>
      <ChatChrome
        toolbarSlot={toolbarSlot}
        cwd={cwd}
        homeCwd={homeCwd}
        findOpen={findOpen}
        onToggleFind={() => setFindOpen((v) => !v)}
        messages={messages}
        title={activeEntry?.title}
        sessionId={sessionId}
        onToast={onToast}
        panelOpen={panelOpen}
        onTogglePanel={() => (panelOpen ? setPanelOpen(false) : handleOpenArtifacts())}
        onOpenBrowser={openBrowser}
        artifactCount={artifacts.length}
        onJumpToMessage={jumpToMessage}
        onCloseFind={() => { setFindOpen(false); setFindHits([]); setFindCurrent(null); }}
        onHitsChange={setFindHits}
        onActiveChange={setFindCurrent}
      />
      <div className="chatview__main">
        <div className="chatview__scroll" ref={scrollRef} onScroll={onScroll} onClick={onImageClick} onClickCapture={(e) => {
          userLayoutUntil.current = performance.now() + 1000;
          // Anchor on the control itself: its inner icon/label may be re-rendered by the click.
          const hit = e.target instanceof Element ? e.target : null;
          const target = hit?.closest("button, [role=button], [role=tab], a, summary") ?? hit;
          userAnchor.current = target ? { el: target, top: target.getBoundingClientRect().top } : null;
        }}>
          <ArtifactsContext.Provider value={artifactsApi}>
          <div className="chatview__inner">
            {handoffFrom && <HandoffBanner from={handoffFrom} onOpen={onOpenSession} />}
            {start > 0 && (
              <div ref={moreRef} className="chatview__more">
                <button type="button" className="chatview__more-btn" onClick={loadEarlier}>显示更早的对话（还有 {start} 条）</button>
              </div>
            )}
            <ChatTranscript
              nodes={nodes}
              start={start}
              lastTurnIndex={lastTurnIndex}
              lastNodeIsTurn={lastNodeIsTurn}
              streaming={streaming}
              sessionId={sessionId}
              cwd={cwd}
              markdownConfig={markdownConfig}
              retry={retry}
              compacting={compacting}
              turnStartedAt={turnStartedAt}
              error={error}
              models={models}
              findOpen={findOpen}
              findHits={findHits}
              findCurrent={findCurrent}
              toast={toast}
              putInComposer={putInComposer}
              sendWithMode={sendWithMode}
              onAi2uiAction={!streaming ? (action) => void sendWithMode(ai2uiActionSummary(action), undefined, action) : undefined}
              onAskFix={putInComposer}
              quoteTurnAnswer={quoteTurnAnswer}
              spacerRef={spacerRef}
              onEditFrom={handleEditFrom}
              onRewindFrom={handleRewindFrom}
              onDeleteFrom={handleDeleteFrom}
              onRetry={handleRetry}
              onCompact={handleCompact}
              onContinue={handleContinue}
              onFork={handleFork}
            />
          </div>
          </ArtifactsContext.Provider>
        </div>
        <ChatFooter
          streaming={streaming}
          showJump={showJump}
          unseen={unseen}
          grew={grew}
          jumpToBottom={jumpToBottom}
          extensionUi={extensionUi}
          sessionId={sessionId}
          putInComposer={putInComposer}
          sendWithMode={sendWithMode}
          mode={mode}
          changeMode={changeMode}
          onCancel={onCancel}
          modelId={modelId}
          models={models}
          onModelChange={onModelChange}
          cwd={cwd}
          workspaces={workspaces}
          onSelectWorkspace={onSelectWorkspace}
          onToast={onToast}
          draft={draft}
          setDraft={setDraft}
          resendText={resendText}
          resendNonce={resendNonce}
          onSelectMode={onSelectMode}
          onSelectExpert={onSelectExpert}
          onNavigateConnectors={onNavigateConnectors}
          activeEntry={activeEntry}
          messagesCount={messages.length}
          lastUserText={lastUserText}
          planReady={planReady}
          runPlan={runPlan}
          setPlanDismissed={setPlanDismissed}
          lastUserId={lastUserId}
        />
      </div>

      <ChatOverlays
        panelOpen={panelOpen}
        sessionId={sessionId}
        cwd={cwd}
        artifacts={artifacts}
        artifactsVersion={artifactsVersion}
        benchFocus={benchFocus}
        modelId={modelId}
        onClosePanel={() => setPanelOpen(false)}
        onRefreshArtifacts={refreshArtifacts}
        onAddToChat={handleAddToChat}
        onAskEdit={handleAskEdit}
        onToast={toast}
        answerPick={answerPick}
        quickQaQuote={quickQaQuote}
        onCloseQuickQa={() => setQuickQaQuote(null)}
      />
    </div>
  );
}
