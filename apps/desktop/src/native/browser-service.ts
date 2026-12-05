import type { BrowserUseInput, BrowserUsePort, BrowserUseResult } from '@openbuddy/protocol/browser-use';
import { parseBrowserRef } from '@openbuddy/protocol/browser-use';
import type { BrowserExtensionHost } from './browser-extension/host-server.js';
import {
  installNativeHost,
  nativeHostPaths,
  nativeHostStatus,
  resolveShimPath,
  writeDiscoveryFile,
  type NativeHostPaths,
} from './browser-extension/native-host.js';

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

const MAX_SNAPSHOT_ELEMENTS = 300;
const SNAPSHOT_TTL_MS = 5 * 60 * 1000;
const SNAPSHOT_HISTORY = 3;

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
  /** 开关的持久化存储；缺省时只在内存里生效。 */
  store?: { read(): { enabled: boolean }; write(state: { enabled: boolean }): void };
  log?: (event: string, data: Record<string, unknown>) => void;
}

interface SnapshotElement {
  ref: number;
  role: string;
  text: string;
  selector: string;
  attrs: Record<string, unknown>;
}

interface SnapshotFrame {
  frameId: number;
  url: string;
  title: string;
  elements: SnapshotElement[];
}

interface TabSnapshot {
  at: number;
  tabId: number;
  url: string;
  title: string;
  frames: SnapshotFrame[];
}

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

export interface BrowserService {
  isAvailable(): boolean;
  execute(input: BrowserUseInput, context: { sessionId: string; toolCallId: string; signal?: AbortSignal }): Promise<BrowserUseResult>;
  status(): BrowserStatus;
  setEnabled(enabled: boolean): BrowserStatus;
  installHost(): { manifestFile: string; launcherFile: string };
  stopAll(): void;
  releaseSession(sessionId: string): void;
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
  const leases = new Map<number, TabLease>();
  const snapshots = new Map<number, TabSnapshot[]>();
  let enabled = options.store?.read().enabled ?? true;
  let extensionVersion: string | undefined;

  const host = options.host;

