import { app, BrowserWindow, crashReporter, dialog, nativeImage, nativeTheme, protocol, safeStorage, shell, session, globalShortcut, net } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Session } from 'node:inspector';
import { registerIpc } from '../ipc/register.js';
import { createEngineEventHub, startMobileBridge, type MobileBridge } from './mobile-bridge.js';
import { createMobileGateway, type MobileGateway } from './mobile-gateway.js';
import { notifier } from './notifier.js';
import { installMenu } from './menu.js';
import { TrayController } from './tray.js';
import { confirmQuit, external } from './window.js';
import { loginShellPath } from './shell-path.js';
import { guardRenderer, schedulePostStartupHeapTrim, startEventLoopMonitor, startMainHangWatchdog, startMemoryMonitor } from './stability.js';
import { pruneCrashDumps, reportNewCrashDumps } from './crash-dumps.js';
import { isEvent } from '@openbuddy/protocol/contract';
import { WorkspaceAccess } from '@openbuddy/host/security/workspace-access';
import { createEngineHandlers } from '@openbuddy/host';
import type { HostShell } from '@openbuddy/kernel';
import { NATIVE_COMMANDS, DESKTOP_EVENTS } from '../native/index.js';
import { createAgentDesktopBridge } from '../native/agent-desktop/agentDesktopBridge.js';
import { resolveAgentDesktopBinary } from '../native/agent-desktop/agentDesktopBinary.js';
import { computerUseStatePath, createComputerUseStore } from '../native/computer-use.js';
import { browserUseStatePath, createBrowserUseStore } from '../native/browser.js';
import { createComputerUse } from '../native/computer-use-service.js';
import { createBrowserService } from '../native/browser-service.js';
import { createBrowserManagedController } from '../native/browser-managed-controller.js';
import { BrowserExtensionHost } from '../native/browser-extension/host-server.js';
import { createBridgeToken, writeDiscoveryFile } from '../native/browser-extension/native-host.js';
import { PREVIEW_SCHEME, previewResponse } from '@openbuddy/services/preview/preview';
import { StructuredLogger } from '@openbuddy/services/support/logger';
import { KNOWLEDGE_BASE_ORIGIN } from '@openbuddy/protocol/knowledge-base';
import { isKnowledgeBaseUrl, rewriteEmbedResponseHeaders } from './embedded-session.js';

const root = dirname(fileURLToPath(import.meta.url));
const developmentURL = 'http://127.0.0.1:1420/';
const trustedURL = app.isPackaged ? () => pathToFileURL(join(root, '../dist/index.html')).href : () => developmentURL;
/** Every app window (main, independent sessions, quick input). IPC accepts calls from all of them. */
const windows = new Set<BrowserWindow>();
let mainWindow: BrowserWindow | null = null;
let quickWindow: BrowserWindow | null = null;
let engine: Awaited<ReturnType<typeof createEngineHandlers>> | null = null;
const events = createEngineEventHub();
let notifyMain: ((event: string, payload: unknown) => void) | null = null;
let notificationsEnabled = () => true;
let shutdown: (() => Promise<void>) | undefined;
let quitting = false;
let runningTasks: (() => Promise<unknown[]>) | undefined;
let cleanup: Promise<void> | undefined;
let previewRoots: () => string[] = () => [];
let tray: TrayController | null = null;
let mobileBridge: MobileBridge | null = null;
let mobileGateway: MobileGateway | undefined;
let unregisterIpc: (() => void) | undefined;
let registeredShortcut = '';
const DEFAULT_QUICK_SHORTCUT = 'CommandOrControl+Shift+Space';

/** 结构化日志 (O1): one rotating, redacted JSONL stream under <userData>/logs. */
let fileLogger: StructuredLogger | undefined;
const log = () => (fileLogger ??= new StructuredLogger(join(app.getPath('userData'), 'logs')));

