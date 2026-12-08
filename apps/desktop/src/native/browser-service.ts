import type { BrowserBackend, BrowserHistoryStep, BrowserMirrorFrame, BrowserPolicy, BrowserUseCommand, BrowserUseInput, BrowserUsePort, BrowserUseResult } from '@openbuddy/protocol/browser-use';
import { BROWSER_USE_OBSERVE_COMMANDS, parseBrowserRef, resolveBrowserBackend } from '@openbuddy/protocol/browser-use';
import { DEFAULT_BROWSER_POLICY, type BrowserBackendState, type BrowserProfileSummary } from '@openbuddy/protocol/browser-backend';
import type { BrowserExtensionHost } from './browser-extension/host-server.js';
import { createBrowserExtensionBackend } from './browser-extension-backend.js';
import type { BrowserManagedController } from './browser-managed-controller.js';
import { BrowserGuard, type BrowserGuardState } from './browser-guard.js';
import { BrowserHistory } from './browser-history.js';
import { BrowserSnapshots } from './browser-snapshot.js';
import { landDownload } from './browser-download.js';
import type { BrowserUseState, BrowserUseStore } from './browser-settings.js';
export type { BrowserGuardState, BrowserRuntimeSettings } from './browser-guard.js';
export type { BrowserBackendState } from '@openbuddy/protocol/browser-backend';

/**
 * 浏览器操控的桌面宿主实现（20261206 BR-4 / 20261207 BR-3 / BR-5）。
 *
 * 能力来自两个同形的后端：用户 Chrome 里的 OpenBuddy 扩展，或桌面自起的受管 Chrome。
 * 本文件只做：策略解析（`resolveBrowserBackend`）、租约、快照、历史、站点闸门、
 * 镜像、停止与释放；报文怎么走由 `browser-backend.ts` 的适配器负责。
 *
 * 四条硬约束：
 * - **fail-closed**：策略不允许的后端不会被悄悄使用，拒绝时给出真实原因与下一步。
 * - **租约隔离**：标签页按会话租用，别的会话不能碰；接管用户已有的标签页要先本机确认。
 * - **引用不猜**：模型只能用快照给出的引用；引用失效时明确报错，并允许一次自愈。
 * - **可见可中断**：受控标签页上常驻叠加层（受管后端为 no-op），用户随时可以叫停。
 */

const READ_ONLY = new Set<string>(BROWSER_USE_OBSERVE_COMMANDS);
const DISABLED_REASON = '浏览器操控未启用。请在「设置 → 设备连接」中启用。';
const REQUIRED_REASON =
  '需要 Chrome 扩展：浏览器扩展未连接。请先在 Chrome 中安装并启用 OpenBuddy 扩展，再在「设置 → 设备连接 → 浏览器」里登记本机宿主。';

export interface BrowserServiceOptions {
  host: BrowserExtensionHost;
  /** 受管 Chrome 控制器；桌面主进程提供，测试可缺省。 */
  managed?: BrowserManagedController;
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
  /** 开关 / 站点 / 下载 / 策略的持久化存储；缺省时只在内存里生效。 */
  store?: BrowserUseStore;
  log?: (event: string, data: Record<string, unknown>) => void;
}

