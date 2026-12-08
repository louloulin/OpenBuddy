import { AgentToolIcon } from "@openbuddy/ui/icon/icons/index";
import { useCapabilitySnapshot } from "../state/capabilities-store";
import { FEATURES, type FeatureRouteProps } from "./features";
import { isAvailable, missingFor, routeEntry, type FeatureEntry } from "./registry";
import type { CapabilitySnapshot } from "../state/capabilities-store";

interface PlaceholderPageProps extends FeatureRouteProps {
  /** The view to show: a FeatureRegistry route label (or a legacy alias such as 技能与 MCP). */
  label: string;
}

/**
 * Feature pages (助理 / 专家·技能·连接器 / 项目 / 自动化 / 资料库 / 更多 …), generated from the
 * FeatureRegistry (pii W0.2): the label picks a route, the route renders its panel. The former
 * per-label branches live on as the routes in features.tsx.
 *
 * 20261206 UI-4「诚实状态」：宿主不能服务时**说清楚为什么**，而不是一句笼统的「当前版本不提供」——
 * 离线入口给出登记在 `offline` 里的真实原因；缺命令时列出缺的宿主命令；读不到能力时说明是
 * 浏览器预览 / 旧宿主。入口本身仍由 `navItems` 过滤，不显示假入口。
 */
export function PlaceholderPage({ label, ...props }: PlaceholderPageProps) {
  const caps = useCapabilitySnapshot();
  const entry = routeEntry(FEATURES, label);
  if (entry?.route && isAvailable(entry, caps)) return <>{entry.route.render(props)}</>;
  const { title, hint } = unavailableReason(entry, caps);
  return (
    <div className="placeholder-page" role="region" aria-label={label}>
      <AgentToolIcon size="xl" color="var(--wb-text-tertiary)" />
      <h2 className="placeholder-page__title">{label}</h2>
      <p className="placeholder-page__desc">{title}</p>
      {hint && <p className="placeholder-page__hint">{hint}</p>}
    </div>
  );
}

/** 真实原因：离线登记 > 能力读取中 / 读取失败 > 缺命令 > 未知入口。 */
export function unavailableReason(
  entry: FeatureEntry<FeatureRouteProps> | undefined,
  caps: CapabilitySnapshot,
): { title: string; hint?: string } {
  if (!entry) return { title: "当前版本不提供这个功能" };
  if (entry.offline) return { title: entry.offline, hint: "该入口已下线，配置与文件仍然保留。" };
  if (caps.status === "loading") return { title: "正在读取宿主能力…" };
  if (caps.status === "unavailable") {
    return {
      title: "无法读取宿主能力",
      hint: "可能是在浏览器预览中打开，或宿主版本过旧。请改用桌面端应用并确认已升级到最新版本。",
    };
  }
  const missing = missingFor(entry, caps);
  if (missing.length > 0) {
    return {
      title: "宿主未提供这个功能所需的命令",
      hint: `缺少：${missing.join("、")}。请升级宿主，或改用支持这些能力的桌面端。`,
    };
  }
  return { title: "当前版本不提供这个功能" };
}
