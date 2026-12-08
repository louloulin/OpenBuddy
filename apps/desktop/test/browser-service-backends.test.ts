import { describe, expect, it, vi } from 'vitest';
import type { BrowserExtensionHost } from '../src/native/browser-extension/host-server.js';
import type { BrowserManagedController } from '../src/native/browser-managed-controller.js';
import { createBrowserService, type BrowserServiceOptions } from '../src/native/browser-service.js';
import type { BrowserUseState, BrowserUseStore } from '../src/native/browser-settings.js';

const context = { sessionId: 's1', toolCallId: 't1' };

function fakeExtension(connected: boolean) {
  const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  const host = {
    connected,
    onConnectionChange: () => () => undefined,
    async request(method: string, payload: Record<string, unknown> = {}) {
      calls.push({ method, payload });
      throw new Error(`unexpected extension request ${method}`);
    },
  } as unknown as BrowserExtensionHost;
  return { host, calls };
}

function fakeManaged(running: boolean, installed = true) {
  const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  const state = { running, installed };
  const controller = {
    kind: 'managed',
    get connected() {
      return state.running;
    },
    installed: () => state.installed,
    status: () => ({
      available: state.running,
      installed: state.installed,
      running: state.running,
      ...(state.running ? {} : { reason: '受管 Chrome 尚未启动。' }),
    }),
    profiles: () => [{ id: '11111111-1111-4111-8111-111111111111', label: 'Chrome 1', running: state.running }],
    createProfile: (name?: string) => ({ id: '22222222-2222-4222-8222-222222222222', label: name ?? 'Chrome 2', running: false }),
    renameProfile: (id: string, name: string) => ({ id, label: name, running: false }),
    deleteProfile: () => ({ removed: true }),
    launch: vi.fn(async () => {
      state.running = true;
      return controller.status();
    }),
    stop: vi.fn(async () => {
      state.running = false;
      return controller.status();
    }),
    onDisconnect: () => () => undefined,
    dispose: vi.fn(async () => undefined),
    async request(method: string, payload: Record<string, unknown> = {}) {
      calls.push({ method, payload });
      if (method === 'tabs.query') return [{ id: 7, title: 'Managed', url: 'https://managed.example' }];
      throw new Error(`unexpected managed request ${method}`);
    },
  };
  return { controller: controller as unknown as BrowserManagedController, calls, state };
}

function memoryStore(initial: Partial<BrowserUseState> = {}): BrowserUseStore & { state: BrowserUseState; writes: number } {
  const store = {
    state: { enabled: true, restrictSites: false, sites: [], downloadsManaged: false, policy: 'required', ...initial } as BrowserUseState,
    writes: 0,
    read() {
      return store.state;
    },
    write(next: BrowserUseState) {
      store.state = next;
      store.writes += 1;
    },
  };
  return store;
}

function service(host: BrowserExtensionHost, overrides: Partial<BrowserServiceOptions> = {}) {
  return createBrowserService({
    host,
    userData: '/tmp/openbuddy-browser-test',
    socketPath: '/tmp/openbuddy-browser-test/host.sock',
    token: 'token',
    packaged: false,
    resourcesPath: '/tmp/resources',
    appPath: '/tmp/app',
    electronPath: '/tmp/app/OpenBuddy',
    ...overrides,
  });
}

/** 能真实接标签页的扩展桥：navigate 建标签、attach / overlay 成功、截图与观察带自身 tab 标记。 */
function leaseHost() {
  let nextTab = 100;
  const host = {
    connected: true,
    onConnectionChange: () => () => undefined,
    async request(method: string, payload: Record<string, unknown> = {}) {
      if (method === 'tabs.create') return { id: ++nextTab, url: payload.url, title: `T${nextTab}` };
      if (method === 'debugger.attach' || method === 'overlay.show' || method === 'overlay.hide' || method === 'debugger.detach') return {};
      if (method === 'debugger.sendCommand' && payload.command === 'Page.captureScreenshot') {
        return { data: Buffer.from(`tab-${payload.tabId}`).toString('base64') };
      }
      if (method === 'observe.read') return [{ at: 1, level: 'info', text: `obs-${payload.tabId}` }];
      throw new Error(`unexpected extension request ${method}`);
    },
  } as unknown as BrowserExtensionHost;
  return host;
}