interface TabLease {
  tabId: number;
  sessionId: string;
  backend: BrowserBackend;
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

export interface BrowserService extends BrowserUsePort {
  /** 执行历史（最新在前，最多 100 条）；供「浏览器活动」时间线回放。可按会话过滤。 */
  history(sessionId?: string): BrowserHistoryStep[];
  /** 受控标签页的实时镜像（只读截图）；没有受控标签页时返回原因。优先该会话的租约。 */
  mirror(sessionId?: string): Promise<BrowserMirrorFrame>;
  execute(input: BrowserUseInput, context: { sessionId: string; toolCallId: string; signal?: AbortSignal }): Promise<BrowserUseResult>;
  /** 传入 sessionId 时 `leasedTabs` 只统计该会话（右侧舱用），不传为全局。 */
  status(sessionId?: string): BrowserStatus;
  /** 双后端状态 + 三档策略 + 受管 profile 摘要。 */
  backends(): BrowserBackendState;
  setPolicy(policy: BrowserPolicy): BrowserBackendState;
  profiles(): BrowserProfileSummary[];
  createProfile(name?: string): BrowserProfileSummary;
  renameProfile(id: string, name: string): BrowserProfileSummary;
  deleteProfile(id: string): { removed: boolean };
  launchManaged(options: { profileId?: string; headless?: boolean }): Promise<BrowserBackendState>;
  stopManaged(profileId?: string): Promise<BrowserBackendState>;
  setEnabled(enabled: boolean): BrowserStatus;
  installHost(): { manifestFile: string; launcherFile: string };
  /** 传入 sessionId 时只停该会话的租约；不传则停全部（含受管 Chrome，供退出/禁用用）。 */
  stopAll(sessionId?: string): void;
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
  const extension = createBrowserExtensionBackend({
    host: options.host,
    userData: options.userData,
    socketPath: options.socketPath,
    token: options.token,
    packaged: options.packaged,
    resourcesPath: options.resourcesPath,
    appPath: options.appPath,
    electronPath: options.electronPath,
    log: options.log,
  });
  const managed = options.managed;
  const leases = new Map<number, TabLease>();
  // 快照请求按标签页当前租约的后端路由：同一个服务里既有扩展标签页也有受管标签页。
  const snaps = new BrowserSnapshots((method, payload) => {
    const tabId = Number(payload.tabId);
    const backend = Number.isInteger(tabId) ? leases.get(tabId)?.backend ?? 'extension' : 'extension';
    return backendHost(backend).request(method, payload);
  });
  const history = new BrowserHistory();
  let settings: BrowserUseState = options.store?.read() ?? {
    enabled: true,
    restrictSites: false,
    sites: [],
    downloadsManaged: false,
    policy: DEFAULT_BROWSER_POLICY,
  };
  let policy: BrowserPolicy = settings.policy;
  const persist = (patch: Partial<BrowserUseState>): void => {
    settings = { ...settings, ...patch };
    options.store?.write(settings);
  };
  const guard = new BrowserGuard(settings, (state) =>
    persist({ enabled: state.enabled, restrictSites: state.restrictSites, sites: state.sites, downloadsManaged: state.downloadsManaged }),
  );

  const availability = () => ({ extension: extension.available(), managed: managed?.connected === true });
  const backendHost = (backend: BrowserBackend) => {
    if (backend === 'managed') {
      if (!managed) throw new Error('not_implemented: 受管浏览器后端未提供');
      return managed;
    }
    return extension;
  };
  const intendedBackend = (command: BrowserUseCommand): BrowserBackend => {
    const decision = resolveBrowserBackend(command, policy, availability());
    if (decision.backend) return decision.backend;
    // fail-closed：把这一步归到策略正在等待的后端，便于时间线解释为什么没执行。
    if (policy === 'required' || (policy === 'preferred' && !READ_ONLY.has(command))) return 'extension';
    return 'managed';
  };
  const noBackendReason = (command: BrowserUseCommand): string => {
    if (policy === 'required') return REQUIRED_REASON;
    if (policy === 'preferred' && !READ_ONLY.has(command)) {
      return `当前策略为「优先（只读可回退）」：${command} 属于写操作，扩展未连接时不会回退受管浏览器。请先连接 OpenBuddy 扩展，或改用只读观察。`;
    }
    if (!managed) return '当前策略允许回退受管浏览器，但当前宿主没有提供受管 Chrome 后端。';
    if (!managed.installed()) {
      return '当前策略允许回退受管浏览器，但本机未找到 Chrome。请安装 Chrome（或设置 OPENBUDDY_CHROME_PATH），再到「设置 → 设备连接 → 浏览器 → 执行后端」启动受管实例。';
    }
    return '当前策略允许回退受管浏览器，但受管 Chrome 尚未启动。请在「设置 → 设备连接 → 浏览器 → 执行后端」中创建并启动受管 Chrome，或先连接 Chrome 扩展。';
  };

  // 连接断开：该后端的租约与快照全部失效，避免模型拿着旧引用继续操作。
  const dropBackend = (backend: BrowserBackend): void => {
    for (const [tabId, lease] of leases) {
      if (lease.backend !== backend) continue;
      leases.delete(tabId);
      snaps.clear(tabId);
      history.forgetTab(tabId);
    }
    if (!leases.size) snaps.clearAll();
  };
  extension.onConnectionChange((connected) => {
    if (!connected) dropBackend('extension');
  });
  managed?.onDisconnect(() => dropBackend('managed'));