process.on('uncaughtException', (error) => {
  log().error('main', 'uncaughtException', { message: error.message, stack: error.stack });
  console.error('UNCAUGHT', error);
});
process.on('unhandledRejection', (reason) => {
  log().error('main', 'unhandledRejection', {
    message: reason instanceof Error ? reason.message : String(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
  });
  console.error('UNHANDLED_REJECTION', reason);
});
/** 原生崩溃转储 (§1.17): crashpad 只落本地；启动时和每次子进程/渲染进程异常退出后汇总新转储。 */
let dumpScan: ReturnType<typeof setTimeout> | undefined;
const scanCrashDumps = (delayMs: number) => {
  if (dumpScan) return;
  dumpScan = setTimeout(() => {
    dumpScan = undefined;
    const crashpadDir = app.getPath('crashDumps');
    void reportNewCrashDumps({ crashpadDir, stateFile: join(app.getPath('userData'), 'logs', '.native-dumps-seen.json'), log: log() })
      .then(() => pruneCrashDumps(crashpadDir))
      .catch(error => log().warn('crash', 'dump-scan-failed', { message: error instanceof Error ? error.message : String(error) }));
  }, delayMs);
  dumpScan.unref?.();
};
const abnormal = (reason: string) => reason !== 'clean-exit';
app.on('child-process-gone', (_event, details) => {
  log().warn('main', 'child-process-gone', { type: details.type, reason: details.reason, exitCode: details.exitCode });
  if (abnormal(details.reason)) scanCrashDumps(3_000);
});
app.on('render-process-gone', (_event, _contents, details) => { if (abnormal(details.reason)) scanCrashDumps(3_000); });

function disposeEngine(): Promise<void> {
  return cleanup ??= Promise.resolve().then(() => shutdown?.()).catch(error => { console.error('Engine shutdown failed', error); });
}

function quickShortcutFile(): string {
  return join(app.getPath('userData'), 'quick.json');
}
function readQuickShortcut(): string {
  try {
    const value = JSON.parse(readFileSync(quickShortcutFile(), 'utf8')) as { accelerator?: unknown };
    return typeof value.accelerator === 'string' && value.accelerator.trim() ? value.accelerator : DEFAULT_QUICK_SHORTCUT;
  } catch {
    return DEFAULT_QUICK_SHORTCUT;
  }
}
function writeQuickShortcut(accelerator: string): void {
  try { writeFileSync(quickShortcutFile(), JSON.stringify({ accelerator }, null, 2)); } catch { /* keep running */ }
}
/** 全局快速输入 (W7.2): one accelerator at a time; a failed registration keeps the previous one. */
function registerQuickShortcut(accelerator: string): boolean {
  const previous = registeredShortcut;
  if (previous) globalShortcut.unregister(previous);
  let ok = false;
  try {
    ok = globalShortcut.register(accelerator, () => { void openQuickWindow(); });
  } catch { ok = false; }
  if (!ok) {
    registeredShortcut = '';
    if (previous) { try { globalShortcut.register(previous, () => { void openQuickWindow(); }); registeredShortcut = previous; } catch { /* gone */ } }
    return false;
  }
  registeredShortcut = accelerator;
  writeQuickShortcut(accelerator);
  return true;
}

async function openQuickWindow(): Promise<void> {
  if (quickWindow && !quickWindow.isDestroyed()) {
    quickWindow.show();
    quickWindow.focus();
    return;
  }
  const win = await createWindow('/quick');
  if (win) quickWindow = win;
}

async function createWindow(route?: string, options: { settings?: boolean } = {}): Promise<BrowserWindow | null> {
  const url = trustedURL();
  const quick = route === '/quick';
  const settings = options.settings === true;
  const win = new BrowserWindow({
    ...(quick
      ? { width: 560, height: 190, minWidth: 420, minHeight: 150, resizable: true, alwaysOnTop: true, skipTaskbar: true, frame: false }
      // B0-3 / §8.3：设置独立窗口 900×680，常规标题栏，主窗口对话不被遮挡。
      : settings
        ? { width: 900, height: 680, minWidth: 720, minHeight: 540, resizable: true, frame: true, autoHideMenuBar: true, title: '设置' }
        : { width: 1440, height: 960, minWidth: 800, minHeight: 600, frame: false }),
    show: false, backgroundColor: nativeTheme.shouldUseDarkColors ? '#1a1a1a' : '#ffffff',
    // macOS keeps native traffic lights over the custom sidebar header.
    ...(!quick && !settings && process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 18 } } : {}),
    // plugins 只给主窗口：Chromium 内置 PDF 查看器需要它，ArtifactPreview/FilePreview 的 PDF iframe
    // （ob-preview://，CSP default-src 'none'）依赖它。快捷窗口不预览文件，关闭。Electron 不加载第三方 NPAPI 插件。
    webPreferences: { preload: join(root, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, plugins: !quick && !settings },
  });
  if (settings) win.setMenuBarVisibility(false);
  const isMain = !mainWindow && !settings;
  if (isMain) mainWindow = win;
  windows.add(win);
  win.webContents.on('console-message', event => {
    if (event.level === 'error' || event.level === 'warning') log().warn('renderer', event.message);
    console.log('RENDERER_CONSOLE', event.level, event.message);
  });
  // 稳定性守护 (§1.16)：渲染进程崩溃自动重载（60 秒内最多 3 次），超出才让用户决定。
  win.webContents.on('render-process-gone', (_event, details) => console.error('RENDERER_GONE', details.reason));
  guardRenderer(win, log(), {
    unresponsiveGraceMs: Number(process.env.OPENBUDDY_UNRESPONSIVE_GRACE_MS) || 60_000,
    onGiveUp: reason => {
      if (win.isDestroyed()) return;
      void dialog.showMessageBox(win, {
        type: 'error', buttons: ['重新加载', '关闭窗口'], defaultId: 0, cancelId: 1,
        message: reason === 'unresponsive' ? '界面长时间无响应' : '界面多次崩溃',
        detail: reason === 'unresponsive' ? '已自动重启两次仍无响应。可以再试一次，或关闭窗口。' : `渲染进程反复退出或加载失败（${reason}）。可以再试一次，或关闭窗口。`,
      }).then(({ response }) => {
        if (win.isDestroyed()) return;
        if (response === 0) win.webContents.reload(); else win.destroy();
      });
    },
  });
  win.webContents.on('did-fail-load', (_event, code, description) => console.error('RENDERER_LOAD_FAILED', code, description));
  if (isMain) {
    notifyMain = notifier(win, () => notificationsEnabled());
    // 任务栏角标 (W7.3): Windows overlay dot while a task waits for approval; cleared on focus.
    win.on('focus', () => {
      if (process.platform !== 'win32') app.setBadgeCount(0);
      else win.setOverlayIcon(null, '');
    });
  }
  win.webContents.setWindowOpenHandler(({ url: target }) => { external(target); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event, target) => { if (target.split('#')[0] !== url) { event.preventDefault(); external(target); } });
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  win.on('resize', () => { if (!win.isDestroyed()) win.webContents.send('window://resized', {}); });
  win.once('ready-to-show', () => win.show());
  let closing = false;
  win.on('close', event => {
    // Secondary and quick windows simply close; only the main window owns quit / tray behaviour.
    if (!isMain || closing || quitting) return;
    event.preventDefault();
    // 托盘常驻：关闭只隐藏，后台自动化继续；正在运行的任务也不打断。
    if (tray?.enabled) { win.hide(); return; }
    void confirmQuit(win, runningTasks).then(ok => {
      if (!ok) return;
      closing = true;
      void disposeEngine().then(() => { if (!win.isDestroyed()) win.close(); });
    });
  });
  win.once('closed', () => {
    windows.delete(win);
    if (win === quickWindow) quickWindow = null;
    if (win === mainWindow) {
      mainWindow = null;
      notifyMain = null;
    }
  });
  await win.loadURL(route ? `${url}#${route}` : url);
  return win;
}

