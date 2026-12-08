import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BlobAssembler, decodeLines, encodeLine } from '../src/native/browser-extension/protocol.js';
import { BrowserExtensionHost } from '../src/native/browser-extension/host-server.js';
import { createBrowserService } from '../src/native/browser-service.js';
import { createBrowserUseStore } from '../src/native/browser.js';
import type { BrowserExtensionHost as HostType } from '../src/native/browser-extension/host-server.js';
import type { BrowserUseInput } from '@openbuddy/protocol/browser-use';

/** 一个假的扩展桥：按方法名返回预置结果，并记录调用。 */
function fakeHost(handlers: Record<string, (payload: Record<string, unknown>) => unknown>, connected = true) {
  const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  const listeners = new Set<(connected: boolean) => void>();
  const host = {
    connected,
    onConnectionChange(listener: (connected: boolean) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async request(method: string, payload: Record<string, unknown> = {}) {
      calls.push({ method, payload });
      const handler = handlers[method];
      if (!handler) throw new Error(`no handler for ${method}`);
      return handler(payload);
    },
  } as unknown as HostType;
  return { host, calls };
}

const context = { sessionId: 's1', toolCallId: 't1' };

function service(host: HostType, overrides: Partial<Parameters<typeof createBrowserService>[0]> = {}) {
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

describe('bridge protocol', () => {
  it('splits NDJSON lines and keeps the remainder', () => {
    const { envelopes, rest } = decodeLines('{"id":"1","method":"hello"}\n{"id":"2","method":"sta');
    expect(envelopes).toEqual([{ id: '1', method: 'hello' }]);
    expect(rest).toBe('{"id":"2","method":"sta');
  });

  it('reports a broken line instead of throwing', () => {
    const { envelopes } = decodeLines('not json\n');
    expect(envelopes[0]?.ok).toBe(false);
  });

  it('reassembles a blob and verifies its sha256', () => {
    const assembler = new BlobAssembler();
    const bytes = Buffer.from('a'.repeat(1000));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    assembler.begin({ blobId: 'b1', totalSize: bytes.byteLength, sha256, mime: 'image/png' });
    assembler.chunk({ blobId: 'b1', base64: bytes.subarray(0, 500).toString('base64') });
    assembler.chunk({ blobId: 'b1', base64: bytes.subarray(500).toString('base64') });
    const assembled = assembler.end({ blobId: 'b1' });
    expect(assembled?.bytes.byteLength).toBe(1000);
    expect(assembled?.mime).toBe('image/png');
  });

  it('drops a blob whose digest does not match', () => {
    const assembler = new BlobAssembler();
    const bytes = Buffer.from('hello');
    assembler.begin({ blobId: 'b2', totalSize: bytes.byteLength, sha256: 'f'.repeat(64) });
    assembler.chunk({ blobId: 'b2', base64: bytes.toString('base64') });
    expect(assembler.end({ blobId: 'b2' })).toBeUndefined();
  });
});

describe('browser extension host', () => {
  it('rejects a connection that does not present the handshake token', async () => {
    const host = new BrowserExtensionHost({ socketPath: '/tmp/openbuddy-browser-test/host.sock', token: 'right' });
    await host.start();
    try {
      const { connect } = await import('node:net');
      const socket = connect({ path: '/tmp/openbuddy-browser-test/host.sock' });
      const seen: string[] = [];
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => seen.push(chunk));
      socket.write(encodeLine({ id: 'x', method: 'host.hello', payload: { token: 'wrong' } }));
      await new Promise((resolve) => setTimeout(resolve, 120));
      socket.destroy();
      expect(host.connected).toBe(false);
      expect(seen.join('')).toContain('invalid handshake token');
    } finally {
      await host.stop();
    }
  });

  it('buffers the extension hello that arrives before the handshake', async () => {
    const host = new BrowserExtensionHost({ socketPath: '/tmp/openbuddy-browser-test/host.sock', token: 'right' });
    await host.start();
    try {
      const { connect } = await import('node:net');
      const socket = connect({ path: '/tmp/openbuddy-browser-test/host.sock' });
      let buffer = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => { buffer += chunk; });
      // 扩展先开口（extension.hello），垫片的握手后到；这不应把连接掐断。
      socket.write(encodeLine({ id: 'e1', method: 'extension.hello', payload: { extension: 'openbuddy-browser-control' } }));
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(host.connected).toBe(false);
      socket.write(encodeLine({ id: 'h', method: 'host.hello', payload: { token: 'right' } }));
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(host.connected).toBe(true);
      expect(buffer).not.toContain('handshake required');
      socket.destroy();
    } finally {
      await host.stop();
    }
  });

  it('answers a request once the handshake succeeded', async () => {
    const host = new BrowserExtensionHost({ socketPath: '/tmp/openbuddy-browser-test/host.sock', token: 'right' });
    await host.start();
    try {
      const { connect } = await import('node:net');
      const socket = connect({ path: '/tmp/openbuddy-browser-test/host.sock' });
      let buffer = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => { buffer += chunk; });
      socket.write(encodeLine({ id: 'h', method: 'host.hello', payload: { token: 'right' } }));
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(host.connected).toBe(true);
      const pending = host.request('tabs.query', { query: {} });
      await new Promise((resolve) => setTimeout(resolve, 80));
      const { envelopes } = decodeLines(buffer);
      const request = envelopes.find((envelope) => envelope.method === 'tabs.query');
      expect(request?.id).toBeTruthy();
      socket.write(encodeLine({ id: request!.id!, ok: true, result: [{ id: 7 }] }));
      await expect(pending).resolves.toEqual([{ id: 7 }]);
      socket.destroy();
    } finally {
      await host.stop();
    }
  });

  it('forwards an unsolicited extension.user_stop to the event handler', async () => {
    const host = new BrowserExtensionHost({ socketPath: '/tmp/openbuddy-browser-test/host.sock', token: 'right' });
    const seen: Array<{ method?: string; payload?: unknown }> = [];
    host.setEventHandler((envelope) => seen.push(envelope));
    await host.start();
    try {
      const { connect } = await import('node:net');
      const socket = connect({ path: '/tmp/openbuddy-browser-test/host.sock' });
      socket.setEncoding('utf8');
      socket.write(encodeLine({ id: 'h', method: 'host.hello', payload: { token: 'right' } }));
      await new Promise((resolve) => setTimeout(resolve, 80));
      socket.write(encodeLine({ method: 'extension.user_stop', payload: { tabId: 42, source: 'overlay' } }));
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(seen).toHaveLength(1);
      expect(seen[0].method).toBe('extension.user_stop');
      expect(seen[0].payload).toEqual({ tabId: 42, source: 'overlay' });
      socket.destroy();
    } finally {
      await host.stop();
    }
  });
});

