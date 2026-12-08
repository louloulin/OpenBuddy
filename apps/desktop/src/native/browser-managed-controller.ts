import { join } from 'node:path';
import type { BrowserManagedBackendStatus, BrowserProfileSummary } from '@openbuddy/protocol/browser-backend';
import type { BrowserBackendHost } from './browser-backend.js';
import type { BrowserUseStore } from './browser-settings.js';
import { createCdpClient, type CdpClient } from './browser-managed/cdp.js';
import { launchManagedChrome, findChrome, type ManagedChrome } from './browser-managed/chrome.js';
import { createBrowserProfileStore, type BrowserProfileStore } from './browser-managed/profiles.js';
import { createManagedBrowserHost, type ManagedBrowserHost } from './browser-managed-backend.js';

/**
 * 受管 Chrome 的控制器（20261207 BR-3 / BR-5）。
 *
 * 负责把「profile 注册表 + Chrome 进程 + CDP 客户端 + 受管宿主」串成一个后端：
 * - 同一时刻只运行一个受管实例；
 * - profile 增删改查复用 T2 的 `BrowserProfileStore`；
 * - 启动 / 停止的结果都收敛成 `BrowserManagedBackendStatus`，供设置页如实展示。
 *
 * 不持有策略：是否回退受管由 `browser-service` 依据 `resolveBrowserBackend` 决定。
 */

export interface BrowserManagedController extends BrowserBackendHost {
  readonly kind: 'managed';
  /** Chrome/Chromium 可执行文件是否存在（决定设置页是否展示档案管理）。 */
  installed(): boolean;
  /** 受管后端当前状态。 */
  status(): BrowserManagedBackendStatus;
  profiles(): BrowserProfileSummary[];
  createProfile(name?: string): BrowserProfileSummary;
  renameProfile(id: string, name: string): BrowserProfileSummary;
  deleteProfile(id: string): { removed: boolean };
  launch(options: { profileId?: string; headless?: boolean }): Promise<BrowserManagedBackendStatus>;
  stop(profileId?: string): Promise<BrowserManagedBackendStatus>;
  /** 连接断开（Chrome 退出 / CDP 关闭）时通知服务清租约与快照。 */
  onDisconnect(listener: () => void): () => void;
  /** 停止进程、关闭 CDP；退出时调用。 */
  dispose(): Promise<void>;
}

export interface BrowserManagedControllerOptions {
  userData: string;
  store: BrowserUseStore;
  /** 注入 Chrome 查找（测试用）。 */
  findChrome?: () => string | null;
  log?: (event: string, data: Record<string, unknown>) => void;
}

interface ActiveChrome {
  chrome: ManagedChrome;
  cdp: CdpClient;
  host: ManagedBrowserHost;
  profileId: string;
  headless: boolean;
}

const NOT_INSTALLED = 'Chrome/Chromium executable not found (set OPENBUDDY_CHROME_PATH to override).';
const NOT_RUNNING = 'Managed Chrome is not running.';

