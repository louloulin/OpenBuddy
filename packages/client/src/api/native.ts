// §5.3 `native` module (desktop only): export_text_file, clipboard_save_image, and thin
// invoke-based dialog wrappers so feature code never reaches the preload bridge directly.
import { invoke } from "../ipc";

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

export const computerUseStatus = () => invoke<ComputerUseStatus>("computer_use_status");
export const computerUseSetEnabled = (enabled: boolean) => invoke<ComputerUseStatus>("computer_use_set_enabled", { enabled });
export const computerUseSetGrant = (app: string, granted: boolean) => invoke<ComputerUseStatus>("computer_use_set_grant", { app, granted });
export const computerUseListApps = () => invoke<ComputerUseApp[]>("computer_use_list_apps");
export const computerUseRequestAccess = () => invoke<{ launched: boolean; message?: string }>("computer_use_request_access");
export const computerUseStop = () => invoke<{ stopped: boolean }>("computer_use_stop");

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