describe('browser service', () => {
  it('fails closed when the extension is not connected', async () => {
    const { host } = fakeHost({}, false);
    const browser = service(host);
    // 工具注册只看开关；后端可用性在 execute 时解析，确保安装引导可达。
    expect(browser.isAvailable()).toBe(true);
    const result = await browser.execute({ command: 'status' }, context);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('未连接');
    browser.setEnabled(false);
    expect(browser.isAvailable()).toBe(false);
  });

  it('navigates, leases the tab and shows the overlay', async () => {
    const { host, calls } = fakeHost({
      'tabs.create': () => ({ id: 42, url: 'https://example.com' }),
      'debugger.attach': () => ({ attached: true }),
      'overlay.show': () => ({ shown: true }),
    });
    const browser = service(host);
    const result = await browser.execute({ command: 'navigate', url: 'https://example.com' }, context);
    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toContain('42');
    expect(calls.map((call) => call.method)).toEqual(['tabs.create', 'debugger.attach', 'overlay.show']);
    expect(browser.status().leasedTabs).toBe(1);
  });

  it('refuses to touch a tab that the session does not hold', async () => {
    const { host } = fakeHost({});
    const browser = service(host);
    const result = await browser.execute({ command: 'snapshot', tabId: 99 }, context);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('尚未被本会话接管');
  });

  it('keeps a tab lease inside the session that took it', async () => {
    const { host } = fakeHost({
      'tabs.create': () => ({ id: 42 }),
      'debugger.attach': () => ({ attached: true }),
      'overlay.show': () => ({ shown: true }),
      'frames.snapshot': () => [{ frameId: 0, url: 'https://example.com', title: 'Ex', elements: [{ ref: 1, role: 'button', text: 'Go', selector: '#go' }] }],
    });
    const browser = service(host);
    await browser.execute({ command: 'navigate', url: 'https://example.com' }, context);
    const other = await browser.execute({ command: 'snapshot', tabId: 42 }, { sessionId: 's2', toolCallId: 't2' });
    expect(other.isError).toBe(true);
    expect(other.content[0]?.text).toContain('另一个会话');
  });

  it('用户在页面 / 弹窗点停止后释放租约并通知取消（BR-4 用户中断回传）', async () => {
    const { host } = fakeHost({
      'tabs.create': () => ({ id: 42 }),
      'debugger.attach': () => ({ attached: true }),
      'overlay.show': () => ({ shown: true }),
      'frames.snapshot': () => [{ frameId: 0, url: 'https://example.com', title: '示例页', elements: [] }],
    });
    const browser = service(host);
    const stops: Array<{ tabId: number; sessionId: string; source: string }> = [];
    browser.setUserStopHandler((info) => stops.push(info));
    await browser.execute({ command: 'navigate', url: 'https://example.com' }, context);
    // 先快照一次，让 tabMeta 记住标题 / 地址，历史条目能带上。
    await browser.execute({ command: 'snapshot', tabId: 42 }, context);
    expect(browser.status().leasedTabs).toBe(1);

    browser.handleExtensionEvent({ method: 'extension.user_stop', payload: { tabId: 42, source: 'overlay' } });

    expect(browser.status().leasedTabs).toBe(0);
    expect(stops).toEqual([{ tabId: 42, sessionId: 's1', source: 'overlay' }]);
    // 活动时间线里留下一条「用户停止」（最新一条）。
    expect(browser.history()[0]).toMatchObject({ command: 'stop', action: 'user-stop', tabId: 42, sessionId: 's1', ok: true });
    // 停止后模型再用这个标签页会被拒绝（引用已失效）。
    const after = await browser.execute({ command: 'snapshot', tabId: 42 }, context);
    expect(after.isError).toBe(true);
    expect(after.content[0]?.text).toContain('尚未被本会话接管');
  });

  it('用户停止一个没有租约的标签页时不误伤别的会话', async () => {
    const { host } = fakeHost({});
    const browser = service(host);
    const stops: unknown[] = [];
    browser.setUserStopHandler((info) => stops.push(info));
    browser.handleExtensionEvent({ method: 'extension.user_stop', payload: { tabId: 999, source: 'overlay' } });
    browser.handleExtensionEvent({ method: 'extension.user_stop', payload: { tabId: 'not-a-number' } });
    browser.handleExtensionEvent({ method: 'extension.other', payload: { tabId: 1 } });
    expect(stops).toEqual([]);
  });

  it('turns a snapshot into stable references and acts on one of them', async () => {
    const { host, calls } = fakeHost({
      'tabs.create': () => ({ id: 42 }),
      'debugger.attach': () => ({ attached: true }),
      'overlay.show': () => ({ shown: true }),
      'frames.snapshot': () => [{ frameId: 0, url: 'https://example.com', title: 'Ex', elements: [{ ref: 1, role: 'button', text: 'Go', selector: '#go' }] }],
      'frames.act': () => ({ ok: true, message: 'Clicked' }),
    });
    const browser = service(host);
    await browser.execute({ command: 'navigate', url: 'https://example.com' }, context);
    const snapshot = await browser.execute({ command: 'snapshot', tabId: 42 }, context);
    expect(snapshot.content[0]?.text).toContain('[t42.f0.r1]');
    const acted = await browser.execute({ command: 'act', ref: 't42.f0.r1', action: 'click' }, context);
    expect(acted.isError).toBeUndefined();
    const act = calls.find((call) => call.method === 'frames.act');
    expect(act?.payload).toMatchObject({ tabId: 42, frameId: 0, selector: '#go', kind: 'click' });
  });

  it('rejects a reference that no snapshot produced', async () => {
    const { host } = fakeHost({
      'tabs.create': () => ({ id: 42 }),
      'debugger.attach': () => ({ attached: true }),
      'overlay.show': () => ({ shown: true }),
      'frames.snapshot': () => [{ frameId: 0, url: 'https://example.com', title: 'Ex', elements: [] }],
    });
    const browser = service(host);
    await browser.execute({ command: 'navigate', url: 'https://example.com' }, context);
    await browser.execute({ command: 'snapshot', tabId: 42 }, context);
    const acted = await browser.execute({ command: 'act', ref: 't42.f0.r9', action: 'click' }, context);
    expect(acted.isError).toBe(true);
    expect(acted.content[0]?.text).toContain('引用已失效');
  });

  it('asks for confirmation before claiming a tab the user already opened', async () => {
    const confirm = vi.fn(async () => false);
    const { host, calls } = fakeHost({ 'debugger.attach': () => ({ attached: true }) });
    const browser = service(host, { confirm });
    const refused = await browser.execute({ command: 'claim', tabId: 5 }, context);
    expect(confirm).toHaveBeenCalled();
    expect(refused.isError).toBe(true);
    expect(calls).toHaveLength(0);

    const allowed = service(host, { confirm: async () => true });
    const claimed = await allowed.execute({ command: 'claim', tabId: 5 }, context);
    expect(claimed.isError).toBeUndefined();
    expect(allowed.status().leasedTabs).toBe(1);
  });

  it('releases every tab a session held', async () => {
    const { host, calls } = fakeHost({
      'tabs.create': () => ({ id: 42 }),
      'debugger.attach': () => ({ attached: true }),
      'overlay.show': () => ({ shown: true }),
      'overlay.hide': () => ({ hidden: true }),
      'debugger.detach': () => ({ detached: true }),
    });
    const browser = service(host);
    await browser.execute({ command: 'navigate', url: 'https://example.com' }, context);
    browser.releaseSession('s1');
    expect(browser.status().leasedTabs).toBe(0);
    expect(calls.some((call) => call.method === 'debugger.detach')).toBe(true);
  });

  it('reports a screenshot as image content', async () => {
    const { host } = fakeHost({
      'tabs.create': () => ({ id: 42 }),
      'debugger.attach': () => ({ attached: true }),
      'overlay.show': () => ({ shown: true }),
      'debugger.sendCommand': () => ({ data: 'aGVsbG8=' }),
    });
    const browser = service(host);
    await browser.execute({ command: 'navigate', url: 'https://example.com' }, context);
    const shot = await browser.execute({ command: 'screenshot', tabId: 42 }, context);
    expect(shot.content[0]?.type).toBe('image');
    expect(shot.content[0]?.type === 'image' ? shot.content[0].mimeType : '').toBe('image/png');
  });

  it('never sends a browser action when the switch is off', async () => {
    const { host, calls } = fakeHost({});
    const browser = service(host);
    browser.setEnabled(false);
    const result = await browser.execute({ command: 'tabs' } as BrowserUseInput, context);
    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });
});

