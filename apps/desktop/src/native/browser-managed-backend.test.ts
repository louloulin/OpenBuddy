// @vitest-environment node
/**
 * 受管后端子 frame 事件采集（20261209 BD-4）。
 *
 * `Target.setAutoAttach(flatten)` 之后，OOPIF / worker 各自有独立 session；
 * 这里验证它们的事件仍按所属标签页进入观察缓冲，且会话释放后不再误归属。
 */
import { describe, expect, it } from 'vitest';
import type { CdpClient } from './browser-managed/cdp.js';
import { createManagedBrowserHost } from './browser-managed-backend.js';

type Handler = (params: unknown, sessionId?: string) => void;

/** 只实现受管宿主用到的请求面；事件由测试显式 emit。 */
function fakeCdp() {
  const sent: Array<{ method: string; params?: Record<string, unknown>; sessionId?: string }> = [];
  const handlers = new Map<string, Set<Handler>>();
  const client: CdpClient = {
    closed: false,
    async send(method, params, sessionId) {
      sent.push({ method, params, ...(sessionId ? { sessionId } : {}) });
      if (method === 'Target.getTargets') return { targetInfos: [{ targetId: 'T1', type: 'page', url: 'https://x', title: 'x' }] };
      if (method === 'Target.attachToTarget') return { sessionId: 'S-main' };
      return {};
    },
    on(method, handler) {
      let set = handlers.get(method);
      if (!set) {
        set = new Set();
        handlers.set(method, set);
      }
      set.add(handler);
      return () => set!.delete(handler);
    },
    async attachToTarget() {
      return 'S-main';
    },
    close() {
      /* noop */
    },
  };
  const emit = (method: string, params: unknown, sessionId?: string) => {
    for (const handler of handlers.get(method) ?? []) handler(params, sessionId);
  };
  return { client, sent, emit };
}

const consoleEvent = (text: string) => ({ type: 'log', args: [{ value: text }] });

async function attachMainTab(host: ReturnType<typeof createManagedBrowserHost>) {
  const tabs = (await host.request('tabs.query')) as Array<{ id: number }>;
  const tabId = tabs[0]!.id;
  await host.request('debugger.attach', { tabId });
  return tabId;
}

const consoleTexts = async (host: ReturnType<typeof createManagedBrowserHost>, tabId: number) => {
  const entries = (await host.request('observe.read', { kind: 'console', tabId })) as Array<{ text: string }>;
  return entries.map((entry) => entry.text);
};

describe('受管后端：子 frame 事件采集', () => {
  it('子 session 建立后收到 setAutoAttach，事件按主标签页归位', async () => {
    const { client, sent, emit } = fakeCdp();
    const host = createManagedBrowserHost({ cdp: client, userData: '/tmp/ob-managed-subframe' });
    const tabId = await attachMainTab(host);

    emit('Runtime.consoleAPICalled', consoleEvent('main-log'), 'S-main');
    emit('Target.attachedToTarget', { sessionId: 'S-child', targetInfo: { type: 'iframe' } }, 'S-main');
    emit('Runtime.consoleAPICalled', consoleEvent('child-log'), 'S-child');

    const texts = await consoleTexts(host, tabId);
    // mapConsoleEvent 会把字符串参数序列化成带引号的文本，按包含匹配。
    expect(texts.some((text) => text.includes('main-log'))).toBe(true);
    expect(texts.some((text) => text.includes('child-log'))).toBe(true);
    // 子 session 上也应发起嵌套自动附加，深层事件才接得住。
    expect(sent.some((call) => call.method === 'Target.setAutoAttach' && call.sessionId === 'S-child')).toBe(true);
    host.dispose();
  });

  it('子 session 断开后事件不再归到该标签页，主会话断开后整个归属被清理', async () => {
    const { client, emit } = fakeCdp();
    const host = createManagedBrowserHost({ cdp: client, userData: '/tmp/ob-managed-subframe-2' });
    const tabId = await attachMainTab(host);

    emit('Target.attachedToTarget', { sessionId: 'S-child' }, 'S-main');
    emit('Target.detachedFromTarget', { sessionId: 'S-child' }, 'S-main');
    emit('Runtime.consoleAPICalled', consoleEvent('after-child-detach'), 'S-child');
    expect((await consoleTexts(host, tabId)).some((text) => text.includes('after-child-detach'))).toBe(false);

    emit('Target.detachedFromTarget', {}, 'S-main');
    emit('Runtime.consoleAPICalled', consoleEvent('after-main-detach'), 'S-main');
    expect((await consoleTexts(host, tabId)).some((text) => text.includes('after-main-detach'))).toBe(false);
    host.dispose();
  });

  it('嵌套子 session 继承同一标签页', async () => {
    const { client, emit } = fakeCdp();
    const host = createManagedBrowserHost({ cdp: client, userData: '/tmp/ob-managed-subframe-3' });
    const tabId = await attachMainTab(host);

    emit('Target.attachedToTarget', { sessionId: 'S-child' }, 'S-main');
    emit('Target.attachedToTarget', { sessionId: 'S-grandchild' }, 'S-child');
    emit('Runtime.consoleAPICalled', consoleEvent('grandchild-log'), 'S-grandchild');

    expect((await consoleTexts(host, tabId)).some((text) => text.includes('grandchild-log'))).toBe(true);
    host.dispose();
  });

  it('释放标签页后清掉子 session 归属，不把后续事件挂到旧标签页', async () => {
    const { client, emit } = fakeCdp();
    const host = createManagedBrowserHost({ cdp: client, userData: '/tmp/ob-managed-subframe-4' });
    const tabId = await attachMainTab(host);

    emit('Target.attachedToTarget', { sessionId: 'S-child' }, 'S-main');
    await host.request('debugger.detach', { tabId });
    emit('Runtime.consoleAPICalled', consoleEvent('late-log'), 'S-child');
    expect((await consoleTexts(host, tabId)).some((text) => text.includes('late-log'))).toBe(false);
    host.dispose();
  });
});
