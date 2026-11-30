import { useEffect, useMemo, useRef, useState } from "react";
import { Composer } from "../composer/Composer";
import { StartupSuggestions, STARTUP_SUGGESTION_LIMIT } from "./StartupSuggestions";
import "./home-empty.css";
import { useStatusStore } from "@/shared/state/status-store";
import type { ModelOption } from "../models/ModelSelector";
import type { WorkspaceInfo } from "@openbuddy/client/agent-client";
import type { AgentEntry, SessionSummary } from "@openbuddy/protocol/dto";
import { LightbulbIcon } from "@openbuddy/ui/icon/icons/index";
import { useLocale } from "../../shared/i18n";
import { useSessionsStore, HOME_DRAFT_KEY } from "@/features/sessions/state/sessions-store";
import { appsList, appsSetCurrent } from "@openbuddy/client/api/files";
import { useAppsStore } from "@/features/apps";
import { relativeTime } from "@/shared/lib/files/file-utils";
import { usePendingExpertStore } from "@/features/experts/state/pending-expert-store";
import { HOME_MODES, getMode, type HomeModeId } from "../../shared/content/scenes";

/** 首页「最近任务」最多展示的条数（§9.2：最近 3 个任务的一行入口）。 */
const RECENT_TASKS_LIMIT = 3;

/**
 * 首页 / 空会话（§9.2）：
 *  - 只保留：问候 + 居中输入卡 + 最多 4 张启动建议 + 最近 3 个任务入口（+ 未配置模型时的引导）。
 *  - 场景 tab 保留为轻量切换；能力分类/模板等入口收进输入卡的 `+` 菜单，不再首屏铺开。
 *  - 启动建议点击后把 prompt 填入输入框并聚焦，不直接发送（用户可改）。
 *  - 与 T6 共用同一个 Composer 组件，不复制。
 */