describe('浏览器执行历史（UI-2）', () => {
  it('记录 navigate / snapshot / act / screenshot；填写内容只记长度', async () => {
    const { host } = fakeHost({
      'tabs.create': () => ({ id: 42, url: 'https://example.com', title: 'Ex' }),
      'debugger.attach': () => ({ attached: true }),
      'overlay.show': () => ({ shown: true }),
      'frames.snapshot': () => [
        { frameId: 0, url: 'https://example.com/p', title: 'Page', elements: [{ ref: 1, role: 'textbox', text: '', selector: '#q' }] },
      ],
      'frames.act': () => ({ ok: true, message: 'Filled' }),
      'debugger.sendCommand': () => ({ data: 'aGVsbG8=' }),
    });
    const browser = service(host);
    await browser.execute({ command: 'navigate', url: 'https://example.com' }, context);
    await browser.execute({ command: 'snapshot', tabId: 42 }, context);
    await browser.execute({ command: 'act', ref: 't42.f0.r1', action: 'fill', value: 'secret input' }, context);
    await browser.execute({ command: 'screenshot', tabId: 42 }, context);

    const history = browser.history();
    expect(history).toHaveLength(4);
    // 最新在前。
    expect(history[0].command).toBe('screenshot');
    expect(history[0].image).toMatch(/^data:image\/png;base64,/);
    expect(history[0].url).toBe('https://example.com/p');
    const fill = history.find((step) => step.action === 'fill');
    expect(fill?.textLength).toBe('secret input'.length);
    // 用户输入不落历史。
    expect(JSON.stringify(history)).not.toContain('secret input');
    expect(history[history.length - 1].command).toBe('navigate');
    expect(history[history.length - 1].url).toBe('https://example.com');
  });

  it('失败也记录，错误截断到 200 字', async () => {
    const { host } = fakeHost({
      'tabs.create': () => ({ id: 42 }),
      'debugger.attach': () => ({ attached: true }),
      'overlay.show': () => ({ shown: true }),
      'frames.snapshot': () => [{ frameId: 0, url: 'https://example.com', title: 'Ex', elements: [] }],
    });
    const browser = service(host);
    await browser.execute({ command: 'navigate', url: 'https://example.com' }, context);
    await browser.execute({ command: 'snapshot', tabId: 42 }, context);
    const failed = await browser.execute({ command: 'act', ref: 't42.f0.r99', action: 'click' }, context);
    expect(failed.isError).toBe(true);
    const top = browser.history()[0];
    expect(top.ok).toBe(false);
    expect(top.error && top.error.length <= 200).toBe(true);
    expect(top.action).toBe('click');
  });

  it('未连接 / 未启用时的失败也如实记录', async () => {
    const { host } = fakeHost({}, false);
    const browser = service(host);
    await browser.execute({ command: 'status' }, context);
    expect(browser.history()[0]).toMatchObject({ command: 'status', ok: false });
  });
});

