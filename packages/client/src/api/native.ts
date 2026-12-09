// §5.3 `native` module (desktop only): export_text_file, clipboard_save_image, and thin
// invoke-based dialog wrappers so feature code never reaches the preload bridge directly.
import { invoke } from "../ipc";
import type { BrowserHistoryStep, BrowserMirrorFrame } from "@openbuddy/protocol/browser-use";
import type { ComputerHistoryStep } from "@openbuddy/protocol/computer-use";
import type {
  BrowserBackendState,
  BrowserBackendStatus,
  BrowserPolicy,
  BrowserProfileSummary,
} from "@openbuddy/protocol/browser-backend";

// Re-exported here so renderers can ask without importing the bridge module (R5).
export { hasPreloadBridge } from "../ipc";

// ---------- dialogs ----------

export interface FileFilter {
  name: string;
  extensions: string[];
}

/** Native open dialog; null when cancelled. Picked files are granted by the app. */
export const openFileDialog = (options: { title?: string; filters?: FileFilter[]; directory?: boolean } = {}) =>
  invoke<string | null>("dialog_open", options);

/** Native save dialog; null when cancelled. The chosen path is granted for export. */
export const saveFileDialog = (options: { title?: string; defaultPath?: string; filters?: FileFilter[] } = {}) =>
  invoke<string | null>("dialog_save", options);

// ---------- export ----------

/** Export text content to an absolute path chosen by the user via the save
 *  dialog (e.g. "导出会话为 Markdown"). Unlike write_text_file, this is NOT
 *  restricted to the workspace — the path comes from explicit user consent
 *  in the native save dialog. */
export async function exportTextFile(path: string, content: string): Promise<string> {
  return invoke<string>("export_text_file", { path, content });
}

/** Ask for a target and write text there (B3d local share); undefined when cancelled. */
export async function saveTextAs(defaultPath: string, text: string): Promise<string | undefined> {
  const target = await saveFileDialog({ title: "另存为", defaultPath });
  if (!target) return undefined;
  return exportTextFile(target, text);
}

/** Saves an image on the clipboard as a granted attachment; null when there is none. */
export const clipboardSaveImage = () => invoke<{ path: string; name: string; size: number } | null>("clipboard_save_image", {});

/** Copy plain text to the system clipboard (desktop bridge; no-op-throws in a browser preview). */
export const clipboardWriteText = (text: string) => invoke<void>("clipboard_write_text", { text });

// ---------- 设备连接 (20261202-buddy C5-8): paired phones ----------

export interface MobileDevice {
  id: string;
  name: string;
  platform: string;
  createdAt?: string;
  lastSeenAt?: string | null;
  revokedAt?: string | null;
}

export interface MobileDevicesAnswer {
  configured: boolean;
  gatewayUrl: string | null;
  devices: MobileDevice[];
}

/** Phones paired with this computer (read-only; the pairing flow lives in 手机接入). */
export const mobileDevicesList = () => invoke<MobileDevicesAnswer>("mobile_devices_list");

// ---------- tray (W4.4) ----------

/** 托盘常驻当前是否开启；浏览器里为 false。 */
export const trayGet = () => invoke<{ enabled: boolean }>("tray_get", {});

/** 开关托盘常驻；主进程写入 userData/tray.json，下次启动仍生效。 */
export const traySet = (enabled: boolean) => invoke<{ enabled: boolean }>("tray_set", { enabled });

// ---------- 电脑操控 (20261204-cu) ----------

export interface ComputerUseStatus {
  enabled: boolean;
  /** 原生运行时是否可用（组件存在且系统权限满足）。 */
  available: boolean;
  reason: string | null;
  message?: string;
  platform: string;
  screenRecordingDenied?: boolean;
  /** 已授权应用的规范化名称。 */
  grants: string[];
  busy: boolean;
}
export interface ComputerUseApp { name: string; bundleId: string; pid: number; running: boolean }

export const computerUseStatus = (sessionId?: string) =>
  invoke<ComputerUseStatus>("computer_use_status", sessionId ? { sessionId } : {});
export const computerUseSetEnabled = (enabled: boolean) => invoke<ComputerUseStatus>("computer_use_set_enabled", { enabled });
export const computerUseSetGrant = (app: string, granted: boolean) => invoke<ComputerUseStatus>("computer_use_set_grant", { app, granted });
export const computerUseListApps = () => invoke<ComputerUseApp[]>("computer_use_list_apps");
export const computerUseRequestAccess = () => invoke<{ launched: boolean; message?: string }>("computer_use_request_access");
export const computerUseStop = (sessionId?: string) =>
  invoke<{ stopped: boolean }>("computer_use_stop", sessionId ? { sessionId } : {});
/** 电脑操控执行历史（最新在前，每会话最多 100 条）；可按会话过滤，供右侧电脑舱使用。 */
export const computerUseHistory = (sessionId?: string) =>
  invoke<ComputerHistoryStep[]>("computer_use_history", sessionId ? { sessionId } : {});

// ---------- 浏览器操控 (20261206 BR-7) ----------

/** 浏览器扩展桥的状态。 */
export interface BrowserUseStatus {
  /** 用户是否在设置里打开了浏览器操控。 */
  enabled: boolean;
  /** 扩展当前是否连着（连着才有浏览器能力）。 */
  connected: boolean;
  extensionVersion?: string;
  /** 是否已在本机登记 native host。 */
  nativeHostInstalled: boolean;
  /** 登记的清单是否指向当前这个应用。 */
  nativeHostCurrent: boolean;
  nativeHostManifest: string;
  /** 扩展目录：用户在这里「加载已解压的扩展程序」。 */
  extensionDirectory: string;
  /** native host 垫片的实际位置（排障用）。 */
  shimPath: string;
  /** 当前被本会话接管的标签页数量。 */
  leasedTabs: number;
}

