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
  const originOf = (value: unknown): string => {
    if (typeof value !== 'string' || !value.trim()) throw new Error('origin_required: 需要站点地址');
    return value.trim();
  };
  return {
    browser_use_status: () => service().status(),
    browser_use_history: () => service().history(),
    browser_use_mirror: () => service().mirror(),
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
    browser_use_sites_get: () => service().sites(),
    browser_use_set_site_restriction: (payload) => service().setSiteRestriction(payload.enabled === true),
    browser_use_site_grant: (payload) => service().grantSite(originOf(payload.origin)),
    browser_use_site_revoke: (payload) => service().revokeSite(originOf(payload.origin)),
    browser_use_set_download_policy: (payload) => service().setDownloadsManaged(payload.managed === true),
  };
}

/** 开关与站点 / 下载策略存在 `<userData>/browser-use.json`（0600），主进程独占。 */
export interface BrowserUseState {
  enabled: boolean;
  /** 只允许访问白名单里的站点（默认关闭：仍逐次审批，但不限定站点）。 */
  restrictSites: boolean;
  /** 已授权的站点 origin（`https://example.com`）。 */
  sites: string[];
  /** 把模型在受控标签页触发的下载归到 OpenBuddy 下载目录（默认关闭）。 */
  downloadsManaged: boolean;
}
export interface BrowserUseStore {
  read(): BrowserUseState;
  write(state: BrowserUseState): void;
}

export function createBrowserUseStore(file: string): BrowserUseStore {
  const fallback: BrowserUseState = { enabled: true, restrictSites: false, sites: [], downloadsManaged: false };
  const read = (): BrowserUseState => {
    try {
      const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (!value || typeof value !== 'object') return fallback;
      const state = value as Record<string, unknown>;
      return {
        enabled: state.enabled !== false,
        restrictSites: state.restrictSites === true,
        sites: Array.isArray(state.sites) ? state.sites.filter((site): site is string => typeof site === 'string' && !!site) : [],
        downloadsManaged: state.downloadsManaged === true,
      };
    } catch {
      return fallback;
    }
  };
  return {
    read,
    write(state) {
      if (!existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true });
      const temp = `${file}.tmp`;
      writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
      renameSync(temp, file);
    },
  };
}

export function browserUseStatePath(userData: string): string {
  return join(userData, 'browser-use.json');
}

export type { BrowserService, BrowserStatus };
