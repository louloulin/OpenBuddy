import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Info,
  Mail,
  Keyboard,
  Cpu,
  Bot,
  Palette,
  Shield,
  HelpCircle,
  SlidersHorizontal,
  Smartphone,
  FolderOpen,
  Blocks,
  Search,
  X,
  type LucideIcon,
} from "@/shared/icons/lucide";
import { useFocusTrap } from "@/shared/ui/use-focus-trap";
import { ModelsSettingsPanel } from "./models/ModelsSettingsPanel";
// §12 性能：画廊（含示例 fixture 与渲染器）按需加载，不进入主设置包。
const Ai2uiGallery = lazy(() => import("../ai2ui").then((m) => ({ default: m.Ai2uiGallery })));
import {
  AboutSettingsPanel,
  AgentMailSettingsPanel,
  AgentSettingsPanel,
  AssistantSettingsPanel,
  DataSettingsPanel,
  GeneralPreferencesPanel,
  DefaultOpenPanel,
  HelpSettingsPanel,
  MemorySettingsPanel,
  PersonalizeSettingsPanel,
  SecuritySettingsPanel,
  MobileAccessPanel,
  ShortcutsSettingsPanel,
} from "./SettingsSections";
import { useLocale } from "../../shared/i18n";
import "./settings-panel.css";



type SectionId =
  | "about"
  | "agent-mail"
  | "general"
  | "default-open"
  | "agent-settings"
  | "shortcuts"
  | "memory"
  | "model"
  | "assistant"
  | "personalize"
  | "data"
  | "security"
  | "mobile"
  | "help";

interface NavItem {
  id: SectionId;
  label: string;
  icon: LucideIcon;
}

/** A section supplied by the app's FeatureRegistry (pii W0.2): only the ones the host can serve. */
export interface SettingsSection {
  id: string;
  label: string;
  icon: LucideIcon;
  render: (props: { onModelsChanged?: () => void }) => ReactNode;
  /** Navigation group; defaults to a per-id mapping below. */
  group?: SettingsGroup;
  /** Extra search terms (Chinese + English). */
  keywords?: string[];
}

type SettingsGroup = "settings" | "feature" | "data" | "about" | "developer";
const GROUP_ORDER: SettingsGroup[] = ["settings", "feature", "data", "about", "developer"];
const GROUP_FALLBACK: Record<SettingsGroup, string> = {
  // 分组名不能再叫「设置」：它是导航顶部的窗口标题，重复后分组标签等于没说。
  settings: "常用",
  feature: "功能",
  data: "数据与安全",
  about: "关于",
  developer: "开发者",
};
/** Mirrors WorkBuddy's grouped settings nav; also supplies search keywords. */
const SECTION_META: Record<string, { group: SettingsGroup; keywords: string[] }> = {
  general: { group: "settings", keywords: ["主题", "语言", "字号", "发送", "托盘", "快速输入", "theme", "language", "font"] },
  model: { group: "feature", keywords: ["模型", "服务商", "api key", "本地模型", "model", "provider"] },
  assistant: { group: "feature", keywords: ["助理", "默认", "assistant"] },
  "agent-settings": { group: "feature", keywords: ["智能体", "思考", "工具", "agent"] },
  security: { group: "data", keywords: ["安全", "权限", "受保护", "路径", "security", "permission"] },
  personalize: { group: "feature", keywords: ["个性化", "风格", "personalization"] },
  memory: { group: "feature", keywords: ["记忆", "资料库", "memory"] },
  shortcuts: { group: "settings", keywords: ["快捷键", "shortcut", "keyboard"] },
  conversation: { group: "feature", keywords: ["对话流", "工具展示", "简洁", "详细", "conversation", "tool display"] },
  "agent-mail": { group: "feature", keywords: ["邮箱", "通知", "mail", "notification"] },
  data: { group: "data", keywords: ["数据", "导入", "导出", "备份", "data", "export", "backup"] },
  "resource-monitor": { group: "data", keywords: ["资源", "内存", "cpu", "磁盘", "监控", "性能", "memory", "disk", "performance"] },
  laboratory: { group: "feature", keywords: ["实验室", "实验", "开关", "预览", "laboratory", "experiment"] },
  "device-connections": { group: "data", keywords: ["设备", "连接", "手机", "浏览器", "扩展", "device", "browser", "phone"] },
  mobile: { group: "data", keywords: ["手机", "配对", "设备", "mobile", "pairing"] },
  help: { group: "about", keywords: ["帮助", "反馈", "日志", "help", "feedback", "logs"] },
  about: { group: "about", keywords: ["关于", "版本", "更新", "about", "version", "update"] },
  "ai2ui-gallery": { group: "developer", keywords: ["开发者", "画廊", "组件", "gallery", "ai2ui", "surface", "preview"] },
};

