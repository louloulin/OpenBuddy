import { Bot, Brain, Cpu, FlaskConical, Gauge, HardDrive, HelpCircle, Info, Keyboard, Mail, MessagesSquare, MonitorSmartphone, Palette, Settings2, Shield, SlidersHorizontal, Smartphone, Sparkles } from "@/shared/icons/lucide";
import {
  GlobeIcon, LibraryIcon, MoreMenuImaKnowledgeIcon, MoreMenuInspirationIcon, MoreMenuTencentDocsIcon, MoreMenuTencentLexiangIcon, MyFilesIconV2,
  WbAssistantNavIcon, WbAutomationNavIcon, WbExpertNavIcon, WbProjectNavIcon,
} from "@openbuddy/ui/icon/icons/index";
import type { AgentEntry } from "@openbuddy/protocol/dto";
import type { ModelOption } from "../../features/models/ModelSelector";
import type { ProjectMeta } from "../../features/projects/state/projects-store";
import { createElement, lazy, Suspense, type ComponentType } from "react";
import { ExpertsHub } from "./ExpertsHub";
import { CAPABILITY_FEATURES } from "./capability-features";
import type { FeatureEntry } from "./registry";

/**
 * B0-6 性能预算：路由页与设置分区按需加载，各自成 chunk，不进入口 JS。
 * 包一层 Suspense，调用方（PlaceholderPage / SettingsPanel）不必感知懒加载。
 */
