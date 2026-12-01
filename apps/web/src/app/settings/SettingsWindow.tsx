import { Suspense } from "react";
import { ThemeProvider } from "@openbuddy/ui/ThemeProvider";
import { SettingsPanel } from "../../features/settings/SettingsPanel";
import { useCapabilitySnapshot } from "../state/capabilities-store";
import { useFeatureNav } from "../routing/use-feature-nav";

/**
 * B0-3 设置独立窗口（20261130-buddy §8.3，主进程 `#/settings` 900×680）。
 *
 * 复用同一个 renderer 与 `SettingsPanel`：设置里的改动（字号、对话流、个性化）
 * 可以边看主窗口的对话边试。分区通过 `#/settings?section=personalize` 深链。
 */
export function SettingsWindow() {
  const { status } = useCapabilitySnapshot();
  const { sections } = useFeatureNav();
  const hash = window.location.hash;
  const query = hash.includes("?") ? new URLSearchParams(hash.slice(hash.indexOf("?") + 1)) : null;
  const initialSection = query?.get("section") ?? undefined;

  if (status === "idle" || status === "loading") {
    return (
      <ThemeProvider>
        <div className="settings-window-loading" role="status">正在加载设置…</div>
      </ThemeProvider>
    );
  }

  return (
    <ThemeProvider>
      <Suspense fallback={<div className="settings-window-loading" role="status">正在加载设置…</div>}>
        <SettingsPanel
          // 宿主不可用（浏览器预览）时退回内置分区，仍能调主题 / 字号 / 个性化。
          sections={status === "ready" ? sections : undefined}
          open
          variant="window"
          initialSection={initialSection}
          onClose={() => window.close()}
          onModelsChanged={() => { /* 独立窗口：主窗口下次打开模型列表时会重新读取 */ }}
        />
      </Suspense>
    </ThemeProvider>
  );
}