const NAV: NavItem[] = [
  { id: "general", label: "通用", icon: SlidersHorizontal },
  { id: "default-open", label: "默认打开方式", icon: FolderOpen },
  { id: "agent-mail", label: "智能体邮箱", icon: Mail },
  { id: "shortcuts", label: "快捷键", icon: Keyboard },
  { id: "model", label: "模型", icon: Cpu },
  { id: "agent-settings", label: "智能体", icon: SlidersHorizontal },
  { id: "assistant", label: "助理设置", icon: Bot },
  { id: "personalize", label: "个性化", icon: Palette },
  { id: "security", label: "安全中心", icon: Shield },
  { id: "mobile", label: "手机接入", icon: Smartphone },
  { id: "help", label: "帮助与反馈", icon: HelpCircle },
  { id: "about", label: "关于", icon: Info },
];

/** §8 M2-8 开发者画廊：始终追加在设置分区末尾（本地渲染，无需宿主能力）。 */
const GALLERY_SECTION: SettingsSection = {
  id: "ai2ui-gallery",
  label: "AI2UI 画廊",
  icon: Blocks,
  group: "developer",
  keywords: ["开发者", "画廊", "组件", "gallery", "ai2ui", "surface"],
  render: () => <GallerySlot />,
};

function GallerySlot() {
  return (
    <Suspense
      fallback={
        <div className="settings-placeholder">
          <p className="settings-placeholder__desc">正在加载 AI2UI 画廊…</p>
        </div>
      }
    >
      <Ai2uiGallery />
    </Suspense>
  );
}