function lazyPanel<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
  const Lazy = lazy(async () => ({ default: await load() })) as unknown as ComponentType<P>;
  return (props: P) => <Suspense fallback={null}>{createElement(Lazy, props)}</Suspense>;
}
const LocalAssistantView = lazyPanel(() => import("../../features/assistant/LocalAssistantView").then((m) => m.LocalAssistantView));
const ProjectsPanel = lazyPanel(() => import("../../features/projects/ProjectsPanel").then((m) => m.ProjectsPanel));
const AutomationPanel = lazyPanel(() => import("../../features/automation/AutomationPanel").then((m) => m.AutomationPanel));
const ResourcesPanel = lazyPanel(() => import("../../features/library/ResourcesPanel").then((m) => m.ResourcesPanel));
const InspirationPanel = lazyPanel(() => import("../../features/library/InspirationPanel").then((m) => m.InspirationPanel));
const MyFilesPanel = lazyPanel(() => import("../../features/library/MyFilesPanel").then((m) => m.MyFilesPanel));
const AppsPanel = lazyPanel(() => import("../../features/apps/AppsPanel").then((m) => m.AppsPanel));
// 20261206 KB-6：Obsidian 式知识库工作区（用户自选目录为唯一真相源）。
const KnowledgeWorkspace = lazyPanel(() => import("../../features/library/KnowledgeWorkspace").then((m) => m.KnowledgeWorkspace));
const BrowserActivityPanel = lazyPanel(() => import("../../features/workbench/BrowserActivityPanel").then((m) => m.BrowserActivityPanel));
const CloudStoragePanel = lazyPanel(() => import("../../features/library/CloudStoragePanel").then((m) => m.CloudStoragePanel));
const DiscoverPanel = lazyPanel(() => import("../../features/experts/DiscoverPanel").then((m) => m.DiscoverPanel));
// 20261201-kb：一级「发现」= 内嵌在线知识库（对齐 lumos 的 KnowledgeBase）。
const EmbeddedKnowledgeBase = lazyPanel(() => import("../../features/knowledge-base/EmbeddedKnowledgeBase").then((m) => m.EmbeddedKnowledgeBase));
const BrowserPreview = lazyPanel(() => import("../../features/workbench/BrowserPreview").then((m) => m.BrowserPreview));
const UsageQuotaPanel = lazyPanel(() => import("../../features/settings/UsageQuotaPanel").then((m) => m.UsageQuotaPanel));
const NotifyChannelsPanel = lazyPanel(() => import("../../features/settings/NotifyChannelsPanel").then((m) => m.NotifyChannelsPanel));
const PolicySettingsPanel = lazyPanel(() => import("../../features/settings/PolicySettingsPanel").then((m) => m.PolicySettingsPanel));
const ModelsSettingsPanel = lazyPanel(() => import("../../features/settings/models/ModelsSettingsPanel").then((m) => m.ModelsSettingsPanel));
// 20261130-buddy B3-5：进化中心 + 设置 · 记忆与进化
const EvolutionCenter = lazyPanel(() => import("../../features/evolution/index").then((m) => m.EvolutionCenter));
const EvolutionSettingsPanel = lazyPanel(() => import("../../features/evolution/index").then((m) => m.EvolutionSettingsPanel));
const openEvolutionSettings = () => window.dispatchEvent(new CustomEvent("openbuddy:open-settings", { detail: { section: "evolution" } }));
const PluginsTab = lazyPanel(() => import("../../features/experts/plugins/PluginsTab").then((m) => m.PluginsTab));
const sections = () => import("../../features/settings/SettingsSections");
const AboutSettingsPanel = lazyPanel(() => sections().then((m) => m.AboutSettingsPanel));
const AgentMailSettingsPanel = lazyPanel(() => sections().then((m) => m.AgentMailSettingsPanel));
const AgentSettingsPanel = lazyPanel(() => sections().then((m) => m.AgentSettingsPanel));
const AssistantSettingsPanel = lazyPanel(() => sections().then((m) => m.AssistantSettingsPanel));
const DataSettingsPanel = lazyPanel(() => sections().then((m) => m.DataSettingsPanel));
const GeneralPreferencesPanel = lazyPanel(() => sections().then((m) => m.GeneralPreferencesPanel));
const HelpSettingsPanel = lazyPanel(() => sections().then((m) => m.HelpSettingsPanel));
const MemorySettingsPanel = lazyPanel(() => sections().then((m) => m.MemorySettingsPanel));
const MobileAccessPanel = lazyPanel(() => sections().then((m) => m.MobileAccessPanel));
const PersonalizeSettingsPanel = lazyPanel(() => sections().then((m) => m.PersonalizeSettingsPanel));
const SecuritySettingsPanel = lazyPanel(() => sections().then((m) => m.SecuritySettingsPanel));
const ShortcutsSettingsPanel = lazyPanel(() => sections().then((m) => m.ShortcutsSettingsPanel));
const ConversationFlowPanel = lazyPanel(() => sections().then((m) => m.ConversationFlowPanel));
// 资源监控 (20261202-buddy C5-11): 本机内存 / 负载 / 磁盘只读快照。
const ResourceMonitorPanel = lazyPanel(() => import("../../features/settings/sections/ResourceMonitorPanel").then((m) => m.ResourceMonitorPanel));
const LaboratoryPanel = lazyPanel(() => import("../../features/settings/sections/LaboratoryPanel").then((m) => m.LaboratoryPanel));
// 设备连接 (20261202-buddy C5-8): 本机 + 手机 + 浏览器 / 桌面操控状态。
const DeviceConnectionsPanel = lazyPanel(() => import("../../features/settings/sections/DeviceConnectionsPanel").then((m) => m.DeviceConnectionsPanel));

