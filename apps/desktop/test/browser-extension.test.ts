import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { BlobAssembler, decodeLines, encodeLine } from '../src/native/browser-extension/protocol.js';
import { BrowserExtensionHost } from '../src/native/browser-extension/host-server.js';
import { createBrowserService } from '../src/native/browser-service.js';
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
});

describe('browser service', () => {
  it('fails closed when the extension is not connected', async () => {
    const { host } = fakeHost({}, false);
    const browser = service(host);
    expect(browser.isAvailable()).toBe(false);
    const result = await browser.execute({ command: 'status' }, context);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('未连接');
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