describe('双后端策略（20261207 BR-3 / BR-5）', () => {
  it('required：扩展未连接时 fail-closed，并给出安装引导；历史标注 extension', async () => {
    const { host } = fakeExtension(false);
    const browser = service(host);
    const result = await browser.execute({ command: 'status' }, context);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('需要 Chrome 扩展');
    expect(browser.history()[0]).toMatchObject({ command: 'status', backend: 'extension', ok: false });
    // 开关开启即注册工具（可用性由 execute 解析），否则安装引导不可达。
    expect(browser.isAvailable()).toBe(true);
  });

  it('allow-cdp：扩展未连接时只读命令回退已启动的受管 Chrome，历史标注 managed', async () => {
    const { host } = fakeExtension(false);
    const managed = fakeManaged(true);
    const browser = service(host, { managed: managed.controller, store: memoryStore({ policy: 'allow-cdp' }) });
    const result = await browser.execute({ command: 'tabs' }, context);
    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toContain('#7');
    expect(managed.calls.map((call) => call.method)).toContain('tabs.query');
    expect(browser.history()[0]).toMatchObject({ command: 'tabs', backend: 'managed', ok: true });
    expect(browser.isAvailable()).toBe(true);
  });

  it('preferred：扩展未连接且只读回退目标尚未启动时给出启动引导', async () => {
    const { host } = fakeExtension(false);
    const managed = fakeManaged(false, true);
    const browser = service(host, { managed: managed.controller, store: memoryStore({ policy: 'preferred' }) });
    const result = await browser.execute({ command: 'status' }, context);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('尚未启动');
    expect(browser.history()[0]).toMatchObject({ command: 'status', backend: 'managed', ok: false });
  });

  it('preferred：写操作在扩展未连接时拒绝回退受管', async () => {
    const { host } = fakeExtension(false);
    const managed = fakeManaged(true);
    const browser = service(host, { managed: managed.controller, store: memoryStore({ policy: 'preferred' }) });
    const result = await browser.execute({ command: 'navigate', url: 'https://example.com' }, context);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('写操作');
    expect(managed.calls).toHaveLength(0);
  });

  it('backends 汇总策略、双后端状态与 profile 摘要', () => {
    const { host } = fakeExtension(false);
    const managed = fakeManaged(false, true);
    const browser = service(host, { managed: managed.controller, store: memoryStore({ policy: 'allow-cdp' }) });
    const state = browser.backends();
    expect(state.policy).toBe('allow-cdp');
    expect(state.status.extension.available).toBe(false);
    expect(state.status.extension.reason).toBeTruthy();
    expect(state.status.managed).toMatchObject({ installed: true, running: false, available: false });
    expect(state.profiles[0]?.label).toBe('Chrome 1');
  });

  it('setPolicy 持久化并由 unavailability 反映出新策略', () => {
    const { host } = fakeExtension(false);
    const store = memoryStore();
    const browser = service(host, { store });
    expect(browser.setPolicy('allow-cdp').policy).toBe('allow-cdp');
    expect(store.state.policy).toBe('allow-cdp');
    expect(store.writes).toBeGreaterThan(0);
  });

  it('关闭开关时同时停止受管 Chrome', () => {
    const { host } = fakeExtension(false);
    const managed = fakeManaged(true);
    const browser = service(host, { managed: managed.controller, store: memoryStore({ policy: 'allow-cdp' }) });
    browser.setEnabled(false);
    expect(vi.mocked(managed.controller.stop)).toHaveBeenCalled();
  });

  it('mirror / history 按会话隔离，右侧浏览器舱不串台', async () => {
    const browser = service(leaseHost(), { store: memoryStore() });

    await browser.execute({ command: 'navigate', url: 'https://a.example' }, { sessionId: 's1', toolCallId: 't1' });
    await browser.execute({ command: 'navigate', url: 'https://b.example' }, { sessionId: 's2', toolCallId: 't2' });

    // 历史按会话过滤：s1 只看得到自己的 navigate。
    expect(browser.history('s1').every((step) => step.sessionId === 's1')).toBe(true);
    expect(browser.history('s1').map((step) => step.command)).toEqual(['navigate']);
    expect(browser.history('s2').every((step) => step.sessionId === 's2')).toBe(true);
    expect(browser.history()).toHaveLength(2);

    // 镜像优先该会话的租约，不返回别的会话的标签页。
    const first = await browser.mirror('s1');
    const second = await browser.mirror('s2');
    expect(first.available).toBe(true);
    expect(second.available).toBe(true);
    expect(first.tabId).toBe(101);
    expect(second.tabId).toBe(102);
    expect(first.url).toBe('https://a.example');
    expect(second.url).toBe('https://b.example');
  });

  it('会话没有租约时镜像不回退到别的会话', async () => {
    const browser = service(leaseHost(), { store: memoryStore() });
    await browser.execute({ command: 'navigate', url: 'https://a.example' }, { sessionId: 's1', toolCallId: 't1' });

    const none = await browser.mirror('s-other');
    expect(none.available).toBe(false);
    expect(none.tabId).toBeUndefined();
    expect(none.reason).toContain('本会话还没有受控标签页');
    // 不传会话仍是全局视图（「浏览器活动」页用）。
    expect((await browser.mirror()).available).toBe(true);
  });

  it('observe 只能读本会话接管的标签页', async () => {
    const browser = service(leaseHost(), { store: memoryStore() });
    await browser.execute({ command: 'navigate', url: 'https://a.example' }, { sessionId: 's1', toolCallId: 't1' });
    await browser.execute({ command: 'navigate', url: 'https://b.example' }, { sessionId: 's2', toolCallId: 't2' });

    const mine = await browser.execute({ command: 'observe', kind: 'console', tabId: 101 }, { sessionId: 's1', toolCallId: 't3' });
    expect(mine.isError).toBeUndefined();
    expect(mine.content[0]?.text).toContain('obs-101');

    const denied = await browser.execute({ command: 'observe', kind: 'console', tabId: 102 }, { sessionId: 's1', toolCallId: 't4' });
    expect(denied.isError).toBe(true);
    expect(denied.content[0]?.text).toContain('另一个会话');
  });

  it('按会话停止只释放本会话，计数也按会话', async () => {
    const browser = service(leaseHost(), { store: memoryStore() });
    await browser.execute({ command: 'navigate', url: 'https://a.example' }, { sessionId: 's1', toolCallId: 't1' });
    await browser.execute({ command: 'navigate', url: 'https://b.example' }, { sessionId: 's2', toolCallId: 't2' });
    expect(browser.status('s1').leasedTabs).toBe(1);
    expect(browser.status('s2').leasedTabs).toBe(1);

    browser.stopAll('s1');
    expect(browser.status('s1').leasedTabs).toBe(0);
    expect(browser.status('s2').leasedTabs).toBe(1);
    expect(browser.status().leasedTabs).toBe(1);
    expect((await browser.mirror('s1')).available).toBe(false);
    expect((await browser.mirror('s2')).available).toBe(true);
  });

  it('claim 遇到别的会话已接管的标签页时拒绝静默抢占', async () => {
    const browser = service(leaseHost(), { store: memoryStore(), confirm: async () => true });
    await browser.execute({ command: 'navigate', url: 'https://a.example' }, { sessionId: 's1', toolCallId: 't1' });
    // s2 尝试接管 s1 的 101：应被拒，租约仍归 s1。
    const result = await browser.execute({ command: 'claim', tabId: 101 }, { sessionId: 's2', toolCallId: 't2' });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('另一个任务');
    expect((await browser.mirror('s1')).tabId).toBe(101);
    expect((await browser.mirror('s2')).available).toBe(false);
  });
});