/** 传入会话时 `leasedTabs` 只统计该会话（右侧舱用）；不传为全局。 */
export const browserUseStatus = (sessionId?: string) =>
  invoke<BrowserUseStatus>("browser_use_status", sessionId ? { sessionId } : {});
export const browserUseSetEnabled = (enabled: boolean) => invoke<BrowserUseStatus>("browser_use_set_enabled", { enabled });
export const browserUseInstallHost = () => invoke<{ manifestFile: string; launcherFile: string }>("browser_use_install_host");
/** 传入会话时只停该会话的受控标签页；不传则停全部。 */
export const browserUseStop = (sessionId?: string) =>
  invoke<{ stopped: boolean }>("browser_use_stop", sessionId ? { sessionId } : {});
/** 浏览器执行历史（最新在前，最多 100 条）；可按会话过滤，供右侧浏览器舱使用。 */
export const browserUseHistory = (sessionId?: string) =>
  invoke<BrowserHistoryStep[]>("browser_use_history", sessionId ? { sessionId } : {});
/** 受控标签页的实时镜像（只读截图）；可指定会话与其内部某个受控标签页。 */
export const browserUseMirror = (sessionId?: string, tabId?: number) =>
  invoke<BrowserMirrorFrame>("browser_use_mirror", {
    ...(sessionId ? { sessionId } : {}),
    ...(tabId !== undefined ? { tabId } : {}),
  });

/** 站点授权与受控下载策略（20261206 BR-7）。 */
export interface BrowserGuardState {
  /** 只允许访问白名单里的站点。 */
  restrict: boolean;
  /** 已授权的站点 origin。 */
  sites: string[];
  /** 受控下载归到 OpenBuddy 下载目录。 */
  downloadsManaged: boolean;
}
export const browserUseSitesGet = () => invoke<BrowserGuardState>("browser_use_sites_get");
export const browserUseSetSiteRestriction = (enabled: boolean) =>
  invoke<BrowserGuardState>("browser_use_set_site_restriction", { enabled });
export const browserUseSiteGrant = (origin: string) => invoke<BrowserGuardState>("browser_use_site_grant", { origin });
export const browserUseSiteRevoke = (origin: string) => invoke<BrowserGuardState>("browser_use_site_revoke", { origin });
export const browserUseSetDownloadPolicy = (managed: boolean) =>
  invoke<BrowserGuardState>("browser_use_set_download_policy", { managed });

// ---------- 执行后端与受管 Chrome (20261207 BR-3 / BR-5) ----------

/** 后端状态 + 策略 + 档案列表；设置页所有事实都来自这里。 */
export const browserUseBackends = () => invoke<BrowserBackendState>("browser_use_backends");
/** 切换三档策略；返回切换后的状态。 */
export const browserUseSetPolicy = (policy: BrowserPolicy) =>
  invoke<BrowserBackendState>("browser_use_set_policy", { policy });
/** 已登记的受管 profile 摘要。 */
export const browserUseProfilesList = () => invoke<BrowserProfileSummary[]>("browser_use_profiles_list");
/** 新建 profile；省略名称时由宿主取默认名。 */
export const browserUseProfilesCreate = (name?: string) =>
  invoke<BrowserProfileSummary>("browser_use_profiles_create", name === undefined ? {} : { name });
export const browserUseProfilesRename = (id: string, name: string) =>
  invoke<BrowserProfileSummary>("browser_use_profiles_rename", { id, name });
export const browserUseProfilesDelete = (id: string) =>
  invoke<{ removed: boolean }>("browser_use_profiles_delete", { id });
/** 启动受管 Chrome；指定 profile 与是否无头。 */
export const browserUseManagedLaunch = (options: { profileId?: string; headless?: boolean } = {}) =>
  invoke<BrowserBackendState>("browser_use_managed_launch", options);
/** 停止受管 Chrome；省略 profileId 表示当前活动实例。 */
export const browserUseManagedStop = (profileId?: string) =>
  invoke<BrowserBackendState>("browser_use_managed_stop", profileId === undefined ? {} : { profileId });
export type { BrowserBackendState, BrowserBackendStatus, BrowserPolicy, BrowserProfileSummary, BrowserHistoryStep, BrowserMirrorFrame };

// ---------- 窗口与唤起 (pii W7) ----------

/** 在独立窗口打开一个会话（主进程按 `#/session/<id>` 路由新建窗口）。 */
export const openSessionWindow = (sessionId: string) => invoke<void>("window_open_session", { sessionId });
/** G3-3: open one artifact in its own window. */
export const openArtifactWindow = (sessionId: string, path: string) => invoke<void>("window_open_artifact", { sessionId, path });
/** B0-3: 设置独立窗口 900×680（主窗口保持可交互），可深链到某一分区。 */
export const openSettingsWindow = (section?: string) => invoke<void>("window_open_settings", section ? { section } : {});

/** 打开全局快速输入小窗。 */
export const openQuickWindow = () => invoke<void>("window_open_quick", {});

/** 当前全局快速输入快捷键。 */
export const quickShortcutGet = () => invoke<string>("quick_shortcut_get", {});

/** 修改全局快速输入快捷键；注册失败时主进程保留旧值并抛错。 */
export const quickShortcutSet = (accelerator: string) => invoke<string>("quick_shortcut_set", { accelerator });
