import type { BrowserHistoryStep, BrowserMirrorFrame, BrowserUseInput, BrowserUsePort, BrowserUseResult } from '@openbuddy/protocol/browser-use';
import { parseBrowserRef } from '@openbuddy/protocol/browser-use';
import type { BrowserExtensionHost } from './browser-extension/host-server.js';
import { BrowserGuard, type BrowserGuardState, type BrowserRuntimeSettings } from './browser-guard.js';
import { BrowserHistory } from './browser-history.js';
import { BrowserSnapshots } from './browser-snapshot.js';
import { landDownload } from './browser-download.js';
import {
  installNativeHost,
  nativeHostPaths,
  nativeHostStatus,
  resolveShimPath,
  writeDiscoveryFile,
  type NativeHostPaths,
} from './browser-extension/native-host.js';

export type { BrowserGuardState, BrowserRuntimeSettings } from './browser-guard.js';

/**
 * 浏览器操控的桌面宿主实现（20261206 BR-4 / BR-5）。
 *
 * 能力全部来自用户 Chrome 里的 OpenBuddy 扩展，经 native messaging 到达这里。
 * 四条硬约束：
 * - **fail-closed**：扩展没连上就没有浏览器能力，绝不静默退回隔离浏览器。
 * - **租约隔离**：标签页按会话租用，别的会话不能碰；接管用户已有的标签页要先本机确认。
 * - **引用不猜**：模型只能用快照给出的引用；引用失效时明确报错，并允许一次自愈。
 * - **可见可中断**：受控标签页上常驻叠加层，用户随时可以叫停。
 */

export interface BrowserServiceOptions {
  host: BrowserExtensionHost;
  userData: string;
  socketPath: string;
  /** 与桥服务共享的握手 token；发现文件里写的是同一个值。 */
  token: string;
  packaged: boolean;
  resourcesPath: string;
  appPath: string;
  electronPath: string;
  /** 接管用户已有标签页时的本机确认。 */
  confirm?: (title: string, detail: string) => Promise<boolean>;
  /** 开关 / 站点 / 下载策略的持久化存储；缺省时只在内存里生效。 */
  store?: { read(): BrowserRuntimeSettings; write(state: BrowserRuntimeSettings): void };
  log?: (event: string, data: Record<string, unknown>) => void;
}

/** 浏览器操控的持久设置（<userData>/browser-use.json）。见 `browser-guard.ts`。 */

interface TabLease {
  tabId: number;
  sessionId: string;
  at: number;
}

export interface BrowserStatus {
  enabled: boolean;
  connected: boolean;
  extensionVersion?: string;
  nativeHostInstalled: boolean;
  nativeHostCurrent: boolean;
  nativeHostManifest: string;
  extensionDirectory: string;
  /** native host 垫片的实际位置（排障用）。 */
  shimPath: string;
  leasedTabs: number;
}

/** 用户在浏览器页面上点了「停止」（BR-4 用户中断回传）。 */
export interface BrowserUserStop {
  tabId: number;
  /** 这次操作所属的 OpenBuddy 会话；宿主据此取消正在进行的回合。 */
  sessionId: string;
  /** 停止来源：`overlay`（页面叠加层）/ `toolbar`（扩展弹窗）。 */
  source: string;
}

export interface BrowserService {
  isAvailable(): boolean;
  /** 执行历史（最新在前，最多 100 条）；供「浏览器活动」时间线回放。 */
  history(): BrowserHistoryStep[];
  /** 受控标签页的实时镜像（只读截图）；没有受控标签页时返回原因。 */
  mirror(): Promise<BrowserMirrorFrame>;
  execute(input: BrowserUseInput, context: { sessionId: string; toolCallId: string; signal?: AbortSignal }): Promise<BrowserUseResult>;
  status(): BrowserStatus;
  setEnabled(enabled: boolean): BrowserStatus;
  installHost(): { manifestFile: string; launcherFile: string };
  stopAll(): void;
  releaseSession(sessionId: string): void;
  /** 处理扩展主动上报的事件（用户叫停 / 下载完成）；返回结果会回写给扩展。 */
  handleExtensionEvent(envelope: { id?: string; method?: string; payload?: unknown }): unknown;
  /** 用户叫停时的回调：宿主据此取消该会话正在进行的回合。 */
  setUserStopHandler(handler: (info: BrowserUserStop) => void): void;
  /** 站点授权与下载策略。 */
  sites(): BrowserGuardState;
  setSiteRestriction(enabled: boolean): BrowserGuardState;
  grantSite(origin: string): BrowserGuardState;
  revokeSite(origin: string): BrowserGuardState;
  setDownloadsManaged(enabled: boolean): BrowserGuardState;
}

