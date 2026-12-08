import { createServer, type Server, type Socket } from 'node:net';
import { chmodSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { BlobAssembler, decodeLines, encodeLine, errorEnvelope, type BridgeEnvelope } from './protocol.js';

/**
 * 桌面主进程侧的扩展桥服务（20261206 BR-4）。
 *
 * Chrome 只会把 native messaging 交给一个**操作系统可执行文件**，所以中间必须有一层垫片；
 * 垫片连到这里。桌面端只做「转发 + 授权握手 + 大对象重组」，不做任何浏览器安全裁决——
 * 裁决在引擎的工具面与扩展自身的白名单里。
 *
 * 连接模型：一条连接对应一个扩展实例。连接建立后先做 `host.hello` 握手（校验 token），
 * 握手失败的连接立即断开，避免本机其它进程冒充扩展。
 */

export interface BrowserExtensionHostOptions {
  /** 本机套接字路径（Unix domain socket；Windows 上用命名管道）。 */
  socketPath: string;
  /** 握手 token；与发现文件里的值一致。 */
  token: string;
  log?: (event: string, data: Record<string, unknown>) => void;
  /** 扩展主动上报的事件（`extension.hello` / `extension.user_stop` / 下载完成）。返回值会回写给带 id 的请求。 */
  onEvent?: (envelope: BridgeEnvelope) => unknown | Promise<unknown>;
}

export interface BridgeRequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;

export class BrowserExtensionHost {
  private server: Server | undefined;
  private socket: Socket | undefined;
  private buffer = '';
  private readonly pending = new Map<string, { resolve: (value: unknown) => void; reject: (reason: Error) => void; timer: NodeJS.Timeout }>();
  private readonly blobs = new BlobAssembler();
  private readonly blobBytes = new Map<string, { bytes: Buffer; mime?: string }>();
  private nextId = 1;
  private authenticated = false;
  /** 握手完成前收到的消息先缓冲：扩展的 extension.hello 可能比垫片的 host.hello 先到。 */
  private readonly preAuth: BridgeEnvelope[] = [];
  private static readonly MAX_PRE_AUTH = 32;
  private readonly connectionListeners = new Set<(connected: boolean) => void>();
  private eventHandler: ((envelope: BridgeEnvelope) => unknown | Promise<unknown>) | undefined;

  constructor(private readonly options: BrowserExtensionHostOptions) {
    this.eventHandler = options.onEvent;
  }

  /** 运行时替换「扩展主动上报事件」的处理器（宿主在引擎就绪后接线）。 */
  setEventHandler(handler?: (envelope: BridgeEnvelope) => unknown | Promise<unknown>): void {
    this.eventHandler = handler;
  }

  get connected(): boolean {
    return this.authenticated && this.socket !== undefined && !this.socket.destroyed;
  }

  onConnectionChange(listener: (connected: boolean) => void): () => void {
    this.connectionListeners.add(listener);
    return () => this.connectionListeners.delete(listener);
  }

  async start(): Promise<void> {
    if (this.server) return;
    const path = this.options.socketPath;
    if (existsSync(path)) {
      // 上次异常退出留下的 socket 文件；先确认没有活着的监听者再删。
      await this.removeStaleSocket(path);
    }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const server = createServer((socket) => this.handleConnection(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    try {
      chmodSync(path, 0o600);
    } catch {
      // Windows 上没有 POSIX 权限位，忽略。
    }
    this.server = server;
    this.log('host-server-started', { socketPath: path });
  }

  async stop(): Promise<void> {
    this.failPending('browser extension host stopped');
    this.socket?.destroy();
    this.socket = undefined;
    this.authenticated = false;
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      rmSync(this.options.socketPath, { force: true });
    } catch {
      // 文件可能已被系统清理。
    }
  }

  /** 向扩展发一个请求并等待它的响应。 */
  async request(method: string, payload: Record<string, unknown> = {}, options: BridgeRequestOptions = {}): Promise<unknown> {
    if (!this.connected) throw new Error('浏览器扩展未连接');
    const id = `ob-${Date.now()}-${this.nextId++}`;
    const envelope: BridgeEnvelope = { id, method, protocolVersion: 1, payload };
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`浏览器扩展命令超时：${method}`));
      }, options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
      if (options.signal) {
        options.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(new Error('浏览器扩展命令已取消'));
        }, { once: true });
      }
      this.pending.set(id, { resolve, reject, timer });
      if (!this.write(envelope)) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error('浏览器扩展连接已断开'));
      }
    });
  }

  /** 扩展主动上报时调用（当前只有 host 侧在用，保留给后续事件推送）。 */
  notify(method: string, payload: Record<string, unknown> = {}): void {
    this.write({ method, protocolVersion: 1, payload });
  }

  private handleConnection(socket: Socket): void {
    // 只接受一条连接；后来的连接直接拒绝，避免两个扩展实例互相抢。
    if (this.socket && !this.socket.destroyed) {
      socket.destroy();
      return;
    }
    this.socket = socket;
    this.buffer = '';
    this.authenticated = false;
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => this.handleData(chunk));
    socket.on('error', () => this.handleDisconnect());
    socket.on('close', () => this.handleDisconnect());
    this.log('extension-connected', {});
  }

  private handleData(chunk: string): void {
    this.buffer += chunk;
    const { envelopes, rest } = decodeLines(this.buffer);
    this.buffer = rest;
    for (const envelope of envelopes) this.handleEnvelope(envelope);
  }

  private handleEnvelope(envelope: BridgeEnvelope): void {
    const method = envelope.method ?? '';
    if (!this.authenticated) {
      if (method !== 'host.hello') {
        // 握手还没完成就来的消息先攒着；攒太多说明这不是本机扩展，断开。
        if (this.preAuth.length >= BrowserExtensionHost.MAX_PRE_AUTH) {
          this.socket?.destroy();
          return;
        }
        this.preAuth.push(envelope);
        return;
      }
      const token = (envelope.payload as { token?: unknown } | undefined)?.token;
      if (token !== this.options.token) {
        this.write(errorEnvelope('invalid handshake token'));
        this.socket?.destroy();
        return;
      }
      this.authenticated = true;
      this.log('extension-authenticated', {});
      this.emitConnection(true);
      // 补发握手期间攒下的消息（通常是扩展的 extension.hello）。
      const buffered = this.preAuth.splice(0, this.preAuth.length);
      for (const pending of buffered) this.handleEnvelope(pending);
      return;
    }

    if (method === 'blob.begin') {
      this.blobs.begin((envelope.payload ?? {}) as Record<string, unknown>);
      return;
    }
    if (method === 'blob.chunk') {
      this.blobs.chunk((envelope.payload ?? {}) as Record<string, unknown>);
      return;
    }
    if (method === 'blob.end') {
      const assembled = this.blobs.end((envelope.payload ?? {}) as Record<string, unknown>);
      if (assembled) this.blobBytes.set(assembled.blobId, { bytes: assembled.bytes, mime: assembled.mime });
      return;
    }

    const id = envelope.id;
    if (id && this.pending.has(id)) {
      const entry = this.pending.get(id)!;
      this.pending.delete(id);
      clearTimeout(entry.timer);
      if (envelope.ok === false) {
        const message = typeof envelope.error === 'string' ? envelope.error : envelope.error?.message ?? '浏览器扩展命令失败';
        entry.reject(new Error(message));
        return;
      }
      // 大对象（截图 / PDF）的字节走 blob 通道，响应体里只留描述。
      const resultRecord = envelope.result as { blobId?: string; dataBlob?: { blobId?: string } } | undefined;
      const blobId = envelope.blobId ?? resultRecord?.blobId ?? resultRecord?.dataBlob?.blobId;
      if (blobId) {
        const blob = this.blobBytes.get(blobId);
        this.blobBytes.delete(blobId);
        if (blob) {
          entry.resolve({ bytes: blob.bytes, mime: blob.mime ?? envelope.mime });
          return;
        }
      }
      entry.resolve(envelope.result);
      return;
    }

    const handled = this.eventHandler?.(envelope);
    if (!envelope.id || handled === undefined) return;
    // 扩展发起的请求（如下载完成）带 id 并等回复；把处理结果写回同一个 id。
    Promise.resolve(handled).then(
      (result) => {
        if (result !== undefined) this.write({ id: envelope.id, ok: true, protocolVersion: 1, result });
      },
      (error) => {
        this.write({
          id: envelope.id,
          ok: false,
          protocolVersion: 1,
          error: { message: error instanceof Error ? error.message : String(error) },
        });
      },
    );
  }

  private handleDisconnect(): void {
    const wasAuthenticated = this.authenticated;
    this.authenticated = false;
    this.socket = undefined;
    this.buffer = '';
    this.failPending('浏览器扩展连接已断开');
    if (wasAuthenticated) {
      this.log('extension-disconnected', {});
      this.emitConnection(false);
    }
  }

  private failPending(reason: string): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    this.pending.clear();
  }

  private emitConnection(connected: boolean): void {
    for (const listener of this.connectionListeners) listener(connected);
  }

  private write(envelope: BridgeEnvelope): boolean {
    if (!this.socket || this.socket.destroyed) return false;
    try {
      this.socket.write(encodeLine(envelope));
      return true;
    } catch (error) {
      this.log('extension-write-failed', { message: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }

  /** 清理上次退出残留的 socket 文件：连不上就说明没人监听。 */
  private async removeStaleSocket(path: string): Promise<void> {
    await new Promise<void>((resolve) => {
      const probe = createServer();
      probe.once('error', () => resolve());
      probe.listen(path, () => {
        probe.close(() => {
          rmSync(path, { force: true });
          resolve();
        });
      });
    });
  }

  private log(event: string, data: Record<string, unknown>): void {
    this.options.log?.(event, data);
  }
}