  host.onConnectionChange((connected) => {
    options.log?.('browser-extension', { state: connected ? 'connected' : 'disconnected' });
    if (!connected) {
      // 连接断了：租约与快照全部失效，避免模型拿着旧引用继续操作。
      leases.clear();
      snapshots.clear();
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

  const takeSnapshot = async (tabId: number): Promise<TabSnapshot> => {
    const frames = (await host.request('frames.snapshot', { tabId, maxElements: MAX_SNAPSHOT_ELEMENTS })) as unknown as Array<Record<string, unknown>>;
    const parsed: SnapshotFrame[] = [];
    for (const frame of frames ?? []) {
      const elements = Array.isArray(frame.elements) ? frame.elements : [];
      parsed.push({
        frameId: Number(frame.frameId ?? 0),
        url: typeof frame.url === 'string' ? frame.url : '',
        title: typeof frame.title === 'string' ? frame.title : '',
        elements: elements.map((element) => {
          const record = element as Record<string, unknown>;
          return {
            ref: Number(record.ref ?? 0),
            role: typeof record.role === 'string' ? record.role : '',
            text: typeof record.text === 'string' ? record.text : '',
            selector: typeof record.selector === 'string' ? record.selector : '',
            attrs: (record.attrs && typeof record.attrs === 'object' ? record.attrs : {}) as Record<string, unknown>,
          };
        }),
      });
    }
    const top = parsed[0];
    const snapshot: TabSnapshot = {
      at: Date.now(),
      tabId,
      url: top?.url ?? '',
      title: top?.title ?? '',
      frames: parsed,
    };
    const history = snapshots.get(tabId) ?? [];
    history.unshift(snapshot);
    snapshots.set(tabId, history.slice(0, SNAPSHOT_HISTORY));
    return snapshot;
  };

  const renderSnapshot = (snapshot: TabSnapshot): string => {
    const lines: string[] = [];
    lines.push(`页面标题：${snapshot.title || '(无标题)'}`);
    lines.push(`页面地址：${snapshot.url || '(未知)'}`);
    for (const frame of snapshot.frames) {
      if (frame.elements.length === 0) continue;
      lines.push(frame.frameId === 0 ? '主文档元素：' : `子框架 ${frame.frameId} 元素：`);
      for (const element of frame.elements) {
        const ref = `t${snapshot.tabId}.f${frame.frameId}.r${element.ref}`;
        const label = element.text ? ` "${element.text.slice(0, 60)}"` : '';
        lines.push(`  [${ref}] ${element.role}${label}`);
      }
    }
    if (lines.length === 2) lines.push('（该页面没有可交互元素）');
    return lines.join('\n');
  };

  /** 在某个快照里定位引用对应的元素。 */
  const locate = (snapshot: TabSnapshot, frameId: number, ref: number): SnapshotElement | undefined => {
    const frame = snapshot.frames.find((item) => item.frameId === frameId);
    return frame?.elements.find((element) => element.ref === ref);
  };

  /**
   * 引用失效时的一次自愈：先在历史快照里找出这个引用原本指向什么，
   * 再重新快照，按角色与文本找回同一个元素。
   */
  const selfHeal = async (tabId: number, frameId: number, ref: number): Promise<SnapshotElement | undefined> => {
    const history = snapshots.get(tabId) ?? [];
    let role = '';
    let textValue = '';
    for (const snapshot of history) {
      const element = locate(snapshot, frameId, ref);
      if (element) {
        role = element.role;
        textValue = element.text;
        break;
      }
    }
    if (!role) return undefined;
    const fresh = await takeSnapshot(tabId);
    for (const frame of fresh.frames) {
      if (frame.frameId !== frameId) continue;
      for (const element of frame.elements) {
        if (element.role === role && element.text === textValue && element.text.length > 0) return element;
      }
    }
    return undefined;
  };

  const actOn = async (input: BrowserUseInput, sessionId: string): Promise<BrowserUseResult> => {
    const parsedRef = parseBrowserRef(input.ref ?? '');
    if (!parsedRef) return failure('引用格式无效，请使用快照给出的 t<tabId>.f<frameId>.r<ref>');
    requireLease(parsedRef.tabId, sessionId);
    const history = snapshots.get(parsedRef.tabId) ?? [];
    const latest = history[0];
    if (!latest || Date.now() - latest.at > SNAPSHOT_TTL_MS) {
      return failure('页面快照已过期，请重新执行 snapshot');
    }
    let element = locate(latest, parsedRef.frameId, parsedRef.ref);
    if (!element) element = await selfHeal(parsedRef.tabId, parsedRef.frameId, parsedRef.ref);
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
      const targetHistory = snapshots.get(targetRef.tabId) ?? [];
      const target = targetHistory[0] ? locate(targetHistory[0], targetRef.frameId, targetRef.ref) : undefined;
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

  const service: BrowserService = {
    isAvailable: () => enabled && host.connected,
    async execute(input, context) {
      if (!enabled) return failure('浏览器操控未启用。请在「设置 → 设备连接」中启用。');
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
            const tab = (await host.request('tabs.create', { url })) as Record<string, unknown>;
            const tabId = Number(tab.id);
            if (!Number.isInteger(tabId)) return failure('新建标签页失败');
            leases.set(tabId, { tabId, sessionId: context.sessionId, at: Date.now() });
            await ensureAttached(tabId);
            await showOverlay(tabId);
            return text(`已打开 ${url}\n标签页 id：${tabId}\n下一步：snapshot ${tabId} 读取页面元素。`);
          }
          case 'claim': {
            const tabId = input.tabId as number;
            const existing = leases.get(tabId);
            if (existing?.sessionId === context.sessionId) return text(`标签页 ${tabId} 已由本会话接管。`);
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
            const snapshot = await takeSnapshot(tabId);
            return text(renderSnapshot(snapshot));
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
            snapshots.delete(tabId);
            return text(`已停止对标签页 ${tabId} 的控制。`);
          }
          default:
            return failure(`不支持的浏览器命令：${input.command}`);
        }
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
    status() {
      const hostStatus = nativeHostStatus(paths, options.electronPath, shimPath);
      return {
        enabled,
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
      enabled = next;
      options.store?.write({ enabled: next });
      if (!next) {
        leases.clear();
        snapshots.clear();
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
      snapshots.clear();
    },
    releaseSession(sessionId) {
      for (const [tabId, lease] of leases) {
        if (lease.sessionId !== sessionId) continue;
        void host.request('overlay.hide', { tabId }).catch(() => undefined);
        void host.request('debugger.detach', { tabId }).catch(() => undefined);
        leases.delete(tabId);
        snapshots.delete(tabId);
      }
    },
  };

  return service;
}