  const ensureAttached = async (backend: BrowserBackend, tabId: number): Promise<void> => {
    await backendHost(backend).request('debugger.attach', { tabId });
  };

  const showOverlay = async (backend: BrowserBackend, tabId: number): Promise<void> => {
    try {
      await backendHost(backend).request('overlay.show', { tabId, label: 'OpenBuddy 正在控制此标签页' });
    } catch {
      // 叠加层只是提示（受管后端是 no-op），失败不阻断动作。
    }
  };

  const requireLease = (tabId: number, sessionId: string): TabLease => {
    const lease = leases.get(tabId);
    if (!lease) throw new Error('该标签页尚未被本会话接管，请先执行 navigate，或在用户确认后执行 claim');
    if (lease.sessionId !== sessionId) throw new Error('该标签页属于另一个会话');
    return lease;
  };

  const activeLease = (sessionId: string): TabLease | undefined => {
    // 同一会话可能有多个标签页：取最近接管的那个，镜像/默认操作才对得上模型的最新动作。
    let found: TabLease | undefined;
    for (const lease of leases.values()) {
      if (lease.sessionId === sessionId && (!found || lease.at >= found.at)) found = lease;
    }
    return found;
  };

  const firstLease = (): TabLease | undefined => leases.values().next().value as TabLease | undefined;

  /** 写入新租约前清理同号但不同后端的旧租约，避免扩展/受管 tabId 命名空间碰撞时互相覆盖。 */
  const evictOtherBackend = (tabId: number, backend: BrowserBackend): void => {
    const prev = leases.get(tabId);
    if (!prev || prev.backend === backend) return;
    leases.delete(tabId);
    snaps.clear(tabId);
    history.forgetTab(tabId);
    void backendHost(prev.backend).request('debugger.detach', { tabId }).catch(() => undefined);
  };

  const actOn = async (input: BrowserUseInput, sessionId: string): Promise<BrowserUseResult> => {
    const parsedRef = parseBrowserRef(input.ref ?? '');
    if (!parsedRef) return failure('引用格式无效，请使用快照给出的 t<tabId>.f<frameId>.r<ref>');
    const lease = requireLease(parsedRef.tabId, sessionId);
    const host = backendHost(lease.backend);
    const latest = snaps.latest(parsedRef.tabId);
    if (!snaps.isFresh(latest)) return failure('页面快照已过期，请重新执行 snapshot');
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
    const { result, backend } = await runCommand(input, context);
    history.recordStep(input, context.sessionId, result, backend);
    return result;
  };

