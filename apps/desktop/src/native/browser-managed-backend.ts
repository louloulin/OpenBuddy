import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CdpClient } from './browser-managed/cdp.js';
import { FrameIdRegistry, TabIdRegistry } from './browser-managed/tabs.js';
import {
  buildSnapshotExpression,
  MAX_SNAPSHOT_ELEMENTS,
  parseFrameSnapshot,
} from './browser-managed/snapshot-script.js';
import {
  ObserveBuffers,
  mapConsoleEvent,
  mapExceptionEvent,
  mapNetworkResponse,
  mapDownloadProgress,
  normalizeObserveKind,
  parseDownloadBegin,
  type DownloadBeginInfo,
} from './browser-managed/observe-buffer.js';
import { runFrameAction } from './browser-managed/frame-actions.js';

/**
 * 受管 Chrome 后端（20261207 BR-3）。
 *
 * 把 CDP 包装成与扩展宿主等价的请求面（`tabs.*` / `debugger.*` / `frames.*` /
 * `observe.read`），这样 `browser-service` 的租约、快照、历史与闸门逻辑可以原样复用。
 * 本文件只做协议翻译，不持有策略：是否允许某个动作由上层决定。
 *
 * 稳定性约定：模型只看到数字 tabId / frameId；字符串 targetId / frameId 留在内部。
 * 快照引用仍是 `t<tabId>.f<frameId>.r<ref>`，由浏览器服务侧渲染。
 */

export interface ManagedBrowserHostOptions {
  /** 已连接的浏览器级 CDP 客户端（`launchManagedChrome` 之后创建）。 */
  cdp: CdpClient;
  /** 桌面数据目录；默认下载落到 `<userData>/browser-downloads`。 */
  userData: string;
  /** 下载目录；建议传受管 profile 的 `downloads` 子目录。 */
  downloadsDir?: string;
  /** 单帧注入快照的元素上限（1..300）。 */
  maxElements?: number;
  /** 每类观察缓冲容量（默认 500）。 */
  observeCapacity?: number;
  log?: (event: string, data: Record<string, unknown>) => void;
}

export interface ManagedBrowserHost {
  readonly connected: boolean;
  readonly downloadsDir: string;
  /** 配置下载行为；幂等，可重复调用。 */
  ready(): Promise<void>;
  /** 与扩展宿主同形的请求入口。 */
  request<T = unknown>(method: string, payload?: Record<string, unknown>): Promise<T>;
  /** 退订事件、清空内部映射；不关闭 CDP 连接（由 Chrome 生命周期负责）。 */
  dispose(): void;
}

interface TargetInfo {
  targetId?: string;
  type?: string;
  title?: string;
  url?: string;
}

interface FrameTreeFrame {
  id: string;
  url?: string;
  parentId?: string;
}

interface FrameTreeNode {
  frame: FrameTreeFrame;
  childFrames?: FrameTreeNode[];
}

