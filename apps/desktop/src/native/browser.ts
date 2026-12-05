import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { CommandHandlers } from '@openbuddy/protocol/contract';
import type { NativeContext } from './context.js';
import type { BrowserService, BrowserStatus } from './browser-service.js';

/**
 * 浏览器操控的设置命令 (20261206 BR-7)。只有状态、开关、登记本机宿主与停止走 IPC；
 * 浏览器动作本身由 Pi 内置工具经引擎端口进入主进程，不接受渲染层直接派发。
 */
export function browserUseCommands(native: NativeContext): CommandHandlers {
  const service = () => {
    const browserUse = native.options.browserUse;
    if (!browserUse) throw new Error('not_implemented: browser_use');
    return browserUse;
  };
  return {
    browser_use_status: () => service().status(),
    browser_use_set_enabled: async (payload) => {
      const status = service().setEnabled(Boolean(payload.enabled));
      // 开关变化后重建会话，让内置工具的可用性重新生效。
      await native.options.reloadSessions?.();
      return status;
    },
    browser_use_install_host: () => service().installHost(),
    browser_use_stop: () => {
      service().stopAll();
      return { stopped: true };
    },
  };
}

/** 开关状态存在 `<userData>/browser-use.json`（0600），主进程独占。 */
export interface BrowserUseStore {
  read(): { enabled: boolean };
  write(state: { enabled: boolean }): void;
}

export function createBrowserUseStore(file: string): BrowserUseStore {
  const read = () => {
    try {
      const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (!value || typeof value !== 'object') return { enabled: true };
      const state = value as { enabled?: unknown };
      return { enabled: state.enabled !== false };
    } catch {
      return { enabled: true };
    }
  };
  return {
    read,
    write(state) {
      if (!existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true });
      const temp = `${file}.tmp`;
      writeFileSync(temp, JSON.stringify({ enabled: state.enabled }, null, 2), { mode: 0o600 });
      renameSync(temp, file);
    },
  };
}

export function browserUseStatePath(userData: string): string {
  return join(userData, 'browser-use.json');
}

export type { BrowserService, BrowserStatus };