/** What PlaceholderPage hands to a feature's route (everything the App wires into panels). */
export interface FeatureRouteProps {
  onPlaceholder?: (label: string) => void;
  /** Navigate to another view (e.g. 自动化 → 管理连接器 → 专家·技能·连接器). */
  onNavigate?: (label: string) => void;
  onGoHome?: () => void;
  onStartWithExpert?: (agent: AgentEntry, meta?: { expertId?: string; source?: string }) => void;
  onToast?: (message: string) => void;
  cwd?: string;
  onSelectWorkspace?: (cwd: string) => void;
  /** Open a saved session by id (自动化 运行记录 → 打开对应会话, pii W4.3). */
  onOpenSession?: (sessionId: string, cwd?: string) => void;
  sessionId?: string;
  onLaunch?: (prompt: string, agent?: AgentEntry) => void;
  onSend?: (text: string, attachments?: { path: string }[]) => void | Promise<void>;
  streaming?: boolean;
  apiReady?: boolean;
  onOpenSettings?: () => void;
  modelId?: string;
  models?: ModelOption[];
  onModelChange?: (id: string) => void | Promise<void>;
  onStartProject?: (project: ProjectMeta) => void;
  onStartProjectConversation?: (projectId: string, message: string) => void;
  /** 应用场景 → 填进首页输入框（应用页不直接依赖会话 store）。 */
  onPickPrompt?: (prompt: string) => void;
}

const panel = (node: React.ReactNode) => <div className="placeholder-page placeholder-page--panel">{node}</div>;
/** 全宽工作区容器（KB-6 三栏布局不受 860px 阅读列限制）。 */
const workbench = (node: React.ReactNode) => <div className="kbw-page">{node}</div>;

/**
 * Every entry point of the app (pii W0.2). `requires` names host commands as the renderer
 * calls them, so entries light up as soon as their module lands:
 * 我的专家 → agents_list · 专家中心 → experts_load · 连接器目录 → connectors_load ·
 * 技能目录 → skills_catalog_load · 自动化 → automations_snapshot · 资料库 / 记忆 → memory_list ·
 * 全文搜索 → session_search · 计划面板 → event agent://plan.
 */