export function HomePage({
  onSend,
  streaming,
  apiReady,
  onOpenSettings,
  onPlaceholder,
  modelId,
  models,
  onModelChange,
  cwd,
  workspaces,
  onSelectWorkspace,
  onSelectMode,
  onSelectExpert,
  onNavigateConnectors,
  onNavigate,
  onOpenSession,
  onOpenSearch,
}: {
  onSend: (text: string, attachments?: { path: string }[]) => void | Promise<void>;
  streaming: boolean;
  apiReady: boolean;
  onOpenSettings: () => void;
  onPlaceholder: (label: string) => void;
  modelId?: string;
  models?: ModelOption[];
  onModelChange?: (id: string) => void | Promise<void>;
  cwd?: string;
  workspaces?: WorkspaceInfo[];
  onSelectWorkspace?: (cwd: string) => void;
  onSelectMode?: (modeId: HomeModeId) => void;
  onSelectExpert?: (agent: AgentEntry) => void;
  onNavigateConnectors?: (tab?: "experts" | "connectors") => void;
  /** 顶部导航（最近任务空态的「浏览应用」→ 应用页）。 */
  onNavigate?: (label: string) => void;
  /** Open an existing task from the 最近任务 list. */
  onOpenSession?: (sessionId: string, cwd?: string) => void;
  /** Open the full task search (「查看更多」). */
  onOpenSearch?: () => void;
}) {
  const { t, locale } = useLocale();
  const [modeId, setModeId] = useState<HomeModeId>("working");
  // 侧栏切换器选中的应用；变化时重算标题。
  const currentAppId = useAppsStore((s) => s.currentAppId);
  useEffect(() => { useStatusStore.getState().setScene(modeId); }, [modeId]);
  // 当前应用 (WorkBuddy 对齐)：标题显示「应用名 · 一句话定位」。
  const [currentApp, setCurrentApp] = useState<{ name: string; tagline: string } | null>(null);
  // U4：把当前应用同步给宿主，只在一个应用首次被选中时写一次（会话 system prompt 用）。
  const syncedAppRef = useRef<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      void (async () => {
        let apps: Awaited<ReturnType<typeof appsList>> = [];
        try {
          apps = (await appsList()) ?? [];
        } catch {
          return;
        }
        if (!alive) return;
        const real = (Array.isArray(apps) ? apps : []).filter((app) => app.kind !== "extension");
        // 优先用切换器选中的应用，否则退回第一个带 tagline 的真实应用（默认即 upup）。
        const chosen = real.find((app) => app.id === useAppsStore.getState().currentAppId);
        const primary = chosen ?? real.find((app) => app.kind === "app" && app.tagline) ?? real.find((app) => app.tagline);
        setCurrentApp(primary ? { name: primary.name, tagline: primary.tagline ?? "" } : null);
        if (primary && syncedAppRef.current !== primary.id) {
          syncedAppRef.current = primary.id;
          void Promise.resolve().then(() => appsSetCurrent(primary.id)).catch(() => {});
        }
      })();
    };
    load();
    // 在别处装完应用回到首页时，标题要能刷新出来。
    window.addEventListener("focus", load);
    return () => { alive = false; window.removeEventListener("focus", load); };
  }, [currentAppId]);

  // WorkBuddy-style first-run guide: only shown before a model is connected.
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  // 首页草稿(哨兵 key):用户离开首页再回来,未发送的字还在。
  const homeDraft = useSessionsStore((s) => s.drafts[HOME_DRAFT_KEY] ?? "");
  const setDraft = useSessionsStore((s) => s.setDraft);

  // 最近任务 (WorkBuddy 首页的最近列表): 跨"独立任务"与"空间"取最近更新的会话。
  const independent = useSessionsStore((s) => s.independent);
  const workspaceSessions = useSessionsStore((s) => s.workspaceSessions);
  const recentSessions = useMemo(() => {
    const all = [...independent, ...Object.values(workspaceSessions).flat()];
    return all
      .filter((s: SessionSummary) => !s.archived)
      .sort((a: SessionSummary, b: SessionSummary) => Date.parse(b.updatedAt ?? "") - Date.parse(a.updatedAt ?? ""))
      .slice(0, RECENT_TASKS_LIMIT);
  }, [independent, workspaceSessions]);

  // Pending expert (set after "召唤" in the detail modal).
  const pendingExpert = usePendingExpertStore((s) => s.expert);
  const pendingHandledRef = useRef<string | null>(null);

  const mode = getMode(modeId);

  /** 写入 Composer 并聚焦(nonce 递增保证连续点同一内容也生效)。 */
  const fillComposer = (text: string) => {
    setExternalText(text);
    setExternalTextNonce((n) => n + 1);
  };

  // When a pending expert arrives with a quickPrompt, pre-fill the composer.
  useEffect(() => {
    if (!pendingExpert) { pendingHandledRef.current = null; return; } // summoning the same expert again re-fills
    if (pendingHandledRef.current === pendingExpert.expertId) return;
    pendingHandledRef.current = pendingExpert.expertId;
    if (pendingExpert.quickPrompt) {
      fillComposer(pendingExpert.quickPrompt);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingExpert]);

  // 受控填充 Composer 的内容 + nonce(点建议时写入 prompt)。
  const [externalText, setExternalText] = useState("");
  const [externalTextNonce, setExternalTextNonce] = useState(0);

  // 切换场景 tab：换建议列表并清空输入。
  const handleModeChange = (next: HomeModeId) => {
    setModeId(next);
    fillComposer("");
  };

  // 启动建议（§9.2）：取当前场景每个能力分类的首个模板，最多 4 条；点击填入输入框。
  const suggestions = mode.categories
    .slice(0, STARTUP_SUGGESTION_LIMIT)
    .map((cat) => ({
      id: cat.id,
      label: cat.label,
      title: cat.templates[0]?.title ?? cat.label,
      prompt: cat.templates[0]?.prompt ?? "",
      icon: cat.icon,
    }))
    .filter((item) => item.prompt !== "");

  const sceneCls = (id: HomeModeId) =>
    "home__scene" + (modeId === id ? " home__scene--active" : "");

  return (
    <div className="home">
      <div className="home__inner">
        <header className="home__header">
          {/* WorkBuddy 首页标题跟随当前应用；没有应用时退回品牌 + 场景副标题。 */}
          {!currentApp && <span className="home__brand">OpenBuddy</span>}
          <h1 className="home__title">{currentApp ? `${currentApp.name} · ${currentApp.tagline}` : mode.subtitle}</h1>
        </header>

        {!apiReady && !onboardingDismissed && (
          <section className="home__onboarding" aria-label="快速开始">
            <span className="home__onboarding-icon" aria-hidden="true"><LightbulbIcon size="md" /></span>
            <div className="home__onboarding-body">
              <strong className="home__onboarding-title">先连接模型，再开始第一个任务</strong>
              <p className="home__onboarding-desc">现在写入的内容会保留在输入框里；配置完成后即可直接发送。</p>
            </div>
            <div className="home__onboarding-actions">
              <button type="button" className="home__onboarding-action home__onboarding-action--primary" onClick={onOpenSettings}>配置模型</button>
              <button type="button" className="home__onboarding-action" onClick={() => setOnboardingDismissed(true)}>暂不配置</button>
            </div>
          </section>
        )}

        <div className="home__scenes" role="tablist" aria-label="场景">
          {HOME_MODES.map((m) => (
            <button
              key={m.id}
              role="tab"
              aria-selected={modeId === m.id}
              aria-label={m.label}
              className={sceneCls(m.id)}
              onClick={() => handleModeChange(m.id)}
            >
              <m.icon size={14} />
              <span>{m.label}</span>
            </button>
          ))}
        </div>

        <section className="home__composer-area">
          <Composer
            streaming={streaming}
            onSend={onSend}
            onCancel={() => {}}
            apiReady={apiReady}
            onOpenSettings={onOpenSettings}
            onPlaceholder={onPlaceholder}
            externalText={externalText}
            externalTextNonce={externalTextNonce}
            modelId={modelId}
            models={models}
            onModelChange={onModelChange}
            cwd={cwd}
            workspaces={workspaces}
            onSelectWorkspace={onSelectWorkspace}
            showMeta
            draft={homeDraft}
            draftKey={HOME_DRAFT_KEY}
            onDraftChange={(value) => setDraft(HOME_DRAFT_KEY, value)}
            onSelectMode={(id) => {
              setModeId(id);
              onSelectMode?.(id);
            }}
            onSelectExpert={onSelectExpert}
            onNavigateConnectors={onNavigateConnectors}
            activeExpertName={pendingExpert?.name}
            activeExpertAvatar={pendingExpert?.avatarLocal}
            onClearExpert={pendingExpert ? () => usePendingExpertStore.getState().clear() : undefined}
          />
          <StartupSuggestions suggestions={suggestions} onPick={fillComposer} />
        </section>

        <section className="home__recent" aria-label={t("home.recent")}>
          <div className="home__recent-head">
            <h2 className="home__recent-title">{t("home.recent")}</h2>
            {onOpenSearch && recentSessions.length > 0 && (
              <button type="button" className="home__recent-more" onClick={onOpenSearch}>
                {t("home.viewAll")}
              </button>
            )}
          </div>
          {recentSessions.length === 0 ? (
            <div className="home__recent-empty">
              <span>还没有任务，输入一句话开始吧。</span>
              <button type="button" className="home__recent-empty-action" onClick={() => onNavigate?.("应用")}>
                浏览应用
              </button>
            </div>
          ) : (
            <ul className="home__recent-list">
              {recentSessions.map((session) => (
                <li key={session.sessionId} className="home__recent-item">
                  <button
                    type="button"
                    className="home__recent-item-btn"
                    onClick={() => onOpenSession?.(session.sessionId, session.cwd)}
                    title={session.title || t("home.untitledTask")}
                  >
                    <span className="home__recent-item-title">
                      {session.title || t("home.untitledTask")}
                    </span>
                    <span className="home__recent-item-meta">
                      {session.updatedAt && (
                        <span className="home__recent-item-time">{relativeTime(session.updatedAt, locale)}</span>
                      )}
                      {session.cwd && (
                        <span className="home__recent-item-space">{session.cwd.split(/[\\/]/).filter(Boolean).pop()}</span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <p className="home__disclaimer">{t("home.disclaimer")}</p>
      </div>
    </div>
  );
}