interface FlatFrame {
  frame: FrameTreeFrame;
  parentId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function numberField(value: unknown, fallback?: number): number {
  const numeric = Number(value);
  if (Number.isInteger(numeric)) return numeric;
  if (fallback !== undefined) return fallback;
  throw new Error('managed_invalid_input: 需要整数参数');
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function flattenFrameTree(root: FrameTreeNode): FlatFrame[] {
  const flat: FlatFrame[] = [];
  const walk = (node: FrameTreeNode, parentId?: string) => {
    if (!node?.frame?.id) return;
    flat.push({ frame: node.frame, ...(parentId ? { parentId } : {}) });
    for (const child of node.childFrames ?? []) walk(child, node.frame.id);
  };
  walk(root);
  return flat;
}

export function createManagedBrowserHost(options: ManagedBrowserHostOptions): ManagedBrowserHost {
  const { cdp } = options;
  const downloadsDir = options.downloadsDir ?? join(options.userData, 'browser-downloads');
  const maxElements = options.maxElements ?? MAX_SNAPSHOT_ELEMENTS;
  const tabs = new TabIdRegistry();
  const frameRegs = new Map<number, FrameIdRegistry>();
  const frameTab = new Map<string, number>();
  const sessions = new Map<number, string>();
  const sessionTabs = new Map<string, number>();
  /**
   * 子 frame / worker 的 CDP session → 所属标签页（20261209 BD-4）。
   *
   * `Target.setAutoAttach` 把 OOPIF（跨进程 iframe）与 worker 挂成独立 session；
   * 它们的 console / network 事件带着自己的 sessionId，查不到标签页就会被记成
   * `tabId: undefined`，按会话读取时丢失。这里维持映射，并在 detach 时清理。
   */
  const childSessions = new Map<string, number>();
  const attaches = new Map<number, Promise<string>>();
  const observe = new ObserveBuffers(options.observeCapacity);
  const downloadInfo = new Map<string, DownloadBeginInfo>();
  const offs: Array<() => void> = [];
  const log = options.log ?? (() => undefined);
  const now = () => Date.now();
  let disposed = false;

  const track = (method: string, handler: (params: unknown, sessionId?: string) => void) => {
    offs.push(cdp.on(method, handler));
  };

  /** 把 CDP session 还原成模型可见的标签页编号：主文档会话在前，子 frame 会话在后。 */
  const tabForSession = (sessionId?: string): number | undefined => {
    if (!sessionId) return undefined;
    return sessionTabs.get(sessionId) ?? childSessions.get(sessionId);
  };

  /** 子 session 建立后即可采集事件；失败（受限页面 / 已销毁）不阻断浏览。 */
  const enableChildSession = (childSession: string) => {
    void Promise.allSettled([
      cdp.send('Runtime.enable', {}, childSession),
      cdp.send('Network.enable', {}, childSession),
      cdp.send('Page.enable', {}, childSession),
      // 嵌套 OOPIF：在子 session 上继续扁平自动附加，深层的 console / network 也能落进同一标签页。
      cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, childSession),
    ]);
  };

  // `Target.setAutoAttach(flatten)` 把 OOPIF / worker 挂成独立 session；这里登记归属，
  // 让它们的 console / pageErrors / network 按标签页归位，而不是丢掉 tabId。
  track('Target.attachedToTarget', (params, parentSession) => {
    const record = isRecord(params) ? params : {};
    const childSession = stringField(record.sessionId);
    if (!childSession || childSession === parentSession) return;
    const tabId = tabForSession(parentSession);
    if (tabId === undefined) return;
    childSessions.set(childSession, tabId);
    enableChildSession(childSession);
  });
  track('Target.detachedFromTarget', (params, parentSession) => {
    const record = isRecord(params) ? params : {};
    const childSession = stringField(record.sessionId);
    if (childSession) childSessions.delete(childSession);
    // 主会话被关闭（用户关掉标签页 / 页面崩溃）时，清掉它的映射与子会话，避免后续事件误归属。
    const tabId = parentSession ? sessionTabs.get(parentSession) : undefined;
    if (tabId !== undefined) {
      sessions.delete(tabId);
      sessionTabs.delete(parentSession!);
      frameRegs.delete(tabId);
      for (const [session, owner] of childSessions) if (owner === tabId) childSessions.delete(session);
    }
  });

  track('Runtime.consoleAPICalled', (params, sessionId) => {
    const mapped = mapConsoleEvent(params);
    observe.push('console', {
      at: now(),
      tabId: tabForSession(sessionId),
      ...mapped,
    });
  });
  track('Runtime.exceptionThrown', (params, sessionId) => {
    const mapped = mapExceptionEvent(params);
    observe.push('pageErrors', {
      at: now(),
      tabId: tabForSession(sessionId),
      ...mapped,
    });
  });
  track('Network.responseReceived', (params, sessionId) => {
    const mapped = mapNetworkResponse(params);
    observe.push('network', {
      at: now(),
      tabId: tabForSession(sessionId),
      ...mapped,
    });
  });
  track('Browser.downloadWillBegin', (params) => {
    const info = parseDownloadBegin(params);
    if (!info) return;
    const record = isRecord(params) ? params : {};
    const cdpFrameId = typeof record.frameId === 'string' ? record.frameId : undefined;
    const tabId = cdpFrameId ? frameTab.get(cdpFrameId) : undefined;
    downloadInfo.set(info.guid, { ...info, tabId });
    observe.push('downloads', {
      at: now(),
      level: 'start',
      text: `下载开始 ${info.filename}`.trim(),
      ...(info.url ? { url: info.url } : {}),
      ...(tabId === undefined ? {} : { tabId }),
    });
  });
  track('Browser.downloadProgress', (params) => {
    const record = isRecord(params) ? params : {};
    const guid = typeof record.guid === 'string' ? record.guid : '';
    if (!guid) return;
    const info = downloadInfo.get(guid);
    if (!info) return;
    const entry = mapDownloadProgress(params, info, downloadsDir);
    if (!entry) return;
    observe.push('downloads', entry);
    downloadInfo.delete(guid);
  });

  let configured: Promise<void> | undefined;
  const ready = (): Promise<void> => {
    if (configured) return configured;
    configured = (async () => {
      try {
        mkdirSync(downloadsDir, { recursive: true, mode: 0o700 });
      } catch {
        // 下载目录创建失败只影响归目录，不阻断浏览。
      }
      try {
        await cdp.send('Browser.setDownloadBehavior', {
          behavior: 'allow',
          downloadPath: downloadsDir,
          eventsEnabled: true,
        });
      } catch (error) {
        log('managed.downloads', { state: 'unavailable', message: toMessage(error) });
      }
    })();
    return configured;
  };

  const frameRegistry = (tabId: number): FrameIdRegistry => {
    let registry = frameRegs.get(tabId);
    if (!registry) {
      registry = new FrameIdRegistry();
      frameRegs.set(tabId, registry);
    }
    return registry;
  };

  const ensureSession = async (tabId: number): Promise<string> => {
    if (disposed) throw new Error('managed_backend_disposed: 受管后端已关闭');
    const existing = sessions.get(tabId);
    if (existing) return existing;
    const pending = attaches.get(tabId);
    if (pending) return pending;
    const targetId = tabs.targetFor(tabId);
    if (!targetId) throw new Error(`tab_not_found: 未找到标签页 ${tabId}`);
    const promise = (async () => {
      const sessionId = await cdp.attachToTarget(targetId);
      sessions.set(tabId, sessionId);
      sessionTabs.set(sessionId, tabId);
      // 观察通道与 frame 树需要的域；单个域失败（受限页面）不阻断其余能力。
      await Promise.allSettled([
        cdp.send('Runtime.enable', {}, sessionId),
        cdp.send('Network.enable', {}, sessionId),
        cdp.send('Page.enable', {}, sessionId),
        // 子 frame（OOPIF / worker）即使从 own session 也能自动附加，事件才能进观察通道。
        cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId),
      ]);
      return sessionId;
    })().finally(() => attaches.delete(tabId));
    attaches.set(tabId, promise);
    return promise;
  };