export const FEATURES: FeatureEntry<FeatureRouteProps>[] = [
  // ---- primary sidebar (WorkBuddy order: 专家·技能·连接器 / 自动化 / 资料库 / 项目) ----
  {
    id: "experts-hub",
    nav: { label: "专家·技能·连接器", slot: "primary", order: 10, icon: WbExpertNavIcon },
    // "技能与 MCP" was its own sidebar entry; it is now the 技能 / 连接器 / 扩展 tabs here (U7.6).
    route: { view: "专家·技能·连接器", aliases: ["技能与 MCP"], render: (p) => <ExpertsHub cwd={p.cwd} sessionId={p.sessionId} onGoHome={p.onGoHome} onToast={p.onToast} /> },
    requires: ["skills_list", "mcp_config_read", "agent_extensions_list"],
  },
  // 我的专家 / 专家中心 / 技能目录 / 连接器目录 (tabs of the hub), 全文搜索, 计划面板.
  ...CAPABILITY_FEATURES,
  {
    id: "automation",
    nav: { label: "自动化", slot: "primary", order: 20, icon: WbAutomationNavIcon },
    route: {
      view: "自动化",
      render: (p) => <AutomationPanel onToast={p.onToast} onNavigate={p.onNavigate} onOpenSession={p.onOpenSession} />,
    },
    requires: ["automations_snapshot"],
  },
  {
    id: "library",
    nav: { label: "资料库", slot: "primary", order: 30, icon: LibraryIcon },
    route: { view: "资料库", aliases: ["更多"], render: (p) => <ResourcesPanel cwd={p.cwd} onToast={p.onToast} initialTab="library" /> },
    requires: ["memory_list"],
  },
  {
    id: "projects",
    nav: { label: "项目", slot: "primary", order: 40, icon: WbProjectNavIcon },
    route: { view: "项目", render: (p) => <ProjectsPanel cwd={p.cwd} onSelectWorkspace={p.onSelectWorkspace} onToast={p.onToast} onStartProject={p.onStartProject} onStartProjectConversation={p.onStartProjectConversation} /> },
    requires: ["agent_new_session"],
  },
  {
    id: "assistant",
    nav: { label: "助理", slot: "primary", order: 50, icon: WbAssistantNavIcon },
    route: { view: "助理", render: (p) => <LocalAssistantView onSend={p.onSend ?? (() => {})} streaming={p.streaming ?? false} apiReady={p.apiReady ?? true} onOpenSettings={p.onOpenSettings} onPlaceholder={p.onPlaceholder} modelId={p.modelId} models={p.models} onModelChange={p.onModelChange} /> },
    requires: [],
    offline: "常驻助理入口暂未开放；可在插件页用「数字助理」模板创建。",
  },
  {
    // 20261201-kb：一级「发现」= 内嵌在线知识库（对齐 lumos 的 KnowledgeBase）。
    id: "kb-discover",
    nav: { label: "发现", slot: "primary", order: 60, icon: MoreMenuImaKnowledgeIcon },
    route: { view: "发现", render: () => <EmbeddedKnowledgeBase /> },
    // 纯 iframe，不依赖宿主命令；宿主能力仍在加载时也可打开。
    requires: [],
  },
  // ---- 更多 menu ----
  {
    id: "apps",
    nav: { label: "应用", slot: "more", order: 5, icon: MyFilesIconV2 },
    route: { view: "应用", render: (p) => <AppsPanel cwd={p.cwd} onPickPrompt={p.onPickPrompt} onToast={p.onToast} /> },
    requires: [],
  },
  {
    id: "my-files",
    nav: { label: "我的文件", slot: "more", order: 10, icon: MyFilesIconV2 },
    route: { view: "我的文件", render: (p) => <MyFilesPanel cwd={p.cwd} onToast={p.onToast} /> },
    requires: ["list_dir", "open_path"],
  },
  // The old 更多 menu's two toast-only enterprise items (W0.3: no entry may only show a toast). Kept
  // declared, never rendered (plan D8: disabled, not deleted).
  {
    id: "tencent-docs",
    nav: { label: "腾讯文档", slot: "more", order: 15, icon: MoreMenuTencentDocsIcon },
    requires: [],
    offline: "企业版功能，需要腾讯内网环境。",
  },
  {
    id: "lexiang-kb",
    nav: { label: "乐享知识库", slot: "more", order: 25, icon: MoreMenuTencentLexiangIcon },
    requires: [],
    offline: "企业版功能，需要腾讯内网环境。",
  },
  {
    id: "knowledge-base",
    nav: { label: "本地知识库", slot: "more", order: 20, icon: MoreMenuImaKnowledgeIcon },
    // Opening an entry used to only show a toast; local entries carry their file path.
    route: {
      view: "本地知识库",
      // KB-6：主视图换成 Obsidian 式工作区（文件树 / 编辑器 / 反链）。
      // 旧的跨源搜索面板仍从「资料库 → 知识」进入，这里不再重复承载。
      render: (p) => workbench(<KnowledgeWorkspace onToast={p.onToast} modelId={p.modelId} />),
    },
    requires: ["list_dir"],
  },
  {
    // 20261206 UI-2：浏览器执行历史时间线（真实数据来自桌面宿主，非桌面端不显示入口）。
    id: "browser-activity",
    nav: { label: "浏览器活动", slot: "more", order: 26, icon: GlobeIcon },
    route: { view: "浏览器活动", render: (p) => panel(<BrowserActivityPanel onToast={p.onToast} />) },
    requires: ["browser_use_status", "browser_use_history", "browser_use_mirror"],
  },
  {
    id: "usage",
    nav: { label: "用量统计", slot: "more", order: 30, icon: MoreMenuInspirationIcon },
    route: { view: "用量统计", render: () => panel(<UsageQuotaPanel />) },
    requires: [],
  },
  {
    // 20261130-buddy B3-5：WorkBuddy 放在头像菜单；本仓库没有头像菜单，先放「更多」。
    id: "evolution",
    nav: { label: "进化中心", slot: "more", order: 35, icon: MoreMenuInspirationIcon },
    route: { view: "进化中心", render: (p) => panel(<EvolutionCenter onToast={p.onToast} onOpenSettings={openEvolutionSettings} />) },
    requires: ["evolution_signals_list"],
  },
  {
    id: "notify-channels",
    nav: { label: "通知渠道", slot: "more", order: 40, icon: MoreMenuInspirationIcon },
    route: { view: "通知渠道", render: (p) => panel(<NotifyChannelsPanel onToast={p.onToast} />) },
    // W4.6: the channels live in the host (settings + sending), so the entry needs its commands.
    requires: ["notify_channels_list"],
  },
  {
    id: "browser-preview",
    nav: { label: "网页预览", slot: "more", order: 50, icon: MoreMenuInspirationIcon },
    route: { view: "网页预览", render: () => panel(<BrowserPreview url="" />) },
    requires: ["open_url"],
    offline: "需要从产物或链接打开；暂不提供空白预览。",
  },
  {
    id: "inspiration",
    nav: { label: "灵感", slot: "more", order: 60, icon: MoreMenuInspirationIcon },
    route: { view: "灵感", render: (p) => <InspirationPanel cwd={p.cwd} onToast={p.onToast} onLaunch={p.onLaunch ? (prompt: string) => p.onLaunch!(prompt) : undefined} /> },
    // pii W2.8: static scene cards (no model call), so the entry no longer needs a host command.
    requires: [],
  },
  {
    id: "policy",
    nav: { label: "策略设置", slot: "more", order: 70, icon: MoreMenuInspirationIcon },
    route: { view: "策略设置", render: (p) => panel(<PolicySettingsPanel onToast={p.onToast} />) },
    requires: [],
    // Kept online until W6 folds the rules into the security centre: the panel itself says
    // "本地策略预览，尚未强制执行", and the existing Electron UI check walks this entry.
  },
  {
    id: "cloud-storage",
    nav: { label: "云存储", slot: "more", order: 80, icon: MoreMenuInspirationIcon },
    route: { view: "云存储", render: (p) => panel(<CloudStoragePanel onToast={p.onToast} />) },
    requires: [],
    offline: "云存储暂未开放，产物与记忆仍保存在本机。",
  },
  // ---- views without a nav item ----
  {
    id: "discover",
    // 20261130-buddy B4-4：场景启动器。20261201-kb 起「发现」改指内嵌知识库，这里改名为「场景」。
    nav: { label: "场景", slot: "more", order: 34, icon: MoreMenuInspirationIcon },
    route: { view: "场景", render: (p) => <DiscoverPanel sessionId={p.sessionId} onLaunch={p.onLaunch} onToast={p.onToast} /> },
    requires: ["agents_list", "mcp_list", "skills_list"],
  },
  {
    id: "plugins-market",
    route: { view: "插件·市场", render: (p) => <PluginsTab pills={null} sessionId={p.sessionId} onToast={p.onToast} /> },
    requires: ["plugins_list", "marketplace_list"],
  },
  // ---- settings sections (20261116-pii W6.3: 通用 → 模型 → 助手/智能体 → 安全 → 个性化 → 记忆 → 输入/邮箱 → 数据 → 帮助 → 关于) ----
  // 账户管理已下线（D8）：账户密钥统一在 模型 · 提供商里配置。
  { id: "settings-general", settingsSections: [{ id: "general", label: "通用", icon: SlidersHorizontal, order: 10, render: () => <GeneralPreferencesPanel /> }], requires: [] },
  { id: "settings-model", settingsSections: [{ id: "model", label: "模型", icon: Cpu, order: 20, render: (p) => <ModelsSettingsPanel onModelsChanged={p.onModelsChanged} /> }], requires: ["providers_list"] },
  { id: "settings-assistant", settingsSections: [{ id: "assistant", label: "助理设置", icon: Bot, order: 30, render: () => <AssistantSettingsPanel /> }], requires: ["agents_defaults_get"] },
  // pii W0.4: 智能体 = persisted Pi settings (settings_agent_*); its old sub-agent / web-search block stays switched off inside the panel.
  { id: "settings-agent", settingsSections: [{ id: "agent-settings", label: "智能体", icon: Settings2, order: 40, render: () => <AgentSettingsPanel /> }], requires: ["settings_agent_get", "settings_agent_set"] },
  // 资源监控 (20261202-buddy C5-11): 宿主提供 host_stats 才出现；浏览器预览不亮。
  { id: "settings-resource-monitor", settingsSections: [{ id: "resource-monitor", label: "资源监控", icon: Gauge, order: 45, render: () => <ResourceMonitorPanel /> }], requires: ["host_stats"] },
  // 实验室 (20261202-buddy C5-11): 本机实验开关，默认值与正式功能不同，可回滚。
  { id: "settings-laboratory", settingsSections: [{ id: "laboratory", label: "实验室", icon: FlaskConical, order: 47, render: () => <LaboratoryPanel /> }], requires: [] },
  { id: "settings-security", settingsSections: [{ id: "security", label: "安全中心", icon: Shield, order: 50, render: () => <SecuritySettingsPanel /> }], requires: ["permission_list"] },
  { id: "settings-personalize", settingsSections: [{ id: "personalize", label: "个性化", icon: Palette, order: 60, render: () => <PersonalizeSettingsPanel /> }], requires: [] },
  { id: "settings-memory", settingsSections: [{ id: "memory", label: "记忆", icon: Brain, order: 70, render: () => <MemorySettingsPanel /> }], requires: ["memory_list", "memory_rewrite"] },
  { id: "settings-evolution", settingsSections: [{ id: "evolution", label: "记忆与进化", icon: Sparkles, order: 72, render: () => <EvolutionSettingsPanel /> }], requires: ["memory_profile_get", "memory_profile_save"] },
  { id: "settings-shortcuts", settingsSections: [{ id: "shortcuts", label: "快捷键", icon: Keyboard, order: 80, render: () => <ShortcutsSettingsPanel /> }], requires: [] },
  { id: "settings-conversation", settingsSections: [{ id: "conversation", label: "对话流", icon: MessagesSquare, order: 82, render: () => <ConversationFlowPanel /> }], requires: [] },
  { id: "settings-agent-mail", settingsSections: [{ id: "agent-mail", label: "智能体邮箱", icon: Mail, order: 85, render: () => <AgentMailSettingsPanel /> }], requires: ["notification_list"] },
  { id: "settings-data", settingsSections: [{ id: "data", label: "数据管理", icon: HardDrive, order: 90, render: () => <DataSettingsPanel /> }], requires: [] },
  // 手机接入 (20261115-mobile §4.4): 桌面宿主提供 mobile_pair_* 才出现；浏览器预览不亮。
  { id: "settings-mobile", settingsSections: [{ id: "mobile", label: "手机接入", icon: Smartphone, order: 92, render: () => <MobileAccessPanel /> }], requires: ["mobile_pair_start"] },
  // 设备连接 (20261202-buddy C5-8): 只在能读到本机信息时出现；手机卡按 mobile 能力单独显示。
  { id: "settings-device-connections", settingsSections: [{ id: "device-connections", label: "设备连接", icon: MonitorSmartphone, order: 93, render: () => <DeviceConnectionsPanel /> }], requires: ["host_stats"] },
  { id: "settings-help", settingsSections: [{ id: "help", label: "帮助与反馈", icon: HelpCircle, order: 95, render: () => <HelpSettingsPanel /> }], requires: [] },
  { id: "settings-about", settingsSections: [{ id: "about", label: "关于", icon: Info, order: 100, render: () => <AboutSettingsPanel /> }], requires: [] },
];

/**
 * The labels App.tsx used to block with a toast (`App.tsx:415`, "暂未在 Electron MVP 开放").
 * Kept for reference (plan D8); the registry's `requires` / `offline` now decide.
 */
export const LEGACY_BLOCKED_VIEWS = ["助理", "专家·技能·连接器", "自动化", "资料库", "灵感", "云存储"] as const;

export const featureById = (id: string) => FEATURES.find((entry) => entry.id === id);
