import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { BrowserPolicy } from '@openbuddy/protocol/browser-use';
import { DEFAULT_BROWSER_POLICY } from '@openbuddy/protocol/browser-backend';

/**
 * 浏览器操控的持久设置（20261206 BR-7 / 20261207 BR-3 / BR-5）。
 *
 * 单一 `<userData>/browser-use.json`（0600）由主进程独占：
 * - 扩展模型原有的开关 / 站点 / 下载策略；
 * - 三档后端策略（默认 `required`）与受管 Chrome 的默认 profile / headless。
 *
 * 从 `browser.ts` 抽出，供服务整合、设置命令与受管控制器共用同一份读写逻辑；
 * `browser.ts` 继续 re-export，保持既有导入不变。
 */

export interface BrowserUseState {
  enabled: boolean;
  /** 只允许访问白名单里的站点（默认关闭：仍逐次审批，但不限定站点）。 */
  restrictSites: boolean;
  /** 已授权的站点 origin（`https://example.com`）。 */
  sites: string[];
  /** 把模型在受控标签页触发的下载归到 OpenBuddy 下载目录（默认关闭）。 */
  downloadsManaged: boolean;
  /** 三档执行策略；未知 / 缺省一律回落 `required`（fail-closed）。 */
  policy: BrowserPolicy;
  /** 受管 Chrome 上次启动的 profile；缺省时取第一个档案。 */
  managedProfileId?: string;
  /** 受管 Chrome 默认是否无头启动。 */
  managedHeadless?: boolean;
}

export interface BrowserUseStore {
  read(): BrowserUseState;
  write(state: BrowserUseState): void;
}

const POLICY_VALUES = new Set<string>(['required', 'preferred', 'allow-cdp']);

function readPolicy(value: unknown): BrowserPolicy {
  return typeof value === 'string' && POLICY_VALUES.has(value) ? (value as BrowserPolicy) : DEFAULT_BROWSER_POLICY;
}

export function createBrowserUseStore(file: string): BrowserUseStore {
  const fallback: BrowserUseState = {
    enabled: true,
    restrictSites: false,
    sites: [],
    downloadsManaged: false,
    policy: DEFAULT_BROWSER_POLICY,
  };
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
        policy: readPolicy(state.policy),
        ...(typeof state.managedProfileId === 'string' && state.managedProfileId ? { managedProfileId: state.managedProfileId } : {}),
        ...(typeof state.managedHeadless === 'boolean' ? { managedHeadless: state.managedHeadless } : {}),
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
