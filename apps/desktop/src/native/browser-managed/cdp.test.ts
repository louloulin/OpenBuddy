// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createCdpClient, type CdpSocket } from './cdp.js';

class FakeSocket implements CdpSocket {
  sent: Array<Record<string, unknown>> = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event?: unknown) => void) | null = null;
  onerror: ((event?: unknown) => void) | null = null;

  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close() {
    this.closed = true;
    this.onclose?.();
  }

  open() {
    this.onopen?.();
  }

  emit(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

function setup(options: { timeoutMs?: number } = {}) {
  const socket = new FakeSocket();
  const client = createCdpClient({
    url: 'ws://127.0.0.1:1/devtools/browser/test',
    connect: () => socket,
    timeoutMs: options.timeoutMs,
  });
  return { socket, client };
}

describe('cdp 客户端：请求/响应', () => {
  it('发送自增 id 并解析 result', async () => {
    const { socket, client } = setup();
    socket.open();
    const first = client.send('Page.enable');
    const second = client.send('Runtime.enable');
    expect(socket.sent.map((message) => message.id)).toEqual([1, 2]);
    expect(socket.sent[0]).toMatchObject({ method: 'Page.enable' });
    socket.emit({ id: 2, result: { enabled: true } });
    socket.emit({ id: 1, result: {} });
    await expect(first).resolves.toEqual({});
    await expect(second).resolves.toEqual({ enabled: true });
  });

  it('open 之前的请求先排队，open 后按序发出', async () => {
    const { socket, client } = setup();
    void client.send('Target.getTargets');
    expect(socket.sent).toHaveLength(0);
    socket.open();
    expect(socket.sent).toHaveLength(1);
    expect(socket.sent[0].method).toBe('Target.getTargets');
  });

  it('sessionId 作为消息顶层字段', async () => {
    const { socket, client } = setup();
    socket.open();
    void client.send('Runtime.evaluate', { expression: '1+1' }, 'SESSION-1');
    expect(socket.sent[0]).toMatchObject({
      method: 'Runtime.evaluate',
      params: { expression: '1+1' },
      sessionId: 'SESSION-1',
    });
  });

  it('错误响应转成 cdp_error 拒绝', async () => {
    const { socket, client } = setup();
    socket.open();
    const request = client.send('Page.nope');
    socket.emit({ id: 1, error: { code: -32601, message: 'method not found' } });
    await expect(request).rejects.toThrow(/cdp_error: method not found/);
  });

  it('请求超时后拒绝', async () => {
    const { socket, client } = setup({ timeoutMs: 10 });
    socket.open();
    await expect(client.send('Page.freeze')).rejects.toThrow(/cdp_timeout: Page\.freeze/);
  });

  it('未知 id 的响应被忽略，不会影响后续请求', async () => {
    const { socket, client } = setup();
    socket.open();
    const request = client.send('Page.enable');
    socket.emit({ id: 999, result: { stray: true } });
    socket.emit({ id: 1, result: { ok: true } });
    await expect(request).resolves.toEqual({ ok: true });
  });
});

describe('cdp 客户端：事件', () => {
  it('按 method 分发 params 与 sessionId，支持取消订阅', () => {
    const { socket, client } = setup();
    socket.open();
    const handler = vi.fn();
    const off = client.on('Page.loadEventFired', handler);
    socket.emit({ method: 'Page.loadEventFired', params: { timestamp: 1 }, sessionId: 'S1' });
    expect(handler).toHaveBeenCalledWith({ timestamp: 1 }, 'S1');
    off();
    socket.emit({ method: 'Page.loadEventFired', params: { timestamp: 2 } });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('同一事件多个 handler 都收到，抛错的 handler 不影响其他', () => {
    const { socket, client } = setup();
    socket.open();
    const boom = vi.fn(() => {
      throw new Error('boom');
    });
    const ok = vi.fn();
    client.on('Runtime.consoleAPICalled', boom);
    client.on('Runtime.consoleAPICalled', ok);
    expect(() => socket.emit({ method: 'Runtime.consoleAPICalled', params: {} })).not.toThrow();
    expect(ok).toHaveBeenCalledTimes(1);
  });

  it('非法 JSON 消息被忽略', () => {
    const { socket, client } = setup();
    socket.open();
    const handler = vi.fn();
    client.on('Page.loadEventFired', handler);
    expect(() => socket.onmessage?.({ data: '{not json' })).not.toThrow();
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('cdp 客户端：attach 与关闭', () => {
  it('attachToTarget 默认 flatten 并返回 sessionId', async () => {
    const { socket, client } = setup();
    socket.open();
    const attached = client.attachToTarget('TARGET-1');
    expect(socket.sent[0]).toMatchObject({
      method: 'Target.attachToTarget',
      params: { targetId: 'TARGET-1', flatten: true },
    });
    socket.emit({ id: 1, result: { sessionId: 'SESSION-9' } });
    await expect(attached).resolves.toBe('SESSION-9');
  });

  it('attach 结果缺 sessionId 时拒绝', async () => {
    const { socket, client } = setup();
    socket.open();
    const attached = client.attachToTarget('TARGET-2');
    socket.emit({ id: 1, result: {} });
    await expect(attached).rejects.toThrow(/cdp_attach_failed/);
  });

  it('close 拒绝所有 pending 请求并关闭 socket', async () => {
    const { socket, client } = setup();
    socket.open();
    const request = client.send('Page.enable');
    client.close();
    expect(socket.closed).toBe(true);
    expect(client.closed).toBe(true);
    await expect(request).rejects.toThrow(/cdp_closed/);
    await expect(client.send('Page.enable')).rejects.toThrow(/cdp_closed/);
  });

  it('socket 意外关闭后拒绝 pending', async () => {
    const { socket, client } = setup();
    socket.open();
    const request = client.send('Page.enable');
    socket.onclose?.();
    expect(client.closed).toBe(true);
    await expect(request).rejects.toThrow(/cdp_closed/);
  });
});
