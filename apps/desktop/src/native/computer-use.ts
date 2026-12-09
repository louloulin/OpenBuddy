import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { CommandHandlers } from '@openbuddy/protocol/contract';
import type { NativeContext } from './context.js';
import type { ComputerUseState, ComputerUseStore } from './computer-use-service.js';

/**
 * 电脑操控的设置命令 (20261204-cu)。只有设置、授权与停止走 IPC；
 * 执行本身由 Pi 内置工具经引擎端口进入主进程，不接受渲染层直接派发。
 */
export function computerUseCommands(native: NativeContext): CommandHandlers {
  const service = () => {
    const computerUse = native.options.computerUse;
    if (!computerUse) throw new Error('not_implemented: computer_use');
    return computerUse;
  };
  return {
    computer_use_status: (payload) =>
      service().status(typeof payload.sessionId === 'string' ? payload.sessionId : undefined),
    computer_use_set_enabled: async (payload) => {
      const status = await service().setEnabled(Boolean(payload.enabled));
      // 会话打开时按可用性决定是否注册工具，开关变化后重建会话。
      await native.options.reloadSessions?.();
      return status;
    },
    computer_use_set_grant: (payload) => service().setGrant(String(payload.app), Boolean(payload.granted)),
    computer_use_list_apps: () => service().listApps(),
    computer_use_history: (payload) =>
      service().history(typeof payload.sessionId === 'string' ? payload.sessionId : undefined),
    computer_use_request_access: () => service().requestAccess(),
    computer_use_stop: (payload) => {
      service().stop(typeof payload.sessionId === 'string' ? payload.sessionId : undefined);
      return { stopped: true };
    },
  };
}

/** 开关与授权清单存在 `<userData>/computer-use.json`（0600），主进程独占。 */
export function createComputerUseStore(file: string): ComputerUseStore {
  const read = (): ComputerUseState => {
    try {
      const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (!value || typeof value !== 'object') return { enabled: false, grants: [] };
      const state = value as { enabled?: unknown; grants?: unknown };
      return {
        enabled: state.enabled === true,
        grants: Array.isArray(state.grants) ? state.grants.filter((app): app is string => typeof app === 'string' && app.length > 0 && app.length <= 200) : [],
      };
    } catch {
      return { enabled: false, grants: [] };
    }
  };
  return {
    read,
    write(state) {
      if (!existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true });
      const temp = `${file}.tmp`;
      writeFileSync(temp, JSON.stringify({ enabled: state.enabled, grants: state.grants }, null, 2), { mode: 0o600 });
      renameSync(temp, file);
    },
  };
}

export function computerUseStatePath(userData: string): string {
  return join(userData, 'computer-use.json');
}