export function SettingsPanel({
  open,
  onClose,
  onModelsChanged,
  initialSection,
  sections,
  variant = "overlay",
}: {
  /** Registry sections; without them the built-in list below is used (standalone / legacy). */
  sections?: SettingsSection[];
  open: boolean;
  onClose: () => void;
  /** Section to show when opened (defaults to 模型). */
  initialSection?: string;
  /** Called after a provider is saved/deleted so the app can refresh its
   *  model picker without a restart. */
  onModelsChanged?: () => void;
  /**
   * `overlay`：主窗口里的遮罩（浏览器预览 / 无独立窗口能力的宿主）。
   * `window`：B0-3 独立设置窗口（#/settings），铺满窗口，关闭即关闭该窗口。
   */
  variant?: "overlay" | "window";
}) {
  const [active, setActive] = useState<string>("model");
  const [query, setQuery] = useState("");
  const modalRef = useRef<HTMLDivElement>(null);
  const windowMode = variant === "window";
  useFocusTrap(modalRef, open && !windowMode);
  const { tOptional } = useLocale();
  const labelOf = (id: string, fallback: string) => tOptional(`settings.nav.${id}`) ?? fallback;
  const nav = [...(sections ?? NAV), GALLERY_SECTION];
  const items = nav.map((item) => {
    const meta = SECTION_META[item.id];
    const section = item as SettingsSection;
    return {
      id: item.id,
      label: labelOf(item.id, item.label),
      icon: item.icon,
      group: section.group ?? meta?.group ?? ("settings" as SettingsGroup),
      keywords: [...(section.keywords ?? []), ...(meta?.keywords ?? [])],
    };
  });
  const q = query.trim().toLowerCase();
  const visible = q
    ? items.filter((item) => [item.label, item.id, ...item.keywords].some((text) => text.toLowerCase().includes(q)))
    : items;
  const ids = items.map((item) => item.id).join(" ");
  const groupLabel = (group: SettingsGroup) => tOptional(`settings.group.${group}`) ?? GROUP_FALLBACK[group];

  // Open at the requested section (deep link), defaulting to 模型 (or the first one served).
  useEffect(() => {
    if (!open) return;
    const has = (id?: string) => !!id && ids.split(" ").includes(id);
    setActive(has(initialSection) ? initialSection! : has("model") ? "model" : ids.split(" ")[0] ?? "model");
  }, [open, initialSection, ids]);

  // Deep links from inside a panel (e.g. 设备连接 → 手机接入) switch sections in place.
  useEffect(() => {
    const onSection = (event: Event) => {
      const id = (event as CustomEvent<{ section?: string }>).detail?.section;
      if (id && ids.split(" ").includes(id)) setActive(id);
    };
    window.addEventListener("openbuddy:settings-section", onSection);
    return () => window.removeEventListener("openbuddy:settings-section", onSection);
  }, [ids]);

  // 独立窗口里关闭就是关掉这个窗口；遮罩模式照旧回调 onClose。
  const closePanel = () => { if (windowMode) window.close(); else onClose(); };

  // Esc closes the dialog.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, windowMode, onClose]);

  if (!open) return null;

  const body = (
    <div
      className={windowMode ? "settings-window-root" : "settings-modal-overlay"}
      ref={windowMode ? undefined : modalRef}
      role={windowMode ? "main" : "dialog"}
      aria-modal={windowMode ? undefined : true}
      aria-label="设置"
      onClick={windowMode ? undefined : (e) => {
        // 仅当点击遮罩本身(而非弹窗内容)时关闭,与 WorkBuddy 一致。
        if (e.target === e.currentTarget) closePanel();
      }}
    >
      <div className={"settings-modal" + (windowMode ? " settings-modal--window" : "")}>
        <nav className="settings-modal__nav">
          <label className="settings-nav-search">
            <Search size={14} strokeWidth={1.75} aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={tOptional("settings.search.placeholder") ?? "搜索设置"}
              aria-label={tOptional("settings.search.placeholder") ?? "搜索设置"}
            />
          </label>
          {visible.length === 0 ? (
            <p className="settings-nav-empty">{tOptional("settings.search.empty") ?? "没有匹配的设置"}</p>
          ) : (
            GROUP_ORDER.map((group) => {
              const groupItems = visible.filter((item) => item.group === group);
              if (!groupItems.length) return null;
              return (
                <div key={group} className="settings-navigation__group">
                  <div className="settings-navigation__group-title">{groupLabel(group)}</div>
                  <ul className="settings-navigation">
                    {groupItems.map((item) => {
                      const Icon = item.icon;
                      return (
                        <li key={item.id}>
                          <button
                            className={
                              "settings-navigation__item" +
                              (active === item.id ? " settings-navigation__item--active" : "")
                            }
                            onClick={() => setActive(item.id)}
                            aria-current={active === item.id ? "page" : undefined}
                          >
                            <span className="settings-navigation__icon">
                              <Icon size={16} strokeWidth={1.75} />
                            </span>
                            <span className="settings-navigation__label">{item.label}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })
          )}
        </nav>

        <div className="settings-modal__content">
          <button
            className="settings-modal__close"
            onClick={closePanel}
            aria-label={windowMode ? "关闭设置窗口" : "关闭设置"}
            title="关闭 (Esc)"
          >
            <X size={16} strokeWidth={1.75} />
          </button>
          <div className="settings-modal__panel">
            {active === "ai2ui-gallery" ? (
              <GallerySlot />
            ) : sections ? (
              sections.find((section) => section.id === active)?.render({ onModelsChanged }) ?? null
            ) : active === "model" ? (
              <ModelsSettingsPanel onModelsChanged={onModelsChanged} />
            ) : active === "personalize" ? (
              <PersonalizeSettingsPanel />
            ) : active === "shortcuts" ? (
              <ShortcutsSettingsPanel />
            ) : active === "memory" ? (
              <MemorySettingsPanel />
            ) : active === "help" ? (
              <HelpSettingsPanel />
            ) : active === "mobile" ? (
              <MobileAccessPanel />
            ) : active === "security" ? (
              <SecuritySettingsPanel />
            ) : active === "default-open" ? (
              <DefaultOpenPanel />
            ) : active === "data" ? (
              <DataSettingsPanel />
            ) : active === "general" ? (
              <GeneralPreferencesPanel />
            ) : active === "about" ? (
              <AboutSettingsPanel />
            ) : active === "agent-settings" ? (
              <AgentSettingsPanel />
            ) : active === "assistant" ? (
              <AssistantSettingsPanel />
            ) : active === "agent-mail" ? (
              <AgentMailSettingsPanel />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
  return body;
}