  const detach = async (tabId: number): Promise<boolean> => {
    const sessionId = sessions.get(tabId);
    sessions.delete(tabId);
    frameRegs.delete(tabId);
    // 标签页被释放时同时清掉子 session 归属，避免后续事件挂到已释放的标签页上。
    for (const [child, owner] of childSessions) if (owner === tabId) childSessions.delete(child);
    if (!sessionId) return false;
    sessionTabs.delete(sessionId);
    try {
      await cdp.send('Target.detachFromTarget', { sessionId });
    } catch {
      // 标签页可能已经被用户关掉。
    }
    return true;
  };

  const frameTree = async (session: string) => {
    const result = await cdp.send<{ frameTree?: FrameTreeNode }>('Page.getFrameTree', {}, session);
    const root = result?.frameTree;
    if (!root?.frame?.id) throw new Error('frame_tree_unavailable: 无法读取页面 frame 结构');
    const flat = flattenFrameTree(root);
    const parentMap = new Map<string, string>();
    for (const item of flat) if (item.parentId) parentMap.set(item.frame.id, item.parentId);
    return { rootId: root.frame.id, flat, parentMap };
  };

  const createContext = async (session: string, frameId: string): Promise<number> => {
    const world = await cdp.send<{ executionContextId?: number }>(
      'Page.createIsolatedWorld',
      { frameId, worldName: 'openbuddy' },
      session,
    );
    if (typeof world?.executionContextId !== 'number') {
      throw new Error('isolated_world_failed: 无法创建页面隔离世界');
    }
    return world.executionContextId;
  };

