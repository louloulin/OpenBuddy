/**
 * 轻量 CDP 客户端（20261207 BR-3 受管后端）。
 *
 * 只做 JSON-RPC over WebSocket 的最小封装：自增 id、请求超时、事件订阅、
 * 可选 sessionId（`Target.attachToTarget` + flatten 之后所有消息都带它）。
 * 不引入运行时依赖：Electron 主进程里有全局 WebSocket，测试注入假连接。
 */

/** CDP 连接的最小接口；`ws` 包与浏览器 WebSocket 都满足。 */
export interface CdpSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen?: (() => void) | null;
  onmessage?: ((event: { data: unknown }) => void) | null;
  onclose?: ((event?: unknown) => void) | null;
  onerror?: ((event?: unknown) => void) | null;
}

export type CdpConnect = (url: string) => CdpSocket;

type WebSocketCtor = new (url: string) => CdpSocket;

const defaultConnect: CdpConnect = (url) => {
  const ctor = (globalThis as { WebSocket?: WebSocketCtor }).WebSocket;
  if (!ctor) throw new Error('websocket_unavailable: 当前运行时没有全局 WebSocket');
  return new ctor(url);
};

export type CdpEventHandler = (params: unknown, sessionId?: string) => void;

export interface CdpClientOptions {
  url: string;
  /** 注入连接实现（测试用）；默认使用全局 WebSocket。 */
  connect?: CdpConnect;
  /** 单次请求超时（默认 15s）。 */
  timeoutMs?: number;
}

export interface CdpClient {
  /** 发送 CDP 命令；`sessionId` 会作为消息顶层字段（flatten 模式）。 */
  send<T = unknown>(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<T>;
  /** 订阅事件；返回取消函数。同一 method 可注册多个 handler。 */
  on(method: string, handler: CdpEventHandler): () => void;
  /** 附加到目标并返回 sessionId（flatten 模式）。 */
  attachToTarget(targetId: string, flatten?: boolean): Promise<string>;
  /** 关闭连接；所有 pending 请求以 `cdp_closed` 拒绝。 */
  close(): void;
  readonly closed: boolean;
}

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

function decodeData(data: unknown): string {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (ArrayBuffer.isView(data)) {
    return new TextDecoder().decode(data as ArrayBufferView as Uint8Array);
  }
  if (data && typeof (data as { toString(): string }).toString === 'function') {
    return (data as { toString(): string }).toString();
  }
  return String(data);
}

interface CdpResponse {
  id?: number;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
  method?: string;
  params?: unknown;
  sessionId?: string;
}

export function createCdpClient(options: CdpClientOptions): CdpClient {
  const connect = options.connect ?? defaultConnect;
  const timeoutMs = options.timeoutMs ?? 15000;
  const socket = connect(options.url);

  let opened = false;
  let closed = false;
  let nextId = 1;
  const queue: string[] = [];
  const pending = new Map<number, PendingRequest>();
  const handlers = new Map<string, Set<CdpEventHandler>>();

  const failAll = (message: string) => {
    for (const [id, request] of pending) {
      clearTimeout(request.timer);
      pending.delete(id);
      request.reject(new Error(message));
    }
  };

  const dispatch = (response: CdpResponse) => {
    if (typeof response.id === 'number') {
      const request = pending.get(response.id);
      if (!request) return;
      pending.delete(response.id);
      clearTimeout(request.timer);
      if (response.error) {
        const text = response.error.message ?? `CDP error ${response.error.code ?? ''}`.trim();
        request.reject(new Error(`cdp_error: ${text}`));
      } else {
        request.resolve(response.result);
      }
      return;
    }
    if (typeof response.method === 'string') {
      const listeners = handlers.get(response.method);
      if (!listeners) return;
      for (const handler of listeners) {
        try {
          handler(response.params, response.sessionId);
        } catch {
          // 事件 handler 抛错不能打断消息处理。
        }
      }
    }
  };

  socket.onmessage = (event) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(decodeData(event.data));
    } catch {
      return;
    }
    if (parsed && typeof parsed === 'object') dispatch(parsed as CdpResponse);
  };

  socket.onopen = () => {
    opened = true;
    while (queue.length > 0) {
      const message = queue.shift()!;
      socket.send(message);
    }
  };

  socket.onclose = () => {
    closed = true;
    handlers.clear();
    failAll('cdp_closed: CDP 连接已关闭');
  };

  socket.onerror = () => {
    closed = true;
    handlers.clear();
    failAll('cdp_socket_error: CDP 连接出错');
  };

  const transmit = (message: string) => {
    if (closed) throw new Error('cdp_closed: CDP 连接已关闭');
    if (opened) socket.send(message);
    else queue.push(message);
  };

  return {
    get closed() {
      return closed;
    },
    send<T = unknown>(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<T> {
      if (closed) return Promise.reject(new Error('cdp_closed: CDP 连接已关闭'));
      const id = nextId++;
      const payload: Record<string, unknown> = { id, method };
      if (params !== undefined) payload.params = params;
      if (sessionId) payload.sessionId = sessionId;

      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`cdp_timeout: ${method} 请求超时`));
        }, timeoutMs);
        pending.set(id, {
          resolve: (value) => resolve(value as T),
          reject,
          timer,
        });
        try {
          transmit(JSON.stringify(payload));
        } catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    on(method, handler) {
      let listeners = handlers.get(method);
      if (!listeners) {
        listeners = new Set();
        handlers.set(method, listeners);
      }
      listeners.add(handler);
      return () => {
        listeners!.delete(handler);
        if (listeners!.size === 0) handlers.delete(method);
      };
    },
    async attachToTarget(targetId: string, flatten = true) {
      const result = await this.send<{ sessionId?: string }>('Target.attachToTarget', { targetId, flatten });
      if (!result || typeof result.sessionId !== 'string') {
        throw new Error('cdp_attach_failed: Target.attachToTarget 未返回 sessionId');
      }
      return result.sessionId;
    },
    close() {
      if (closed) return;
      closed = true;
      handlers.clear();
      failAll('cdp_closed: CDP 连接已关闭');
      try {
        socket.close();
      } catch {
        // 连接可能已断开。
      }
    },
  };
}