  const runCommand = async (
    input: BrowserUseInput,
    context: { sessionId: string; toolCallId: string; signal?: AbortSignal },
  ): Promise<{ result: BrowserUseResult; backend: BrowserBackend }> => {
    const command = input.command as BrowserUseCommand;
    const decision = resolveBrowserBackend(command, policy, availability());
    const backend = decision.backend ?? intendedBackend(command);
    if (!guard.enabled) return { result: failure(DISABLED_REASON), backend };
    if (!decision.backend) return { result: failure(noBackendReason(command)), backend };
    const host = backendHost(decision.backend);
    try {
      switch (input.command) {
        case 'status': {
          const current = service.status();
          const managedStatus = managed?.status();
          const managedText = managedStatus
            ? `；受管 Chrome：${managedStatus.running ? '运行中' : managedStatus.installed ? '未启动' : '未安装'}`
            : '';
          return { result: text(`浏览器扩展：${current.connected ? '已连接' : '未连接'}；受控标签页：${current.leasedTabs}${managedText}`), backend };
        }
        case 'tabs': {
          const tabs = (await host.request('tabs.query', { query: {} })) as unknown as Array<Record<string, unknown>>;
          const lines = (tabs ?? [])
            .filter((tab) => typeof tab.id === 'number')
            .map((tab) => `#${tab.id} ${String(tab.title ?? '(无标题)')} — ${String(tab.url ?? '')}`);
          return { result: text(lines.length ? lines.join('\n') : '没有可用的标签页'), backend };
        }
        case 'navigate': {
          const url = input.url ?? '';
          const siteBlocked = guard.blockReason(url);
          if (siteBlocked) return { result: failure(siteBlocked), backend };
          const tab = (await host.request('tabs.create', { url })) as Record<string, unknown>;
          const tabId = Number(tab.id);
          if (!Number.isInteger(tabId)) return { result: failure('新建标签页失败'), backend };
          evictOtherBackend(tabId, decision.backend!);
          leases.set(tabId, { tabId, sessionId: context.sessionId, backend: decision.backend!, at: Date.now() });
          history.setMeta(tabId, { url: String(tab.url ?? url), title: typeof tab.title === 'string' ? tab.title : undefined });
          await ensureAttached(decision.backend!, tabId);
          await showOverlay(decision.backend!, tabId);
          return { result: text(`已打开 ${url}\n标签页 id：${tabId}\n下一步：snapshot ${tabId} 读取页面元素。`), backend };
        }
        case 'claim': {
          const tabId = input.tabId as number;
          const existing = leases.get(tabId);
          if (existing?.sessionId === context.sessionId) return { result: text(`标签页 ${tabId} 已由本会话接管。`), backend };
          // 同一后端里已被别的任务接管：不静默抢占，避免在途动作落到别人的标签页。
          if (existing && existing.backend === decision.backend) {
            return { result: failure('该标签页已被另一个任务接管。请先在那个任务里停止，或换一个标签页。'), backend };
          }
          // 白名单开启时，接管的标签页也必须在名单里；拿不到地址就 fail-closed。
          if (guard.restrict) {
            const tabs = (await host.request('tabs.query', { query: {} })) as unknown as Array<Record<string, unknown>>;
            const target = (tabs ?? []).find((tab) => Number(tab.id) === tabId);
            const siteBlocked = guard.blockReason(typeof target?.url === 'string' ? target.url : '');
            if (siteBlocked) return { result: failure(siteBlocked), backend };
          }
          const confirmed = options.confirm
            ? await options.confirm('允许 OpenBuddy 接管这个标签页？', `OpenBuddy 想要接管标签页 ${tabId}。接管后它可以读取页面内容并执行点击、输入等动作。你可以随时用扩展图标或页面上的「停止」按钮收回控制。`)
            : false;
          if (!confirmed) return { result: failure('用户拒绝了接管该标签页。'), backend };
          evictOtherBackend(tabId, decision.backend!);
          leases.set(tabId, { tabId, sessionId: context.sessionId, backend: decision.backend!, at: Date.now() });
          await ensureAttached(decision.backend!, tabId);
          await showOverlay(decision.backend!, tabId);
          return { result: text(`已接管标签页 ${tabId}。下一步：snapshot ${tabId} 读取页面元素。`), backend };
        }
        case 'snapshot': {
          const tabId = input.tabId ?? activeLease(context.sessionId)?.tabId;
          if (tabId === undefined) return { result: failure('没有受控标签页。请先执行 navigate，或在 snapshot 里指定 tabId。'), backend };
          const lease = requireLease(tabId, context.sessionId);
          await ensureAttached(lease.backend, tabId);
          const snapshot = await snaps.take(tabId);
          history.setMeta(tabId, { url: snapshot.url, title: snapshot.title });
          return { result: text(snaps.render(snapshot)), backend: lease.backend };
        }
        case 'act':
          return { result: await actOn(input, context.sessionId), backend };
        case 'observe': {
          // 观察同样受租约约束：只能读本会话接管的标签页，不能枚举并读取别人的 console/网络。
          const lease = input.tabId === undefined ? activeLease(context.sessionId) : requireLease(input.tabId, context.sessionId);
          if (!lease) return { result: failure('没有受控标签页。请先执行 navigate，或在 observe 里指定本会话接管的 tabId。'), backend };
          const entries = (await backendHost(lease.backend).request('observe.read', {
            kind: input.kind,
            since: input.since ?? 0,
            tabId: lease.tabId,
          })) as unknown as Array<Record<string, unknown>>;
          const lines = (entries ?? []).map((entry) => {
            const at = typeof entry.at === 'number' ? new Date(entry.at).toISOString() : '';
            return `${at} ${String(entry.level ?? '')} ${String(entry.text ?? '')}`.trim();
          });
          return { result: text(lines.length ? lines.join('\n') : '没有新的观察记录'), backend: lease.backend };
        }
        case 'screenshot': {
          const tabId = input.tabId as number;
          const lease = requireLease(tabId, context.sessionId);
          await ensureAttached(lease.backend, tabId);
          const shot = (await host.request('debugger.sendCommand', {
            tabId,
            command: 'Page.captureScreenshot',
            params: { format: 'png' },
          })) as { data?: string; bytes?: Buffer; mime?: string } | undefined;
          if (!shot) return { result: failure('截图失败'), backend: lease.backend };
          if (shot.bytes) {
            return { result: { content: [{ type: 'image', data: shot.bytes.toString('base64'), mimeType: shot.mime ?? 'image/png' }] }, backend: lease.backend };
          }
          if (typeof shot.data === 'string') {
            return { result: { content: [{ type: 'image', data: shot.data, mimeType: 'image/png' }] }, backend: lease.backend };
          }
          return { result: failure('截图失败：扩展没有返回图像数据'), backend: lease.backend };
        }
        case 'stop': {
          const tabId = input.tabId as number;
          const lease = requireLease(tabId, context.sessionId);
          const leaseHost = backendHost(lease.backend);
          try {
            await leaseHost.request('overlay.hide', { tabId });
          } catch {
            // 叠加层可能本来就没显示。
          }
          try {
            await leaseHost.request('debugger.detach', { tabId });
          } catch {
            // 标签页可能已经被用户关掉。
          }
          leases.delete(tabId);
          snaps.clear(tabId);
          history.forgetTab(tabId);
          return { result: text(`已停止对标签页 ${tabId} 的控制。`), backend: lease.backend };
        }
        default:
          return { result: failure(`不支持的浏览器命令：${input.command}`), backend };
      }
    } catch (error) {
      return { result: failure(error instanceof Error ? error.message : String(error)), backend };
    }
  };

