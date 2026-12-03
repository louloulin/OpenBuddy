import { useEffect, useMemo, useRef, useState } from "react";
import { Composer } from "../composer/Composer";
import { StartupSuggestions, STARTUP_SUGGESTION_LIMIT } from "./StartupSuggestions";
import { HomeScheduleCard } from "./HomeScheduleCard";
import { HomeResourceCard } from "./HomeResourceCard";
import "./home-empty.css";
import { useStatusStore } from "@/shared/state/status-store";
import type { ModelOption } from "../models/ModelSelector";
import type { WorkspaceInfo } from "@openbuddy/client/agent-client";
import type { AgentEntry, SessionSummary } from "@openbuddy/protocol/dto";
import { LightbulbIcon } from "@openbuddy/ui/icon/icons/index";
import { useLocale } from "../../shared/i18n";
import { useSessionsStore, HOME_DRAFT_KEY } from "@/features/sessions/state/sessions-store";
import { appsList, type AppEntry } from "@openbuddy/client/api/files";
import { useAppsStore } from "@/features/apps";
import { relativeTime } from "@/shared/lib/files/file-utils";
import { usePendingExpertStore } from "@/features/experts/state/pending-expert-store";
import { HOME_MODES, getMode, type HomeModeId } from "../../shared/content/scenes";
import { useSkillChipStore, type SkillChip } from "../composer/skill-chip-store";
import { useUiPrefs } from "@/app/state/ui-prefs-store";
import { useExperiments } from "@/app/state/experiments-store";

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
  // 当前应用 (WorkBuddy 对齐)：标题与场景行都跟随它。
  const [currentApp, setCurrentApp] = useState<AppEntry | null>(null);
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
        // 优先用切换器显式选中的应用；没选过时默认落到已安装的第三方应用（upup），
        // 最后才退回内置 OpenBuddy。否则首页永远停在「日常办公」。
        const chosen = real.find((app) => app.id === useAppsStore.getState().currentAppId);
        const primary =
          chosen ??
          real.find((app) => app.source !== "builtin" && app.kind === "app" && (app.sceneList?.length ?? 0) > 0) ??
          real.find((app) => app.source !== "builtin" && app.kind === "app" && app.tagline) ??
          real.find((app) => app.kind === "app" && app.tagline) ??
          real.find((app) => app.tagline);
        setCurrentApp(primary ?? null);
        if (primary && syncedAppRef.current !== primary.id) {
          syncedAppRef.current = primary.id;
          // 通过 store 同步，localStorage / 最近使用 / 宿主 system prompt 一起更新。
          useAppsStore.getState().setCurrentApp(primary.id);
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
  // 个性化 §8.4：首页任务推荐（启动建议卡）可按用户开关隐藏。
  const homeSuggestions = useUiPrefs((s) => s.homeSuggestions);
  // 实验室 (C5-11)：首页资源快照卡，默认关闭。
  const homeResource = useExperiments((s) => s.homeResource);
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

  // 当前应用自带场景 (UP-4)：第三方应用用它的场景行替换内置「日常办公 / 代码开发 / 设计创意」。
  // 内置 OpenBuddy 仍用静态三场景（它的 pi.app 只是通用兜底场景）。
  const appScenes = useMemo(
    () => (currentApp && currentApp.source !== "builtin" ? (currentApp.sceneList ?? []).filter((scene) => scene.prompt.trim()) : []),
    [currentApp],
  );
  const appGroups = useMemo(
    () => Array.from(new Set(appScenes.map((scene) => scene.group).filter((group): group is string => !!group))),
    [appScenes],
  );
  const [appGroup, setAppGroup] = useState<string | null>(null);
  // 手动切过的分组在换应用后失效时，退回该应用的第一组。
  const activeGroup = appGroup && appGroups.includes(appGroup) ? appGroup : appGroups[0] ?? null;

  /** 写入 Composer 并聚焦(nonce 递增保证连续点同一内容也生效)。 */
  const fillComposer = (text: string, selection?: readonly [number, number]) => {
    setExternalText(text);
    setExternalSelection(selection);
    setExternalTextNonce((n) => n + 1);
  };

  // 技能胶囊 (§7.2 入口 A)：专家/技能/插件页「用对话创建」后跳回首页，这里插入胶囊并把光标停在槽位。
  const pendingChip = useSkillChipStore((s) => s.pending);
  const [skillChip, setSkillChip] = useState<SkillChip | null>(null);
  useEffect(() => {
    const req = pendingChip && useSkillChipStore.getState().take();
    if (!req) return;
    setSkillChip({ skill: req.skill, label: req.label });
    fillComposer(req.text, req.selection);
    // 依赖数组有意只列出触发条件（不随其余闭包值重跑）
  }, [pendingChip]);

  // When a pending expert arrives with a quickPrompt, pre-fill the composer.
  useEffect(() => {
    if (!pendingExpert) { pendingHandledRef.current = null; return; } // summoning the same expert again re-fills
    if (pendingHandledRef.current === pendingExpert.expertId) return;
    pendingHandledRef.current = pendingExpert.expertId;
    if (pendingExpert.quickPrompt) {
      fillComposer(pendingExpert.quickPrompt);
    }
    // 依赖数组有意只列出触发条件（不随其余闭包值重跑）
  }, [pendingExpert]);

  // 受控填充 Composer 的内容 + nonce(点建议时写入 prompt)。
  const [externalText, setExternalText] = useState("");
  const [externalTextNonce, setExternalTextNonce] = useState(0);
  const [externalSelection, setExternalSelection] = useState<readonly [number, number] | undefined>(undefined);

  // 切换场景 tab：换建议列表并清空输入。
  const handleModeChange = (next: HomeModeId) => {
    setModeId(next);
    fillComposer("");
  };

  // 启动建议（§9.2）：应用自带场景时用它的场景卡；否则取当前场景每个能力分类的首个模板，最多 4 条。
  const suggestions = appScenes.length > 0
    ? appScenes
        .filter((scene) => !activeGroup || (scene.group ?? "") === activeGroup)
        .slice(0, STARTUP_SUGGESTION_LIMIT)
        .map((scene) => ({
          id: scene.id,
          label: scene.group ?? currentApp?.name ?? "场景",
          title: scene.name,
          prompt: scene.prompt,
        }))
    : mode.categories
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
          <h1 className="home__title">
            {currentApp ? [currentApp.name, currentApp.tagline].filter(Boolean).join(" · ") : mode.subtitle}
          </h1>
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

        {appScenes.length > 0 ? (
          appGroups.length > 0 && (
            <div className="home__scenes" role="tablist" aria-label="场景">
              {appGroups.map((group) => (
                <button
                  key={group}
                  role="tab"
                  aria-selected={activeGroup === group}
                  aria-label={group}
                  className={"home__scene" + (activeGroup === group ? " home__scene--active" : "")}
                  onClick={() => {
                    setAppGroup(group);
                    fillComposer("");
                  }}
                >
                  <span>{group}</span>
                </button>
              ))}
            </div>
          )
        ) : (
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
        )}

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
            externalSelection={externalSelection}
            skillChip={skillChip}
            onClearSkillChip={() => setSkillChip(null)}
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
          {homeSuggestions && <StartupSuggestions suggestions={suggestions} onPick={fillComposer} />}
        </section>

        <HomeScheduleCard onOpenAutomation={onNavigate ? () => onNavigate("自动化") : undefined} />

        {homeResource && <HomeResourceCard />}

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
