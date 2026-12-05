import { ipcMain, nativeImage, type BrowserWindow } from 'electron';
import { isCommand, validateCommandPayload, type CommandHandlers, type AttachmentReference } from '@openbuddy/protocol/contract';
import { FileAccess } from '@openbuddy/host/security/file-access';
import type { NativeContext, NativeOptions, WorkspaceGrants } from '../native/context.js';
import { exportCommands } from '../native/export.js';
import { clipboardCommands } from '../native/clipboard.js';
import { windowCommands } from '../native/window.js';
import { dialogCommands } from '../native/dialog.js';
import { trayCommands } from '../native/tray.js';
import { mobileAccessCommands } from '../native/mobile-access.js';
import { computerUseCommands } from '../native/computer-use.js';
import { browserUseCommands } from '../native/browser.js';

/**
 * Register the single `openbuddy:invoke` handler for every app window (20261116-pii W7.1).
 * `windows` is read lazily: a sender is accepted only if it is one of those windows, and native
 * commands act on the window that sent the call.
 */
export function registerIpc(windows: () => BrowserWindow[], handlers: CommandHandlers, trustedURL: string, workspaces?: WorkspaceGrants, options: NativeOptions = {}): () => void {
  const exportGrants = new Set<string>();
  const fileAccess = new FileAccess(bytes => {
    const image = nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) return false;
    const { width, height } = image.getSize();
    return width > 0 && height > 0 && width * height <= 32 * 1024 * 1024;
  });
  let senderWindow: BrowserWindow | undefined;
  const assertSender = (event: Electron.IpcMainInvokeEvent): void => {
    const frame = event.senderFrame;
    const target = windows().find(candidate => !candidate.isDestroyed() && candidate.webContents === event.sender);
    if (!target || !frame || frame !== target.webContents.mainFrame || frame.url.split('#')[0] !== trustedURL) throw new Error('untrusted_sender');
    senderWindow = target;
  };
  // Native commands (dialog / window / clipboard / export) live in ../native; they win over host handlers.
  const native: NativeContext = {
    get window() {
      if (!senderWindow) throw new Error('window_not_ready');
      return senderWindow;
    },
    fileAccess, exportGrants, workspaces, options,
  };
  const local: CommandHandlers = { ...exportCommands(native), ...clipboardCommands(native), ...windowCommands(native), ...dialogCommands(native), ...trayCommands(native), ...mobileAccessCommands(native), ...computerUseCommands(native), ...browserUseCommands(native) };
  ipcMain.handle('openbuddy:invoke', async (event, command: unknown, input: unknown) => {
    assertSender(event);
    if (!isCommand(command)) throw new Error(`not_implemented: ${String(command).slice(0, 128)}`);
    const payload = validateCommandPayload(command, input);
    // files_search (`@` mention, W1.3) lists a workspace: the same native grant as opening one.
    if (workspaces && ['agent_init', 'agent_new_session', 'files_search'].includes(command) && payload.cwd != null) {
      if (typeof payload.cwd !== 'string' || !await workspaces.allows(payload.cwd)) throw new Error('workspace_not_authorized: select a folder using the native dialog');
    }
    if (command === 'agent_extensions_add' && !await fileAccess.allowsNativePath(payload.path as string)) throw new Error('extension_path_not_authorized: select the extension using the native dialog');
    if (command === 'apps_install_package' && !await fileAccess.allowsNativePath(payload.path as string)) throw new Error('app_package_not_authorized: select the package using the native dialog');
    // Expert library roots (W2.3) feed experts_load / experts_image_bytes: a root being added needs the
    // same native folder grant as a workspace. Roots already configured stay; removing one needs none.
    if (workspaces && command === 'experts_set_roots') {
      const configured = new Set(((await handlers.experts_list_roots?.({}) ?? []) as Array<{ path: string }>).map(root => root.path));
      for (const root of payload.roots as string[]) {
        if (!configured.has(root) && !await workspaces.allows(root)) throw new Error('expert_root_not_authorized: select the folder using the native dialog');
      }
    }
    if (['agent_send', 'agent_steer', 'agent_follow_up'].includes(command) && payload.attachments !== undefined) {
      const content = await fileAccess.attach(payload.attachments as AttachmentReference[]);
      payload.text = [payload.text, content.text].filter(Boolean).join('\n\n');
      payload.images = content.images;
      delete payload.attachments;
    }
    // 排队图片 (pii W1.8): inline attachments per queued item so re-queueing keeps them.
    if (command === 'agent_set_queue') {
      for (const key of ['steering', 'followUp'] as const) {
        const list = payload[key];
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          if (!item || typeof item !== 'object' || !Array.isArray((item as { attachments?: unknown }).attachments)) continue;
          const entry = item as { text: string; attachments: AttachmentReference[]; images?: unknown };
          const content = await fileAccess.attach(entry.attachments);
          entry.text = [entry.text, content.text].filter(Boolean).join('\n\n');
          if (content.images?.length) entry.images = content.images;
          delete (entry as { attachments?: unknown }).attachments;
        }
      }
    }
    const handler = local[command] ?? handlers[command];
    if (!handler) throw new Error(`not_implemented: ${command}`);
    const result = await handler(payload);
    // 电脑操控 (20261204-cu)：会话删掉后释放它的原生会话、覆盖层与快照归属。宿主的
    // engine.delete 不经过桌面服务，所以在这里补一次；清理失败不能让删除本身报错。
    if (command === 'agent_delete_session') {
      await options.computerUse?.endSession(payload.sessionId as string).catch(() => undefined);
      // 浏览器操控 (20261206 BR-4)：会话删掉后释放它租用的标签页、叠加层与快照归属。
      options.browserUse?.releaseSession(payload.sessionId as string);
    }
    return result;
  });
  // This capability is private to preload, which derives the path from a native File.
  // It is deliberately absent from generic invoke and the exposed bridge object.
  ipcMain.handle('openbuddy:grant-file', async (event, path: unknown) => {
    assertSender(event);
    if (typeof path !== 'string') throw new Error('invalid_native_file_path');
    await fileAccess.grant(path);
  });
  return () => {
    fileAccess.clear(); exportGrants.clear();
    ipcMain.removeHandler('openbuddy:invoke');
    ipcMain.removeHandler('openbuddy:grant-file');
  };
}
