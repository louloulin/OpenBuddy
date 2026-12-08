import type { BrowserBackend } from '@openbuddy/protocol/browser-use';

/**
 * 双后端内部接口（20261207 BR-3 / BR-5）。
 *
 * 扩展宿主（native messaging）与受管 Chrome（CDP）暴露同一套 `request` 方法名：
 * `tabs.*` / `debugger.*` / `frames.*` / `observe.read` / `overlay.*`。
 * `browser-service` 只做策略解析、租约、快照、历史与闸门，不需要知道报文怎么走。
 */
export interface BrowserBackendHost {
  readonly kind: BrowserBackend;
  readonly connected: boolean;
  request<T = unknown>(method: string, payload?: Record<string, unknown>): Promise<T>;
}