function text(value: string): BrowserUseResult {
  return { content: [{ type: 'text', text: value }] };
}

function failure(message: string): BrowserUseResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

export function createBrowserService(options: BrowserServiceOptions): BrowserService {
  const paths: NativeHostPaths = nativeHostPaths(options.userData);
  const shimPath = resolveShimPath(options.packaged, options.resourcesPath, options.appPath);
  const host = options.host;
  const leases = new Map<number, TabLease>();
  const snaps = new BrowserSnapshots((method, payload) => host.request(method, payload));
  const history = new BrowserHistory();
  const guard = new BrowserGuard(
    options.store?.read() ?? { enabled: true, restrictSites: false, sites: [], downloadsManaged: false },
    (state) => options.store?.write(state),
  );
  let extensionVersion: string | undefined;

  host.onConnectionChange((connected) => {
    options.log?.('browser-extension', { state: connected ? 'connected' : 'disconnected' });
    if (!connected) {
      // 连接断了：租约与快照全部失效，避免模型拿着旧引用继续操作。
      leases.clear();
      snaps.clearAll();
      extensionVersion = undefined;
      return;
    }
    void host.request('hello', {}).then((result) => {
      const record = result as { extensionVersion?: string } | undefined;
      if (record?.extensionVersion) extensionVersion = record.extensionVersion;
    }).catch(() => undefined);
  });

  const ensureAttached = async (tabId: number): Promise<void> => {
    await host.request('debugger.attach', { tabId });
  };

  const showOverlay = async (tabId: number): Promise<void> => {
    try {
      await host.request('overlay.show', { tabId, label: 'OpenBuddy 正在控制此标签页' });
    } catch {
      // 叠加层只是提示，失败不阻断动作。
    }
  };

  const requireLease = (tabId: number, sessionId: string): void => {
    const lease = leases.get(tabId);
    if (!lease) throw new Error('该标签页尚未被本会话接管，请先执行 navigate，或在用户确认后执行 claim');
    if (lease.sessionId !== sessionId) throw new Error('该标签页属于另一个会话');
  };

  const activeTab = (sessionId: string): number | undefined => {
    for (const lease of leases.values()) if (lease.sessionId === sessionId) return lease.tabId;
    return undefined;
  };

  const actOn = async (input: BrowserUseInput, sessionId: string): Promise<BrowserUseResult> => {
    const parsedRef = parseBrowserRef(input.ref ?? '');
    if (!parsedRef) return failure('引用格式无效，请使用快照给出的 t<tabId>.f<frameId>.r<ref>');
    requireLease(parsedRef.tabId, sessionId);
    const latest = snaps.latest(parsedRef.tabId);
    if (!snaps.isFresh(latest)) {
      return failure('页面快照已过期，请重新执行 snapshot');
    }
    let element = snaps.locate(latest!, parsedRef.frameId, parsedRef.ref);
    if (!element) element = await snaps.heal(parsedRef.tabId, parsedRef.frameId, parsedRef.ref);
    if (!element) return failure('引用已失效（页面可能已变化），请重新执行 snapshot');

    const params: Record<string, unknown> = {};
    if (input.action === 'fill') params.text = input.value ?? '';
    if (input.action === 'select') params.value = input.value ?? '';
    if (input.action === 'press') params.key = input.value ?? '';
    if (input.action === 'clip') params.text = input.value ?? '';
    if (input.action === 'drag') {
      // 拖拽需要第二个引用：value 里放目标元素的引用。
      const targetRef = parseBrowserRef(input.value ?? '');
      if (!targetRef) return failure('drag 需要在 value 里给出目标元素的引用');
      requireLease(targetRef.tabId, sessionId);
      const targetLatest = snaps.latest(targetRef.tabId);
      const target = targetLatest ? snaps.locate(targetLatest, targetRef.frameId, targetRef.ref) : undefined;
      if (!target) return failure('拖拽目标引用已失效，请重新执行 snapshot');
      params.targetSelector = target.selector;
    }
    const result = (await host.request('frames.act', {
      tabId: parsedRef.tabId,
      frameId: parsedRef.frameId,
      selector: element.selector,
      kind: input.action,
      params,
    })) as { ok?: boolean; message?: string; error?: string } | undefined;
    if (result && result.ok === false) return failure(`页面动作失败：${result.error ?? '未知原因'}`);
    return text(`${input.action} 执行完成：${result?.message ?? 'ok'}`);
  };

  const executeWithHistory = async (
    input: BrowserUseInput,
    context: { sessionId: string; toolCallId: string; signal?: AbortSignal },
  ): Promise<BrowserUseResult> => {
    const result = await runCommand(input, context);
    history.recordStep(input, context.sessionId, result);
    return result;
  };

  const runCommand = async (
    input: BrowserUseInput,
    context: { sessionId: string; toolCallId: string; signal?: AbortSignal },
  ): Promise<BrowserUseResult> => {
      if (!guard.enabled) return failure('浏览器操控未启用。请在「设置 → 设备连接」中启用。');
      if (!host.connected) {
        return failure('浏览器扩展未连接。请确认 Chrome 正在运行、已加载 OpenBuddy 扩展，并已登记本机宿主。');
      }
      try {
        switch (input.command) {
          case 'status': {
            const status = service.status();
            return text(`浏览器扩展：${status.connected ? '已连接' : '未连接'}；受控标签页：${status.leasedTabs}`);
          }
          case 'tabs': {
            const tabs = (await host.request('tabs.query', { query: {} })) as unknown as Array<Record<string, unknown>>;
            const lines = (tabs ?? [])
              .filter((tab) => typeof tab.id === 'number')
              .map((tab) => `#${tab.id} ${String(tab.title ?? '(无标题)')} — ${String(tab.url ?? '')}`);
            return text(lines.length ? lines.join('\n') : '没有可用的标签页');
          }
          case 'navigate': {
            const url = input.url ?? '';
            const siteBlocked = guard.blockReason(url);
            if (siteBlocked) return failure(siteBlocked);
            const tab = (await host.request('tabs.create', { url })) as Record<string, unknown>;
            const tabId = Number(tab.id);
            if (!Number.isInteger(tabId)) return failure('新建标签页失败');
            leases.set(tabId, { tabId, sessionId: context.sessionId, at: Date.now() });
            history.setMeta(tabId, { url: String(tab.url ?? url), title: typeof tab.title === 'string' ? tab.title : undefined });
            await ensureAttached(tabId);
            await showOverlay(tabId);
            return text(`已打开 ${url}\n标签页 id：${tabId}\n下一步：snapshot ${tabId} 读取页面元素。`);
          }
          case 'claim': {
            const tabId = input.tabId as number;
            const existing = leases.get(tabId);
            if (existing?.sessionId === context.sessionId) return text(`标签页 ${tabId} 已由本会话接管。`);
            // 白名单开启时，接管的标签页也必须在名单里；拿不到地址就 fail-closed。
            if (guard.restrict) {
              const tabs = (await host.request('tabs.query', { query: {} })) as unknown as Array<Record<string, unknown>>;
              const target = (tabs ?? []).find((tab) => Number(tab.id) === tabId);
              const siteBlocked = guard.blockReason(typeof target?.url === 'string' ? target.url : '');
              if (siteBlocked) return failure(siteBlocked);
            }
            const confirmed = options.confirm
              ? await options.confirm('允许 OpenBuddy 接管这个标签页？', `OpenBuddy 想要接管标签页 ${tabId}。接管后它可以读取页面内容并执行点击、输入等动作。你可以随时用扩展图标或页面上的「停止」按钮收回控制。`)
              : false;
            if (!confirmed) return failure('用户拒绝了接管该标签页。');
            leases.set(tabId, { tabId, sessionId: context.sessionId, at: Date.now() });
            await ensureAttached(tabId);
            await showOverlay(tabId);
            return text(`已接管标签页 ${tabId}。下一步：snapshot ${tabId} 读取页面元素。`);
          }
          case 'snapshot': {
            const tabId = input.tabId ?? activeTab(context.sessionId);
            if (tabId === undefined) return failure('没有受控标签页。请先执行 navigate，或在 snapshot 里指定 tabId。');
            requireLease(tabId, context.sessionId);
            await ensureAttached(tabId);
            const snapshot = await snaps.take(tabId);
            history.setMeta(tabId, { url: snapshot.url, title: snapshot.title });
            return text(snaps.render(snapshot));
          }
          case 'act':
            return actOn(input, context.sessionId);
          case 'observe': {
            const entries = (await host.request('observe.read', {
              kind: input.kind,
              since: input.since ?? 0,
              ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
            })) as unknown as Array<Record<string, unknown>>;
            const lines = (entries ?? []).map((entry) => {
              const at = typeof entry.at === 'number' ? new Date(entry.at).toISOString() : '';
              return `${at} ${String(entry.level ?? '')} ${String(entry.text ?? '')}`.trim();
            });
            return text(lines.length ? lines.join('\n') : '没有新的观察记录');
          }
          case 'screenshot': {
            const tabId = input.tabId as number;
            requireLease(tabId, context.sessionId);
            await ensureAttached(tabId);
            const shot = (await host.request('debugger.sendCommand', {
              tabId,
              command: 'Page.captureScreenshot',
              params: { format: 'png' },
            })) as { data?: string; bytes?: Buffer; mime?: string } | undefined;
            if (!shot) return failure('截图失败');
            if (shot.bytes) {
              return { content: [{ type: 'image', data: shot.bytes.toString('base64'), mimeType: shot.mime ?? 'image/png' }] };
            }
            if (typeof shot.data === 'string') {
              return { content: [{ type: 'image', data: shot.data, mimeType: 'image/png' }] };
            }
            return failure('截图失败：扩展没有返回图像数据');
          }
          case 'stop': {
            const tabId = input.tabId as number;
            requireLease(tabId, context.sessionId);
            try {
              await host.request('overlay.hide', { tabId });
            } catch {
              // 叠加层可能本来就没显示。
            }
            try {
              await host.request('debugger.detach', { tabId });
            } catch {
              // 标签页可能已经被用户关掉。
            }
            leases.delete(tabId);
            snaps.clear(tabId);
            return text(`已停止对标签页 ${tabId} 的控制。`);
          }
          default:
            return failure(`不支持的浏览器命令：${input.command}`);
        }
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }  };

  // ---- 用户中断回传（BR-4）与受控下载落地（BR-7）：扩展主动上报的事件 ----
  let userStopHandler: ((info: BrowserUserStop) => void) | undefined;

  /**
   * 受控标签页触发的下载完成：扩展会等一个 `{ path }` 回复（否则 10s 后记 policy_error）。
   * 落点由 `landDownload` 决定（默认尊重浏览器位置；开启归目录后移进 browser-downloads），
   * 并在活动时间线留痕。
   */
  const handleDownload = (payload: Record<string, unknown>): { path: string } => {
    const filename = typeof payload.filename === 'string' ? payload.filename : '';
    const url = typeof payload.finalUrl === 'string' ? payload.finalUrl : typeof payload.url === 'string' ? payload.url : undefined;
    const tabId = Number(payload.tabId);
    const lease = Number.isInteger(tabId) ? leases.get(tabId) : undefined;
    const landing = landDownload(options.userData, filename, guard.downloadsManaged);
    history.recordDownload({
      sessionId: lease?.sessionId ?? '',
      tabId: Number.isInteger(tabId) ? tabId : undefined,
      url,
      path: landing,
      managed: guard.downloadsManaged,
    });
    options.log?.('browser-extension', { state: 'download-landed', path: landing, managed: guard.downloadsManaged });
    return { path: landing };
  };

  /**
   * 用户在页面上点「停止」时，扩展已自行 detach + 隐藏叠加层，这里同步释放租约与快照、
   * 记一条历史，并通知宿主取消该会话正在进行的回合——「可见可中断」的最后一环。
   */
  const handleExtensionEvent = (envelope: { id?: string; method?: string; payload?: unknown }): unknown => {
    if (envelope.method === 'extension.download_completed') {
      return handleDownload((envelope.payload ?? {}) as Record<string, unknown>);
    }
    if (envelope.method !== 'extension.user_stop') return undefined;
    const payload = (envelope.payload ?? {}) as { tabId?: unknown; source?: unknown };
    const tabId = Number(payload.tabId);
    if (!Number.isInteger(tabId)) return undefined;
    const lease = leases.get(tabId);
    leases.delete(tabId);
    snaps.clear(tabId);
    if (!lease) {
      options.log?.('browser-extension', { state: 'user-stop-ignored', tabId });
      return undefined;
    }
    const source = typeof payload.source === 'string' ? payload.source : 'overlay';
    history.recordUserStop(lease.sessionId, tabId);
    options.log?.('browser-extension', { state: 'user-stop', tabId, sessionId: lease.sessionId, source });
    userStopHandler?.({ tabId, sessionId: lease.sessionId, source });
    return undefined;
  };

  const service: BrowserService = {
    isAvailable: () => guard.enabled && host.connected,
    execute: executeWithHistory,
    history() {
      return history.list();
    },
    async mirror() {
      if (!guard.enabled) return { available: false, reason: '浏览器操控未启用。请在「设置 → 设备连接」中启用。' };
      if (!host.connected) {
        return { available: false, reason: '浏览器扩展未连接。请确认 Chrome 正在运行并已加载 OpenBuddy 扩展。' };
      }
      const lease = leases.values().next().value as TabLease | undefined;
      if (!lease) {
        return { available: false, reason: '没有受控标签页。模型打开或接管标签页后，这里会显示实时镜像。' };
      }
      const tabId = lease.tabId;
      const meta = history.meta(tabId);
      try {
        await ensureAttached(tabId);
        const shot = (await host.request('debugger.sendCommand', {
          tabId,
          command: 'Page.captureScreenshot',
          params: { format: 'png' },
        })) as { data?: string; bytes?: Buffer; mime?: string } | undefined;
        const base64 = shot?.bytes ? shot.bytes.toString('base64') : typeof shot?.data === 'string' ? shot.data : undefined;
        if (!base64) return { available: false, reason: '截图失败：扩展没有返回图像数据', tabId, url: meta?.url, title: meta?.title };
        return {
          available: true,
          tabId,
          url: meta?.url,
          title: meta?.title,
          image: `data:${shot?.mime ?? 'image/png'};base64,${base64.slice(0, 1_500_000)}`,
          at: Date.now(),
        };
      } catch (error) {
        return {
          available: false,
          reason: error instanceof Error ? error.message : String(error),
          tabId,
          url: meta?.url,
          title: meta?.title,
        };
      }
    },
    status() {
      const hostStatus = nativeHostStatus(paths, options.electronPath, shimPath);
      return {
        enabled: guard.enabled,
        connected: host.connected,
        extensionVersion,
        nativeHostInstalled: hostStatus.installed,
        nativeHostCurrent: hostStatus.current,
        nativeHostManifest: hostStatus.manifestFile,
        extensionDirectory: options.packaged
          ? `${options.resourcesPath}/browser-extension`
          : `${options.appPath}/apps/desktop/browser-extension`,
        shimPath,
        leasedTabs: leases.size,
      };
    },
    setEnabled(next) {
      guard.setEnabled(next);
      if (!next) {
        leases.clear();
        snaps.clearAll();
      }
      return service.status();
    },
    installHost() {
      writeDiscoveryFile(paths.discoveryFile, options.socketPath, options.token);
      const result = installNativeHost({
        paths,
        electronPath: options.electronPath,
        shimPath,
      });
      options.log?.('browser-extension', { event: 'native-host-installed', manifestFile: result.manifestFile });
      return result;
    },
    stopAll() {
      for (const lease of leases.keys()) {
        void host.request('overlay.hide', { tabId: lease }).catch(() => undefined);
        void host.request('debugger.detach', { tabId: lease }).catch(() => undefined);
      }
      leases.clear();
      snaps.clearAll();
    },
    releaseSession(sessionId) {
      for (const [tabId, lease] of leases) {
        if (lease.sessionId !== sessionId) continue;
        void host.request('overlay.hide', { tabId }).catch(() => undefined);
        void host.request('debugger.detach', { tabId }).catch(() => undefined);
        leases.delete(tabId);
        snaps.clear(tabId);
      }
    },
    handleExtensionEvent,
    setUserStopHandler(handler) {
      userStopHandler = handler;
    },
    sites() {
      return guard.state();
    },
    setSiteRestriction(next) {
      return guard.setRestriction(next);
    },
    grantSite(input) {
      return guard.grant(input);
    },
    revokeSite(input) {
      return guard.revoke(input);
    },
    setDownloadsManaged(next) {
      return guard.setDownloadsManaged(next);
    },
  };

  return service;
}