describe('浏览器实时镜像（UI-1）', () => {
  it('没有受控标签页时返回真实原因，不返回假图', async () => {
    const { host } = fakeHost({});
    const browser = service(host);
    const frame = await browser.mirror();
    expect(frame.available).toBe(false);
    expect(frame.reason).toContain('没有受控标签页');
    expect(frame.image).toBeUndefined();
  });

  it('已接管标签页时返回只读截图与地址', async () => {
    const { host } = fakeHost({
      'tabs.create': () => ({ id: 42, url: 'https://example.com', title: '示例页' }),
      'debugger.attach': () => ({ attached: true }),
      'overlay.show': () => ({ shown: true }),
      'debugger.sendCommand': () => ({ data: 'aGVsbG8=' }),
    });
    const browser = service(host);
    await browser.execute({ command: 'navigate', url: 'https://example.com' }, context);
    const frame = await browser.mirror();
    expect(frame.available).toBe(true);
    expect(frame.tabId).toBe(42);
    expect(frame.url).toBe('https://example.com');
    expect(frame.title).toBe('示例页');
    expect(frame.image).toMatch(/^data:image\/png;base64,/);
  });

  it('扩展未连接时说明原因', async () => {
    const { host } = fakeHost({}, false);
    const browser = service(host);
    const frame = await browser.mirror();
    expect(frame.available).toBe(false);
    expect(frame.reason).toContain('未连接');
  });
});

