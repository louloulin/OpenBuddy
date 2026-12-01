// Chat launchers for the app shell: expert pick, Discover wizard, project entry and
// in-project conversation. Extracted from App.tsx (B0-5) so the shell stays within budget.
// All stores are module singletons; the few shell-local values arrive via deps.
import type { MutableRefObject } from "react";
import { agentSend } from "@openbuddy/client/agent-client";
import type { AgentEntry } from "@openbuddy/protocol/dto";
import { friendlyError } from "@openbuddy/chat-core/error-format";
import { useProjectsStore, type ProjectMeta } from "../features/projects/state/projects-store";
import { useSessionStore } from "../features/chat/state/session-store";
import { useSessionsStore } from "../features/sessions/state/sessions-store";
import { selectExpert } from "./expert-session";
import { deriveTitle, extractMarkdownBody } from "./session-helpers";

interface LauncherDeps {
  currentSessionId: string | null | undefined;
  placeholderView: string | null;
  currentModelId: string | undefined;
  cwdRef: MutableRefObject<string>;
  createSession: (cwd: string, key?: string) => Promise<string>;
  handleGoHome: () => void;
  showToast: (message: string) => void;
  setPlaceholderView: (view: string | null) => void;
}

export function useAppLaunchers({ currentSessionId, placeholderView, currentModelId, cwdRef, createSession, handleGoHome, showToast, setPlaceholderView }: LauncherDeps) {
  const sessionStore = useSessionStore;
  const sessionsStore = useSessionsStore;
  // An expert picked from the + menu: an open task switches to it now; on the home page it becomes
  // the pending expert, bound when the new task is sent (the user types the message first).
  const handleStartWithExpert = (agent: AgentEntry) => {
    const sessionId = !placeholderView ? currentSessionId ?? undefined : undefined;
    void selectExpert(agent, sessionId).then((message) => { if (message) showToast(message); });
    if (!sessionId) handleGoHome();
  };

  // Discover launcher: open a new session and send the wizard's prompt. If an
  // agent is chosen, prepend its full persona as a preamble (same pattern as
  // handleStartWithExpert). Closes the placeholder view so the chat shows.
  const handleLaunchDiscover = async (prompt: string, agent?: AgentEntry) => {
    setPlaceholderView(null);
    try {
      const cwd = cwdRef.current;
      const sessionId = await createSession(cwd, currentModelId);
      sessionsStore.getState().setCurrent(sessionId);
      sessionsStore.getState().upsert({
        sessionId,
        title: agent ? agent.name : deriveTitle(prompt),
        cwd,
        status: "working",
      });
      sessionStore.getState().setSession(sessionId);
      let body: string;
      if (agent) {
        const promptBody = agent.raw
          ? extractMarkdownBody(agent.raw)
          : agent.description ?? "";
        body = [
          `【角色设定 — ${agent.name}】`,
          `从现在开始，你将以下述专家身份进行本次对话。请严格遵循角色定义。`,
          ``,
          promptBody,
          ``,
          `---`,
          `用户的第一个问题：`,
          ``,
          prompt,
        ].join("\n");
      } else {
        body = prompt;
      }
      sessionStore.getState().pushUser(body);
      sessionStore.getState().startStreaming();
      await agentSend(sessionId, body);
    } catch (e) {
      sessionStore.getState().setError(friendlyError(e));
      const sid = sessionStore.getState().sessionId;
      if (sid) sessionsStore.getState().upsert({ sessionId: sid, status: "failed" });
      showToast(`启动失败：${String(e).replace(/^Error:\s*/, "")}`);
    }
  };

  // 进入本地项目：把种子会话瞄到项目关联目录（使其归入对应空间节点），
  // 新建会话并注入项目说明作为种子消息。
  const handleStartProject = async (project: ProjectMeta) => {
    try {
      if (project.cwd) {
        cwdRef.current = project.cwd;
      }
      setPlaceholderView(null);
      const cwd = cwdRef.current;
      const sessionId = await createSession(cwd, currentModelId);
      sessionsStore.getState().setCurrent(sessionId);
      sessionsStore.getState().upsert({ sessionId, title: project.name, cwd, status: "working" });
      sessionStore.getState().setSession(sessionId);
      // Register the session as a project conversation.
      useProjectsStore.getState().addConversation(project.id, {
        sessionId,
        title: project.name,
        createdAt: new Date().toISOString(),
      });
      const seed = project.instructions?.trim()
        ? project.instructions
        : `你好，我们开始「${project.name}」项目吧。`;
      sessionStore.getState().pushUser(seed);
      sessionStore.getState().startStreaming();
      await agentSend(sessionId, seed);
    } catch (e) {
      sessionStore.getState().setError(friendlyError(e));
      const sid = sessionStore.getState().sessionId;
      if (sid) sessionsStore.getState().upsert({ sessionId: sid, status: "failed" });
      showToast(`启动项目失败：${String(e).replace(/^Error:\s*/, "")}`);
    }
  };

  // 在项目中新建对话（从侧栏 + 按钮或项目详情页 Composer 触发）。
  const handleStartProjectConversation = async (projectId: string, message?: string) => {
    const project = useProjectsStore.getState().projects.find((p) => p.id === projectId);
    if (!project) return;
    try {
      const cwd = project.cwd || cwdRef.current;
      const sessionId = await createSession(cwd, currentModelId);

      const title = message ? deriveTitle(message) : `${project.name} 对话`;

      // Register conversation in the project.
      useProjectsStore.getState().addConversation(projectId, {
        sessionId,
        title,
        createdAt: new Date().toISOString(),
      });

      // Navigate to chat view.
      setPlaceholderView(null);
      sessionsStore.getState().setCurrent(sessionId);
      sessionsStore.getState().upsert({ sessionId, title, cwd, status: message ? "working" : "pending" });
      sessionStore.getState().setSession(sessionId);

      if (message) {
        // For the first conversation in a project, prepend project instructions
        const isFirst = project.conversations.length === 0;
        const hasInstructions = !!project.instructions?.trim();
        const prompt = isFirst && hasInstructions
          ? `[项目「${project.name}」背景与规范]\n${project.instructions!.trim()}\n\n[用户消息]\n${message}`
          : message;
        sessionStore.getState().pushUser(message);
        sessionStore.getState().startStreaming();
        await agentSend(sessionId, prompt);
      }
    } catch (e) {
      sessionStore.getState().setError(friendlyError(e));
      const sid = sessionStore.getState().sessionId;
      if (sid) sessionsStore.getState().upsert({ sessionId: sid, status: "failed" });
      showToast(`创建项目对话失败：${String(e).replace(/^Error:\s*/, "")}`);
    }
  };

  return { handleStartWithExpert, handleLaunchDiscover, handleStartProject, handleStartProjectConversation };
}