describe('同一会话多受控标签页（20261208 BD-1）', () => {
  it('镜像返回本会话全部标签页（最近接管在前），可按 tabId 切换', async () => {
    const browser = service(leaseHost(), { store: memoryStore() });
    await browser.execute({ command: 'navigate', url: 'https://a.example' }, { sessionId: 's1', toolCallId: 't1' });
    await browser.execute({ command: 'navigate', url: 'https://b.example' }, { sessionId: 's1', toolCallId: 't2' });

    const view = await browser.mirror('s1');
    expect(view.tabId).toBe(102);
    expect(view.tabs).toHaveLength(2);
    expect(view.tabs?.[0]?.tabId).toBe(102);
    expect(view.tabs?.map((tab) => tab.tabId).sort()).toEqual([101, 102]);
    expect(view.tabs?.[0]).toMatchObject({ tabId: 102, url: 'https://b.example' });

    const pinned = await browser.mirror('s1', 101);
    expect(pinned.available).toBe(true);
    expect(pinned.tabId).toBe(101);
    expect(pinned.url).toBe('https://a.example');
    expect(pinned.image).toBe(`data:image/png;base64,${Buffer.from('tab-101').toString('base64')}`);
  });

  it('tabId 不属于本会话时拒绝，绝不回退到别的会话画面', async () => {
    const browser = service(leaseHost(), { store: memoryStore() });
    await browser.execute({ command: 'navigate', url: 'https://a.example' }, { sessionId: 's1', toolCallId: 't1' });
    await browser.execute({ command: 'navigate', url: 'https://b.example' }, { sessionId: 's2', toolCallId: 't2' });

    // 102 属于 s2：s1 指定 102 必须拒绝，而不是截到 s2 的画面。
    const denied = await browser.mirror('s1', 102);
    expect(denied.available).toBe(false);
    expect(denied.reason).toContain('不属于本会话');
    expect(denied.tabId).toBeUndefined();
    expect(denied.image).toBeUndefined();
    expect(denied.tabs?.map((tab) => tab.tabId)).toEqual([101]);

    // s2 自己仍旧可以镜像 102。
    expect((await browser.mirror('s2', 102)).tabId).toBe(102);
  });

  it('历史按会话各自限量，A 不会挤掉 B', async () => {
    const browser = service(leaseHost(), { store: memoryStore() });
    for (let i = 0; i < 101; i += 1) {
      await browser.execute({ command: 'status' }, { sessionId: 's1', toolCallId: `t-${i}` });
    }
    await browser.execute({ command: 'status' }, { sessionId: 's2', toolCallId: 't-s2' });

    expect(browser.history('s1')).toHaveLength(100); // 超出后只保留本会话最近 100 条
    expect(browser.history('s2')).toHaveLength(1); // s2 不被 s1 的 100+ 条挤掉
  });

  it('releaseSession 清空该会话历史，其它会话不受影响', async () => {
    const browser = service(leaseHost(), { store: memoryStore() });
    await browser.execute({ command: 'navigate', url: 'https://a.example' }, { sessionId: 's1', toolCallId: 't1' });
    await browser.execute({ command: 'navigate', url: 'https://b.example' }, { sessionId: 's2', toolCallId: 't2' });

    browser.releaseSession('s1');
    expect(browser.history('s1')).toHaveLength(0);
    expect(browser.history('s2')).toHaveLength(1);
    expect((await browser.mirror('s1')).available).toBe(false);
    expect((await browser.mirror('s2')).available).toBe(true);
  });
});
