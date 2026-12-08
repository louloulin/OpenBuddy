import ReactDOM from "react-dom/client";
import { lazy, Suspense } from "react";
import App from "./App";
import { ErrorBoundary } from "./ErrorBoundary";
import "../../../../packages/ui/src/styles/global.css";
import "../styles/app.css";
import "../styles/automation-wb.css";
import "../styles/chat.css";
import "../styles/polish.css";
import "../styles/grok.css";
import "../styles/composer-wb-align.css";
import "../features/library/knowledge-workspace.css";
import "../features/library/knowledge-vault.css";
import "../features/library/knowledge-access.css";
import "../features/workbench/browser-activity.css";
import { MarkdownHostProvider } from "@openbuddy/markdown/host";
import { webMarkdownHost } from "../shared/markdown-host";
import { PairingGate } from "./h5/PairingGate";
import { installPairing, isBrowserHost, savedPairing } from "./h5/boot";
import { applyUiPreferences } from "../features/settings/preferences";
import { applyExperiments } from "./state/experiments-store";
import { applyLocale } from "../shared/i18n";
import { installTerminalBridge } from "../features/chat/state/terminal-bridge";
import { installWebVoiceProviders } from "../features/composer/voice-web";
import { QuickInput } from "./quick/QuickInput";
import { rememberArtifactRoute } from "@/shared/state/artifact-window-route";

/** B0-3/B0-6：设置窗口按需加载，设置面板不进入口 JS。 */
const SettingsWindow = lazy(() => import("./settings/SettingsWindow").then((m) => ({ default: m.SettingsWindow })));

applyUiPreferences();
applyExperiments();
applyLocale();
// Background sessions' command output is cached app-wide so the sidebar and
// task overview can read it without a feature dependency.
installTerminalBridge();
// Browser Web Speech as the default ASR/TTS provider; unsupported environments stay silent.
installWebVoiceProviders();

const container = document.getElementById("root")!;
/** 全局快速输入窗口 (W7.2): only the small composer, never the full app. */
const isQuickWindow = window.location.hash.startsWith("#/quick");
/** B0-3 设置独立窗口：只渲染设置页，不加载主界面的侧栏与会话。 */
const isSettingsWindow = window.location.hash.startsWith("#/settings");
// G3-3 产物独立窗口: remember `#/artifact/<sessionId>?path=…` before App mounts.
rememberArtifactRoute(window.location.hash);

/**
 * Boot order matters: the renderer's api calls run as soon as App mounts, so
 * the browser transport has to exist first. Electron takes the preload path
 * (nothing to install); a browser with a saved credential gets its transport
 * immediately; a browser without one sees the pairing gate.
 */
function renderApp() {
  const root = ReactDOM.createRoot(container);
  root.render(
    <MarkdownHostProvider host={webMarkdownHost}>
      <ErrorBoundary scope={isQuickWindow ? "quick-input" : isSettingsWindow ? "settings" : "app"}>
        {isQuickWindow ? (
          <QuickInput />
        ) : isSettingsWindow ? (
          <Suspense fallback={<div className="settings-window-loading" role="status">正在加载设置…</div>}>
            <SettingsWindow />
          </Suspense>
        ) : (
          <App />
        )}
      </ErrorBoundary>
    </MarkdownHostProvider>
  );
  return root;
}

if (!isBrowserHost()) {
  renderApp();
} else {
  const pairing = savedPairing();
  if (pairing) {
    installPairing(pairing);
    renderApp();
  } else {
    const root = ReactDOM.createRoot(container);
    root.render(
      <PairingGate
        onPaired={() => {
          root.unmount();
          renderApp();
        }}
      />
    );
  }
}