  const evaluateIn = async (session: string, contextId: number, expression: string): Promise<unknown> => {
    const result = await cdp.send<{ result?: { value?: unknown } }>(
      'Runtime.evaluate',
      { expression, contextId, returnByValue: true, awaitPromise: true },
      session,
    );
    return result?.result?.value;
  };

  const snapshotFrames = async (tabId: number, cap: number) => {
    const session = await ensureSession(tabId);
    const { rootId, flat } = await frameTree(session);
    const registry = frameRegistry(tabId);
    registry.bindRoot(rootId);
    const frames: Array<Record<string, unknown>> = [];
    for (const { frame } of flat) {
      try {
        const contextId = await createContext(session, frame.id);
        const value = await evaluateIn(session, contextId, buildSnapshotExpression(cap));
        const parsed = parseFrameSnapshot(value);
        if (!parsed) continue;
        frameTab.set(frame.id, tabId);
        frames.push({
          frameId: frame.id === rootId ? 0 : registry.toNumeric(frame.id),
          url: parsed.url || frame.url || '',
          title: parsed.title || '',
          elements: parsed.elements,
          truncated: parsed.truncated,
        });
      } catch (error) {
        if (frame.id === rootId) throw error;
        // 子 frame 可能已销毁或受策略限制：跳过，保留主文档结果。
      }
    }
    return frames;
  };

  const actInFrame = async (payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const tabId = numberField(payload.tabId);
    const frameId = numberField(payload.frameId, -1);
    const selector = stringField(payload.selector);
    const kind = stringField(payload.kind);
    const params = isRecord(payload.params) ? payload.params : {};
    if (!selector) return { ok: false, error: 'act requires a selector' };
    try {
      const session = await ensureSession(tabId);
      const { rootId, parentMap } = await frameTree(session);
      const registry = frameRegistry(tabId);
      registry.bindRoot(rootId);
      const cdpFrameId = frameId === 0 ? rootId : registry.toCdp(frameId);
      if (!cdpFrameId) return { ok: false, error: `frame_not_found: 未找到 frame ${frameId}` };
      return await runFrameAction(
        { cdp, session, rootId, parentMap, cdpFrameId, frameId },
        { selector, kind, params },
      );
    } catch (error) {
      return { ok: false, error: toMessage(error) };
    }
  };