export function createBrowserManagedController(options: BrowserManagedControllerOptions): BrowserManagedController {
  const store: BrowserProfileStore = createBrowserProfileStore(options.userData);
  const log = options.log ?? (() => undefined);
  const find = options.findChrome ?? (() => findChrome());
  const disconnectListeners = new Set<() => void>();
  let active: ActiveChrome | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const installed = (): boolean => find() !== null;

  const notify = (): void => {
    for (const listener of disconnectListeners) {
      try {
        listener();
      } catch {
        // 清理回调异常不应影响退出流程。
      }
    }
  };

  const writeSettings = (patch: Record<string, unknown>): void => {
    options.store.write({ ...options.store.read(), ...patch });
  };

  const summary = (id: string, running: boolean): BrowserProfileSummary => {
    const profile = store.get(id);
    if (!profile) throw new Error(`profile_not_found: 未找到 profile（${id}）`);
    return { id: profile.id, label: profile.name, running: running && profile.id === active?.profileId };
  };

  const status = (): BrowserManagedBackendStatus => {
    const running = !!active && active.host.connected;
    const profileId = active?.profileId ?? options.store.read().managedProfileId;
    const ok = installed();
    return {
      available: running,
      installed: ok,
      running,
      ...(profileId ? { profileId } : {}),
      reason: running ? undefined : ok ? NOT_RUNNING : NOT_INSTALLED,
    } as BrowserManagedBackendStatus;
  };

  const resolveProfileId = (requested?: string): string => {
    if (requested) {
      if (!store.get(requested)) throw new Error(`profile_not_found: 未找到 profile（${requested}）`);
      return requested;
    }
    const remembered = options.store.read().managedProfileId;
    if (remembered && store.get(remembered)) return remembered;
    const first = store.list()[0];
    if (first) return first.id;
    return store.create().id;
  };

  const stopActive = async (): Promise<void> => {
    const current = active;
    active = null;
    if (!current) return;
    try {
      current.host.dispose();
    } catch {
      // 退订失败不影响进程关闭。
    }
    try {
      current.cdp.close();
    } catch {
      // 连接可能已断开。
    }
    await current.chrome.stop();
    notify();
  };

  const launch = (input: { profileId?: string; headless?: boolean }): Promise<BrowserManagedBackendStatus> => {
    const run = async (): Promise<BrowserManagedBackendStatus> => {
      const headless = input.headless ?? options.store.read().managedHeadless ?? false;
      const profileId = resolveProfileId(input.profileId);
      if (active && active.profileId === profileId && active.headless === headless && active.host.connected) {
        return status();
      }
      await stopActive();
      const chromePath = find();
      if (!chromePath) throw new Error(`chrome_not_found: ${NOT_INSTALLED}`);
      const profileDir = store.profileDir(profileId);
      const chrome = await launchManagedChrome({ chromePath, profileDir, headless, log });
      let cdp: CdpClient | undefined;
      try {
        cdp = createCdpClient({ url: chrome.wsUrl });
        const host = createManagedBrowserHost({
          cdp,
          userData: options.userData,
          downloadsDir: join(profileDir, 'downloads'),
          log,
        });
        await host.ready();
        active = { chrome, cdp, host, profileId, headless };
        store.touch(profileId);
        writeSettings({ managedProfileId: profileId, managedHeadless: headless });
      } catch (error) {
        cdp?.close();
        await chrome.stop();
        throw error;
      }
      chrome.onExit(() => {
        if (active?.chrome !== chrome) return;
        active = null;
        notify();
      });
      log('browser-managed', { state: 'launched', profileId, headless });
      return status();
    };
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };

  const stop = (profileId?: string): Promise<BrowserManagedBackendStatus> => {
    const run = async (): Promise<BrowserManagedBackendStatus> => {
      if (active && profileId && active.profileId !== profileId) return status();
      await stopActive();
      log('browser-managed', { state: 'stopped' });
      return status();
    };
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };

  return {
    kind: 'managed',
    get connected() {
      return !!active && active.host.connected;
    },
    installed,
    status,
    profiles() {
      const runningId = active?.profileId;
      return store.list().map((profile) => ({
        id: profile.id,
        label: profile.name,
        running: !!runningId && profile.id === runningId && !!active?.host.connected,
      }));
    },
    createProfile(name) {
      const profile = store.create(name);
      return { id: profile.id, label: profile.name, running: false };
    },
    renameProfile(id, name) {
      return summary(store.rename(id, name).id, true);
    },
    deleteProfile(id) {
      if (active?.profileId === id) {
        // 删除运行中的档案：先停进程再删目录（remove 会 rm -rf）。
        throw new Error('profile_running: 该档案正在使用中，请先停止受管 Chrome 再删除。');
      }
      return { removed: store.remove(id) };
    },
    launch,
    stop,
    onDisconnect(listener) {
      disconnectListeners.add(listener);
      return () => disconnectListeners.delete(listener);
    },
    request<T = unknown>(method: string, payload: Record<string, unknown> = {}): Promise<T> {
      if (!active || !active.host.connected) {
        return Promise.reject(new Error(`managed_not_running: ${installed() ? NOT_RUNNING : NOT_INSTALLED}`));
      }
      return active.host.request<T>(method, payload);
    },
    async dispose() {
      await stopActive();
    },
  };
}