  // ---- 用户中断回传（BR-4）与受控下载落地（BR-7）：扩展主动上报的事件 ----
  let userStopHandler: ((info: BrowserUserStop) => void) | undefined;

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
      backend: lease?.backend ?? 'extension',
    });
    options.log?.('browser-extension', { state: 'download-landed', path: landing, managed: guard.downloadsManaged });
    return { path: landing };
  };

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
    history.forgetTab(tabId);
    if (!lease) {
      options.log?.('browser-extension', { state: 'user-stop-ignored', tabId });
      return undefined;
    }
    const source = typeof payload.source === 'string' ? payload.source : 'overlay';
    history.recordUserStop(lease.sessionId, tabId, lease.backend);
    options.log?.('browser-extension', { state: 'user-stop', tabId, sessionId: lease.sessionId, source });
    userStopHandler?.({ tabId, sessionId: lease.sessionId, source });
    return undefined;
  };

  const backends = (): BrowserBackendState => ({
    policy,
    status: {
      extension: extension.available()
        ? { available: true }
        : { available: false, reason: extension.statusReason() },
      managed: managed?.status() ?? {
        available: false,
        installed: false,
        running: false,
        reason: 'Managed Chrome backend is not provided by this host (desktop only).',
      },
    },
    profiles: managed?.profiles() ?? [],
  });

  const requireManaged = (): BrowserManagedController => {
    if (!managed) throw new Error('not_implemented: 受管浏览器后端未提供');
    return managed;
  };

  const service: BrowserService = {
    // 注册门槛只看「功能是否开启」：后端当前可用性留给 execute 解析，
    // 这样 required + 扩展未连接时模型仍能拿到明确的安装引导，而不是工具消失。
    isAvailable: () => guard.enabled,
    unavailableReason: () => {
      if (!guard.enabled) return DISABLED_REASON;
      if (extension.available()) return '';
      if (policy === 'required') return REQUIRED_REASON;
      return noBackendReason('status');
    },
    execute: executeWithHistory,
    history(sessionId) {
      return history.list(sessionId);
    },
    async mirror(sessionId) {
      if (!guard.enabled) return { available: false, reason: DISABLED_REASON };
      // 会话级视图只认本会话的租约，绝不回退到别的会话（否则 B 的舱会显示 A 的页面）。
      const lease = sessionId ? activeLease(sessionId) : firstLease();
      if (!lease) {
        if (!extension.available() && managed?.connected !== true) return { available: false, reason: noBackendReason('snapshot') };
        return { available: false, reason: sessionId ? '本会话还没有受控标签页。模型打开或接管标签页后，这里会显示实时镜像。' : '没有受控标签页。模型打开或接管标签页后，这里会显示实时镜像。' };
      }
      const tabId = lease.tabId;
      const meta = history.meta(tabId);
      // 截图必须走租约所属后端：用策略决策挑后端会截到另一后端的同号标签页。
      const host = backendHost(lease.backend);
      try {
        await ensureAttached(lease.backend, tabId);
        // await 期间租约可能被停止或被其它会话接管：复核后再返回，避免瞬时串台。
        if (leases.get(tabId) !== lease) return { available: false, reason: '该标签页已释放或转由其它任务接管', tabId, url: meta?.url, title: meta?.title };
        const shot = (await host.request('debugger.sendCommand', {
          tabId,
          command: 'Page.captureScreenshot',
          params: { format: 'png' },
        })) as { data?: string; bytes?: Buffer; mime?: string } | undefined;
        const base64 = shot?.bytes ? shot.bytes.toString('base64') : typeof shot?.data === 'string' ? shot.data : undefined;
        if (!base64) return { available: false, reason: '截图失败：后端没有返回图像数据', tabId, url: meta?.url, title: meta?.title };
        // 超过上限时省略图像（协议约定），不按字符截断 base64，避免出现解不出来的半张图。
        const image = base64.length > 1_500_000 ? undefined : `data:${shot?.mime ?? 'image/png'};base64,${base64}`;
        return { available: true, tabId, url: meta?.url, title: meta?.title, ...(image ? { image } : {}), at: Date.now() };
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
    status(sessionId) {
      const info = extension.info();
      return {
        enabled: guard.enabled,
        connected: extension.available(),
        extensionVersion: extension.extensionVersion(),
        nativeHostInstalled: info.nativeHostInstalled,
        nativeHostCurrent: info.nativeHostCurrent,
        nativeHostManifest: info.nativeHostManifest,
        extensionDirectory: info.extensionDirectory,
        shimPath: info.shimPath,
        leasedTabs: sessionId ? [...leases.values()].filter((lease) => lease.sessionId === sessionId).length : leases.size,
      };
    },
    backends,
    setPolicy(next) {
      policy = next;
      persist({ policy: next });
      return backends();
    },
    profiles: () => managed?.profiles() ?? [],
    createProfile: (name) => requireManaged().createProfile(name),
    renameProfile: (id, name) => requireManaged().renameProfile(id, name),
    deleteProfile: (id) => requireManaged().deleteProfile(id),
    async launchManaged(input) {
      await requireManaged().launch(input);
      return backends();
    },
    async stopManaged(profileId) {
      await requireManaged().stop(profileId);
      return backends();
    },
    setEnabled(next) {
      guard.setEnabled(next);
      if (!next) {
        for (const tabId of leases.keys()) history.forgetTab(tabId);
        leases.clear();
        snaps.clearAll();
        void managed?.stop().catch(() => undefined);
      }
      return service.status();
    },
    installHost() {
      return extension.installHost();
    },
    stopAll(sessionId) {
      for (const [tabId, lease] of [...leases]) {
        if (sessionId && lease.sessionId !== sessionId) continue;
        const host = backendHost(lease.backend);
        void host.request('overlay.hide', { tabId }).catch(() => undefined);
        void host.request('debugger.detach', { tabId }).catch(() => undefined);
        leases.delete(tabId);
        snaps.clear(tabId);
        history.forgetTab(tabId);
      }
      // 按会话停止时保留受管 Chrome 进程，避免影响其它会话；全局停止才收掉。
      if (sessionId) return;
      leases.clear();
      snaps.clearAll();
      void managed?.stop().catch(() => undefined);
    },
    releaseSession(sessionId) {
      for (const [tabId, lease] of leases) {
        if (lease.sessionId !== sessionId) continue;
        const host = backendHost(lease.backend);
        void host.request('overlay.hide', { tabId }).catch(() => undefined);
        void host.request('debugger.detach', { tabId }).catch(() => undefined);
        leases.delete(tabId);
        snaps.clear(tabId);
        history.forgetTab(tabId);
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