  const request = async <T = unknown>(method: string, payload: Record<string, unknown> = {}): Promise<T> => {
    if (disposed) throw new Error('managed_backend_disposed: 受管后端已关闭');
    switch (method) {
      case 'hello':
      case 'native.hello':
      case 'native.status':
        return { extension: 'openbuddy-managed-cdp', managed: true } as T;
      case 'status':
        return { managed: true, connected: !cdp.closed, tabs: tabs.entries().length } as T;
      case 'tabs.query': {
        const result = await cdp.send<{ targetInfos?: TargetInfo[] }>('Target.getTargets', {});
        const infos = Array.isArray(result?.targetInfos) ? result.targetInfos : [];
        const list = infos
          .filter((info) => info.type === 'page' && typeof info.targetId === 'string')
          .filter((info) => !String(info.url ?? '').startsWith('devtools://'))
          .map((info) => ({
            id: tabs.idFor(info.targetId as string),
            title: info.title ?? '',
            url: info.url ?? '',
          }))
          .sort((a, b) => a.id - b.id);
        return list as T;
      }
      case 'tabs.create': {
        const url = stringField(payload.url) || 'about:blank';
        const created = await cdp.send<{ targetId?: string }>('Target.createTarget', { url });
        if (!created?.targetId) throw new Error('tabs_create_failed: 无法创建标签页');
        return { id: tabs.idFor(created.targetId), url, title: '' } as T;
      }
      case 'tabs.update': {
        const tabId = numberField(payload.tabId);
        const update = isRecord(payload.update) ? payload.update : {};
        const url = stringField(update.url);
        if (!url) throw new Error('tabs_update_unsupported: 目前只支持修改 url');
        const session = await ensureSession(tabId);
        await cdp.send('Page.navigate', { url }, session);
        return { id: tabId, url, title: '' } as T;
      }
      case 'tabs.remove': {
        const tabId = numberField(payload.tabId);
        const targetId = tabs.targetFor(tabId);
        await detach(tabId);
        if (targetId) {
          try {
            await cdp.send('Target.closeTarget', { targetId });
          } catch {
            // 标签页可能已被用户关闭。
          }
        }
        tabs.forget(tabId);
        return { removed: true } as T;
      }
      case 'debugger.attach': {
        await ensureSession(numberField(payload.tabId));
        return { attached: true } as T;
      }
      case 'debugger.detach': {
        await detach(numberField(payload.tabId));
        return { detached: true } as T;
      }
      case 'debugger.sendCommand': {
        const tabId = numberField(payload.tabId);
        const command = stringField(payload.command);
        if (!command) throw new Error('debugger_command_required: 需要 CDP 命令名');
        const params = isRecord(payload.params) ? payload.params : {};
        const session = await ensureSession(tabId);
        return (await cdp.send(command, params, session)) as T;
      }
      case 'frames.snapshot': {
        const tabId = numberField(payload.tabId);
        const cap = Number.isFinite(Number(payload.maxElements)) ? Number(payload.maxElements) : maxElements;
        return (await snapshotFrames(tabId, cap)) as T;
      }
      case 'frames.act':
        return (await actInFrame(payload)) as T;
      case 'observe.read': {
        const kind = normalizeObserveKind(stringField(payload.kind));
        const since = Number.isFinite(Number(payload.since)) ? Number(payload.since) : undefined;
        const tabId = Number.isInteger(Number(payload.tabId)) ? Number(payload.tabId) : undefined;
        return observe.read(kind, since, tabId) as T;
      }
      case 'downloads.cancel': {
        const guid = stringField(payload.guid) || stringField(payload.id);
        if (!guid) return { canceled: false } as T;
        try {
          await cdp.send('Browser.cancelDownload', { guid });
          downloadInfo.delete(guid);
          return { canceled: true } as T;
        } catch {
          return { canceled: false } as T;
        }
      }
      case 'overlay.show':
        return { shown: true, managed: true } as T;
      case 'overlay.hide':
        return { hidden: true, managed: true } as T;
      default:
        throw new Error(`unsupported_managed_command: ${method}`);
    }
  };

  // 创建即尝试配置下载目录；失败只记日志，不阻断浏览。
  void ready();

  return {
    get connected() {
      return !disposed && !cdp.closed;
    },
    downloadsDir,
    ready,
    request,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const off of offs.splice(0)) {
        try {
          off();
        } catch {
          // 退订失败不影响清理。
        }
      }
      sessions.clear();
      sessionTabs.clear();
      childSessions.clear();
      attaches.clear();
      frameRegs.clear();
      frameTab.clear();
      downloadInfo.clear();
      observe.clear();
    },
  };
}