// 访达启动的 PATH 不含 Homebrew/mise 等目录，应用安装 spawn npm 会 ENOENT（§1.13）。
const fixedPath = loginShellPath();
if (fixedPath) process.env.PATH = fixedPath;
// 应用安装走 git：私有/需登录的源不能弹终端或凭据窗口把安装挂住，直接失败并给出可读原因（§1.14）。
process.env.GIT_TERMINAL_PROMPT ??= '0';
process.env.GCM_INTERACTIVE ??= 'never';
app.setName('OpenBuddy');
// Must be registered before ready: artifacts preview on their own standard, secure origin.
protocol.registerSchemesAsPrivileged([{ scheme: PREVIEW_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
if (process.env.OPENBUDDY_SMOKE_TEST === '1') app.setPath('userData', mkdtempSync(join(tmpdir(), 'openbuddy-smoke-')));
// 崩溃转储只落本地 (<userData>/Crashpad)，不上传；必须在 userData 定下之后尽早启动。
app.setPath('crashDumps', join(app.getPath('userData'), 'Crashpad'));
crashReporter.start({ uploadToServer: false, ignoreSystemCrashHandler: true });
// 单实例 (§1.17)：同一 profile 只跑一个主进程，第二次启动把已有窗口拉到前台。开发态不加锁，方便和已装版本并存。
const primaryInstance = !app.isPackaged || process.env.OPENBUDDY_SMOKE_TEST === '1' || app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();
app.on('second-instance', () => {
  log().info('main', 'second-instance');
  const current = mainWindow ?? [...windows][0];
  if (current && !current.isDestroyed()) { if (current.isMinimized()) current.restore(); current.show(); current.focus(); }
});
app.whenReady().then(async () => {
  if (!primaryInstance) return;
  log().info('main', 'ready', { version: app.getVersion(), packaged: app.isPackaged, platform: process.platform });
  startMainHangWatchdog(join(app.getPath('userData'), 'logs'));
  startEventLoopMonitor(log());
  startMemoryMonitor(log(), () => app.getAppMetrics(), { intervalMs: Number(process.env.OPENBUDDY_MEMORY_INTERVAL_MS) || 60_000, warnTotalMb: Number(process.env.OPENBUDDY_MEMORY_WARN_MB) || 3072 });
  scanCrashDumps(5_000);
  // Only clipboard writes are granted; everything else (camera, notifications, …) stays denied.
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === 'clipboard-sanitized-write'));
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => permission === 'clipboard-sanitized-write');
  installMenu();
  session.defaultSession.protocol.handle(PREVIEW_SCHEME, request => previewResponse(request.url, previewRoots()));
  const dev = !app.isPackaged;
  const csp = `default-src 'self'; script-src 'self'${dev ? " 'unsafe-inline'" : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'${dev ? ' ws://127.0.0.1:1420' : ''}; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src ${PREVIEW_SCHEME}: ${KNOWLEDGE_BASE_ORIGIN};`;
  // The app policy belongs to the app's own pages. Preview responses carry their own, stricter
  // CSP, and Chromium's PDF viewer (chrome-extension:) needs its chrome:// resources.
  // 20261201-kb：内嵌知识库是第三方 origin，绝不能覆盖成应用的严格 CSP（会让它的 CDN /
  // 字体 / 嵌套 iframe 全部失效），只按内嵌规则改它的 Set-Cookie 与框架限制。
  const isAppOwnUrl = (url: string) => url.startsWith(developmentURL) || url.startsWith('file:');
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (isAppOwnUrl(details.url)) {
      callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] } });
      return;
    }
    if (isKnowledgeBaseUrl(details.url)) {
      callback({ responseHeaders: rewriteEmbedResponseHeaders(details.responseHeaders ?? {}) });
      return;
    }
    callback({});
  });

  // 网络代理 (S15): Chromium does not read the conventional proxy env vars, so a proxied
  // desktop could not reach the npm registry for the Pi package market. Apply them to the
  // default session (loopback stays direct so local model servers / fixtures still work).
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (proxy) await session.defaultSession.setProxy({ proxyRules: proxy, proxyBypassRules: '127.0.0.1,localhost,::1' });

  // 电脑操控 (20261204-cu)：原生能力来自导入的 native/agent-desktop。默认关闭；每次调用在派发前由本机确认。
  const resolveComputerUseBinary = () => resolveAgentDesktopBinary({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, projectRoot: app.getAppPath() });
  const computerUse = createComputerUse({
    bridge: createAgentDesktopBridge({ stateRoot: join(app.getPath('userData'), 'agent-desktop'), resolveBinary: resolveComputerUseBinary }),
    store: createComputerUseStore(computerUseStatePath(app.getPath('userData'))),
    resolveBinary: resolveComputerUseBinary,
    openSystemSettings: async () => {
      // 原生向导不可用时的兜底：打开系统隐私设置（macOS 辅助功能面板；其它平台给通用入口）。
      if (process.platform === 'darwin') {
        await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
        return;
      }
      if (process.platform === 'win32') {
        await shell.openExternal('ms-settings:privacy');
        return;
      }
      throw new Error('unsupported_platform');
    },
    confirm: async (title, detail) => {
      const options = { type: 'warning' as const, title, message: title, detail, buttons: ['取消', '允许本次'], defaultId: 0, cancelId: 0 };
      const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
      const answer = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
      return answer.response === 1;
    },
    log: (event, data) => log().info('computer-use', event, data),
  });
  /** 统一的宿主事件出口：主进程监听者 + 所有窗口 + 主窗口通知（任务栏角标）。 */
  const dispatchEvent = (event: string, payload: unknown) => {
    events.emit(event, payload);
    if (isEvent(event)) for (const win of windows) if (!win.isDestroyed()) win.webContents.send(event, payload);
    notifyMain?.(event, payload);
    if (process.platform === 'win32' && event === 'agent://permission' && mainWindow) {
      const dot = nativeImage.createFromDataURL('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAJUlEQVR4nGP8z8Dwn4EIwESMolGFowoHFQ5qHNQ4qHFQ46DGAQMAoAcBAX0lS9kAAAAASUVORK5CYII=');
      mainWindow.setOverlayIcon(dot, '有任务待确认');
    }
  };
  // 浏览器操控 (20261206 BR-4)：能力来自用户 Chrome 里的 OpenBuddy 扩展，经 native messaging 到达。
  // 桥服务只做转发与握手；扩展没连上就没有浏览器能力（fail-closed，不退回隔离浏览器）。
  const browserSocketPath = join(app.getPath('userData'), 'browser-extension', 'host.sock');
  const browserToken = createBridgeToken();
  const browserHost = new BrowserExtensionHost({
    socketPath: browserSocketPath,
    token: browserToken,
    log: (event, data) => log().info('browser-extension', event, data),
  });
  await browserHost.start();
  writeDiscoveryFile(join(app.getPath('userData'), 'browser-extension', 'host.json'), browserSocketPath, browserToken);
  // 20261207 BR-3 / BR-5：受管 Chrome 与扩展共用同一份 browser-use.json（策略 / profile / headless）。
  const browserSettings = createBrowserUseStore(browserUseStatePath(app.getPath('userData')));
  const browserManaged = createBrowserManagedController({
    userData: app.getPath('userData'),
    store: browserSettings,
    log: (event, data) => log().info('browser-managed', event, data),
  });
  const browserUse = createBrowserService({
    host: browserHost,
    managed: browserManaged,
    userData: app.getPath('userData'),
    socketPath: browserSocketPath,
    token: browserToken,
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    electronPath: process.execPath,
    confirm: async (title, detail) => {
      const options = { type: 'warning' as const, title, message: title, detail, buttons: ['取消', '允许本次'], defaultId: 0, cancelId: 0 };
      const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
      const answer = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
      return answer.response === 1;
    },
    store: browserSettings,
    log: (event, data) => log().info('browser-extension', event, data),
  });
  // One engine for every window (W7.1): events fan out to all of them, notifications use the main window.
  const hostShell: HostShell = { openPath: path => shell.openPath(path), openExternal: url => shell.openExternal(url), showItemInFolder: path => shell.showItemInFolder(path), trash: path => shell.trashItem(path) };
  engine = await createEngineHandlers({
    userData: app.getPath('userData'), safeStorage, shell: hostShell,
    computerUse,
    browserUse,
    // Electron's net.fetch follows the session proxy above; the runtime fetch does not.
    fetchImpl: ((input: string | URL | Request, init?: RequestInit) => net.fetch(input as string, init)) as typeof fetch,
    platform: { kind: 'desktop', commands: NATIVE_COMMANDS, events: DESKTOP_EVENTS },
    appVersion: app.getVersion(),
    // WorkBuddy 内置技能包随安装包分发（electron-builder files 已包含该目录）。
    builtinSkillsRoot: join(app.getAppPath(), 'packages/services/builtin-skills'),
    ...(process.env.OPENBUDDY_UPDATE_FEED ? { updateFeed: process.env.OPENBUDDY_UPDATE_FEED } : {}),
    emit: dispatchEvent,
  });
  // 用户中断回传 (BR-4)：用户在页面 / 弹窗点「停止」后，扩展上报 extension.user_stop；
  // 释放租约（browserService 内）并取消该会话正在进行的回合，同时在界面上说明。
  browserHost.setEventHandler(envelope => browserUse.handleExtensionEvent(envelope));
  browserUse.setUserStopHandler(({ sessionId, source }) => {
    if (engine) void Promise.resolve(engine.handlers.agent_cancel({ sessionId })).catch(() => undefined);
    dispatchEvent('agent://ui-notification', {
      sessionId,
      message: source === 'toolbar' ? '已在浏览器工具栏停止当前网页操作。' : '已在网页上停止当前网页操作。',
      severity: 'info',
    });
  });
  previewRoots = engine.previewRoots;
  notificationsEnabled = engine.notificationsEnabled;
  cleanup = undefined;
  shutdown = async () => { await computerUse.dispose(); await browserManaged.dispose(); await browserHost.stop(); await engine!.shutdown(); };
  // 应用包 (20261130-upup-dynamic)：UpUp 不再随安装包分发。清掉旧版内置副本留下的登记（目录已随旧版删除），
  // 用户之后在应用页「从文件安装」.obapp。
  try {
    const result = await engine.handlers.apps_reconcile({});
    log().info('main', 'apps-reconcile', result as Record<string, unknown>);
  } catch (error) {
    log().warn('main', 'apps-reconcile-failed', { message: error instanceof Error ? error.message : String(error) });
  }
  runningTasks = async () => { try { return await engine!.handlers.tasks_list({}) as unknown[]; } catch { return []; } };
  const workspaceAccess = await WorkspaceAccess.create(app.getPath('userData'));
  // 托盘常驻 (W4.4): closing the main window only hides it; automations keep running.
  tray ??= new TrayController({
    show: () => {
      const current = mainWindow ?? [...windows][0];
      if (current && !current.isDestroyed()) { if (current.isMinimized()) current.restore(); current.show(); current.focus(); }
      else void createWindow();
    },
    quit: () => app.quit(),
  });
  // 手机接入 (§4.4): opt-in via env; one bridge for the process.
  if (process.env.OPENBUDDY_GATEWAY_URL && process.env.OPENBUDDY_GATEWAY_ADMIN_TOKEN) {
    mobileGateway = createMobileGateway({
      gatewayUrl: process.env.OPENBUDDY_GATEWAY_URL,
      adminToken: process.env.OPENBUDDY_GATEWAY_ADMIN_TOKEN,
      ...(process.env.OPENBUDDY_GATEWAY_DESKTOP_ID ? { desktopId: process.env.OPENBUDDY_GATEWAY_DESKTOP_ID } : {}),
    });
  }
  unregisterIpc = registerIpc(
    () => [...windows], engine.handlers, trustedURL(), workspaceAccess,
    {
      attachmentsDir: join(app.getPath('userData'), 'attachments'),
      exportHtml: engine.exportHtml,
      tray: { get: () => tray!.enabled, set: enabled => tray!.setEnabled(enabled) },
      computerUse,
      browserUse,
      reloadSessions: () => engine!.reload(),
      ...(mobileGateway ? { mobileGateway } : {}),
      // 独立窗口 (W7.1) + 全局快速输入 (W7.2).
      openSessionWindow: (sessionId: string) => { void createWindow(`/session/${encodeURIComponent(sessionId)}`); },
      openArtifactWindow: (sessionId: string, path: string) => {
        void createWindow(`/artifact/${encodeURIComponent(sessionId)}?path=${encodeURIComponent(path)}`);
      },
      // B0-3：设置独立窗口，可选深链到某一分区（`#/settings?section=…`）。
      openSettingsWindow: (section?: string) => {
        void createWindow(`/settings${section ? `?section=${encodeURIComponent(section)}` : ''}`, { settings: true });
      },
      openQuickWindow: () => { void openQuickWindow(); },
      quickShortcut: { get: () => readQuickShortcut(), set: accelerator => registerQuickShortcut(accelerator) },
    },
  );
  if (process.env.OPENBUDDY_GATEWAY_URL) {
    mobileBridge = await startMobileBridge({
      handlers: engine.handlers,
      hub: events,
      uploadsDir: join(app.getPath('userData'), 'mobile-uploads'),
      gatewayUrl: process.env.OPENBUDDY_GATEWAY_URL,
      agentToken: process.env.OPENBUDDY_GATEWAY_AGENT_TOKEN,
    });
  }
  registerQuickShortcut(readQuickShortcut());
  await createWindow();
  // 启动后堆回收 (§1.18)：引擎与内置应用的加载高峰过去后，把主进程堆里的临时对象还给系统。
  schedulePostStartupHeapTrim(log(), { createSession: () => new Session() });
  // 启动自检 (§1.18)：只做本机检查（不发模型请求），结果写日志与 <userData>/diagnostics。
  const selfCheck = setTimeout(() => {
    if (!engine) return;
    void Promise.resolve(engine.handlers.agent_self_check({ save: true })).then((result: unknown) => {
      const r = result as { counts: Record<string, number>; durationMs: number; file?: string; results: Array<{ id: string; status: string; summary: string }> };
      const issues = r.results.filter(item => item.status === 'fail' || item.status === 'warning').map(item => ({ id: item.id, status: item.status, summary: item.summary }));
      log()[r.counts.fail ? 'warn' : 'info']('main', 'self-check', { counts: r.counts, durationMs: r.durationMs, file: r.file, issues });
    }).catch((error: unknown) => log().warn('main', 'self-check-failed', { message: error instanceof Error ? error.message : String(error) }));
  }, Number(process.env.OPENBUDDY_SELF_CHECK_DELAY_MS) || 8_000);
  selfCheck.unref();
  if (process.env.OPENBUDDY_SMOKE_TEST === '1') {
    console.log('OPENBUDDY_RUNTIME', JSON.stringify(process.versions));
    const win = mainWindow!;
    const result = await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      let attempts = 0;
      const inspect = () => {
        if (document.querySelector('#root')?.children.length && window.openbuddy && document.querySelector('textarea')) {
          resolve({ title: document.title, rootChildren: document.querySelector('#root').children.length, bodyText: document.body.innerText, controls: [...document.querySelectorAll('button, textarea, input')].map(el => ({tag:el.tagName,text:el.innerText,placeholder:el.getAttribute('placeholder'),label:el.getAttribute('aria-label')})), bridge: Object.keys(window.openbuddy), nodeRequire: typeof window.require, nodeProcess: typeof window.process });
        } else if (++attempts >= 100) reject(new Error('renderer smoke timed out'));
        else setTimeout(inspect, 100);
      };
      inspect();
    })`);
    const screenshotPath = join(app.getPath('userData'), 'renderer.png');
    writeFileSync(screenshotPath, (await win.webContents.capturePage()).toPNG());
    console.log('OPENBUDDY_SMOKE_SCREENSHOT', screenshotPath);
    console.log('OPENBUDDY_SMOKE_DOM', JSON.stringify(result));
    console.log('OPENBUDDY_SMOKE_LOADED', win.webContents.getURL());
    app.quit();
  }
  app.on('activate', () => {
    if (!mainWindow) void createWindow();
    else { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); }
  });
}).catch(error => { log().error('main', 'startup-failed', { message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined }); console.error('OpenBuddy startup failed', error); app.exit(1); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin' || process.env.OPENBUDDY_SMOKE_TEST === '1') app.quit(); });
app.on('will-quit', () => { log().info('main', 'will-quit'); globalShortcut.unregisterAll(); unregisterIpc?.(); });
app.on('before-quit', event => {
  if (quitting) return;
  event.preventDefault();
  void confirmQuit(mainWindow, runningTasks).then(ok => {
    if (!ok) return;
    void disposeEngine().then(async () => {
      quitting = true;
      await mobileBridge?.close();
      mobileBridge = null;
      app.quit();
    });
  });
});