describe('站点授权与受控下载（BR-7）', () => {
  const dirs: string[] = [];
  const tempDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'openbuddy-br7-'));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('开启站点限制后，未授权站点被拒绝；授权后可导航，撤销后再次拒绝', async () => {
    const { host, calls } = fakeHost({
      'tabs.create': () => ({ id: 42, url: 'https://example.com' }),
      'debugger.attach': () => ({ attached: true }),
      'overlay.show': () => ({ shown: true }),
    });
    const browser = service(host);
    browser.setSiteRestriction(true);
    expect(browser.sites().restrict).toBe(true);

    const blocked = await browser.execute({ command: 'navigate', url: 'https://example.com' }, context);
    expect(blocked.isError).toBe(true);
    expect(blocked.content[0]?.text).toContain('browser_site_not_authorized');
    expect(calls.some((call) => call.method === 'tabs.create')).toBe(false);

    const granted = browser.grantSite('example.com');
    expect(granted.sites).toContain('https://example.com');
    const opened = await browser.execute({ command: 'navigate', url: 'https://example.com/page' }, context);
    expect(opened.isError).toBeUndefined();
    expect(browser.status().leasedTabs).toBe(1);

    browser.revokeSite('https://example.com');
    browser.stopAll();
    const again = await browser.execute({ command: 'navigate', url: 'https://example.com' }, context);
    expect(again.isError).toBe(true);
  });

  it('站点限制下，接管不在白名单里的标签页会被拒绝', async () => {
    const { host } = fakeHost({
      'tabs.query': () => [
        { id: 5, url: 'https://blocked.example/account', title: 'Blocked' },
        { id: 6, url: 'https://ok.example/', title: 'OK' },
      ],
      'debugger.attach': () => ({ attached: true }),
      'overlay.show': () => ({ shown: true }),
    });
    const browser = service(host, { confirm: async () => true });
    browser.setSiteRestriction(true);
    const denied = await browser.execute({ command: 'claim', tabId: 5 }, context);
    expect(denied.isError).toBe(true);
    expect(denied.content[0]?.text).toContain('browser_site_not_authorized');

    browser.grantSite('https://ok.example');
    const allowed = await browser.execute({ command: 'claim', tabId: 6 }, context);
    expect(allowed.isError).toBeUndefined();
    expect(browser.status().leasedTabs).toBe(1);
  });

  it('受控下载：默认只回报落点；开启归目录后把文件移进 browser-downloads 并留痕', async () => {
    const userData = tempDir();
    const source = join(userData, 'report.csv');
    writeFileSync(source, 'a,b\n1,2\n');
    const { host } = fakeHost({});
    const browser = service(host, { userData });
    expect(browser.setDownloadsManaged(false).downloadsManaged).toBe(false);
    const plain = browser.handleExtensionEvent({
      id: 'd1',
      method: 'extension.download_completed',
      payload: { filename: source, url: 'https://example.com/report.csv', tabId: 42 },
    }) as { path: string };
    expect(plain).toEqual({ path: source });
    expect(existsSync(source)).toBe(true);

    browser.setDownloadsManaged(true);
    const managed = browser.handleExtensionEvent({
      id: 'd2',
      method: 'extension.download_completed',
      payload: { filename: source, url: 'https://example.com/report.csv', tabId: 42 },
    }) as { path: string };
    expect(managed.path).toContain(join('browser-downloads', 'report.csv'));
    expect(readFileSync(managed.path, 'utf8')).toContain('1,2');
    expect(existsSync(source)).toBe(false);

    const step = browser.history()[0];
    expect(step).toMatchObject({ command: 'download', action: 'managed', ok: true });
  });

  it('host-server 会把带 id 的事件处理结果回写给扩展', async () => {
    const socketPath = join(tempDir(), 'host.sock');
    const host = new BrowserExtensionHost({ socketPath, token: 'right' });
    host.setEventHandler(() => ({ path: '/managed/report.csv' }));
    await host.start();
    try {
      const { connect } = await import('node:net');
      const socket = connect({ path: socketPath });
      let buffer = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => { buffer += chunk; });
      socket.write(encodeLine({ id: 'h', method: 'host.hello', payload: { token: 'right' } }));
      await new Promise((resolve) => setTimeout(resolve, 80));
      socket.write(encodeLine({ id: 'd1', method: 'extension.download_completed', payload: { filename: '/tmp/x' } }));
      await new Promise((resolve) => setTimeout(resolve, 120));
      const reply = decodeLines(buffer).envelopes.find((envelope) => envelope.id === 'd1');
      expect(reply?.ok).toBe(true);
      expect(reply?.result).toEqual({ path: '/managed/report.csv' });
      socket.destroy();
    } finally {
      await host.stop();
    }
  });

  it('设置持久化：站点 / 下载 / 策略写进 browser-use.json 并可读回', () => {
    const file = join(tempDir(), 'browser-use.json');
    const store = createBrowserUseStore(file);
    store.write({ enabled: false, restrictSites: true, sites: ['https://example.com'], downloadsManaged: true, policy: 'allow-cdp' });
    expect(store.read()).toEqual({
      enabled: false,
      restrictSites: true,
      sites: ['https://example.com'],
      downloadsManaged: true,
      policy: 'allow-cdp',
    });
    // 缺省 / 损坏 / 未知策略时回到安全默认值（policy 回落 required）。
    writeFileSync(file, '{not json');
    expect(store.read()).toEqual({
      enabled: true,
      restrictSites: false,
      sites: [],
      downloadsManaged: false,
      policy: 'required',
    });
    writeFileSync(file, JSON.stringify({ policy: 'bogus' }));
    expect(store.read().policy).toBe('required');
  });
});
