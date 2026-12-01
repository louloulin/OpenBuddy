import { useEffect, useState } from "react";
import { pluginsUsageGet, type PluginUsage } from "@openbuddy/client/agent-client";
import { t } from "@/shared/i18n";
import { formatTime } from "./plugin-model";

const KIND_KEY: Record<string, string> = {
  skills: "pluginUsage.kindSkill",
  commands: "pluginUsage.kindCommand",
  mcp: "pluginUsage.kindMcp",
  hooks: "pluginUsage.kindHook",
};

/** 「使用」页签 (B1-13)：本机 `usage.json` 里这个插件的总次数与每个组成部分的次数。 */
export function PluginUsageTab({ pluginId }: { pluginId?: string }) {
  const [usage, setUsage] = useState<PluginUsage | null | undefined>(undefined);
  useEffect(() => {
    if (!pluginId) return void setUsage(null);
    let live = true;
    pluginsUsageGet(pluginId)
      .then((result) => live && setUsage(result.usage))
      .catch(() => live && setUsage(null));
    return () => void (live = false);
  }, [pluginId]);

  if (usage === undefined) return null;
  if (!usage || !usage.count) return <p className="pl-muted">{t("pluginUsage.empty")}</p>;
  const parts = Object.entries(usage.components).sort((a, b) => b[1].count - a[1].count);
  return (
    <>
      <p className="pl-usage-total">
        <span>{t("pluginUsage.total", { n: usage.count })}</span>
        <span className="pl-muted">{t("pluginUsage.last", { time: formatTime(usage.lastUsedAt) })}</span>
      </p>
      <ul className="pl-items">
        {parts.map(([key, counter]) => {
          const [kind, ...rest] = key.split("/");
          return (
            <li key={key} className="pl-item">
              <span className="pl-item-kind">{KIND_KEY[kind] ? t(KIND_KEY[kind]) : kind}</span>
              <span style={{ flex: 1 }}>{rest.join("/")}</span>
              <span>{t("pluginUsage.count", { n: counter.count })}</span>
              <span className="pl-muted">{formatTime(counter.lastUsedAt)}</span>
            </li>
          );
        })}
      </ul>
    </>
  );
}
