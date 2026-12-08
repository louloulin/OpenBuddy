/**
 * 浏览器后端状态（20261206 BR-3 / BR-5）：桌面宿主、客户端与设置页共享的类型。
 *
 * 与 `browser-use.ts` 一样是纯 TS：不依赖 node / DOM / electron，
 * 也不包含任何 I/O 或进程管理逻辑（那属于桌面宿主的受管后端实现）。
 */

import type { BrowserBackend, BrowserBackendAvailability, BrowserPolicy } from './browser-use';

export type { BrowserBackend, BrowserBackendAvailability, BrowserPolicy } from './browser-use';

/** 默认策略：只用扩展，扩展不可用即拒绝（fail-closed）。 */
export const DEFAULT_BROWSER_POLICY: BrowserPolicy = 'required';

/** 三档策略的稳定顺序，供设置页渲染。 */
export const BROWSER_POLICIES: readonly BrowserPolicy[] = ['required', 'preferred', 'allow-cdp'];

/** Chrome 扩展后端的状态。 */
export interface BrowserExtensionBackendStatus {
  /** native messaging 是否已握手且宿主认为可用。 */
  available: boolean;
  /** 不可用的真实原因（未安装扩展 / 未连接 / 版本不匹配等）。 */
  reason?: string;
}

/**
 * 受管 Chrome 后端的状态。
 *
 * `available` 是宿主给出的综合结论；`installed` / `running` 用于设置页
 * 区分「没装」与「装了但没启动」，从而给出不同引导。
 */
export interface BrowserManagedBackendStatus {
  available: boolean;
  reason?: string;
  /** 受管 Chrome 是否已安装（可创建独立 user-data-dir）。 */
  installed: boolean;
  /** 受管 Chrome 是否正在运行并暴露 CDP 端点。 */
  running: boolean;
  /** 当前活动的受管 profile id。 */
  profileId?: string;
}

/** 双后端状态汇总。 */
export interface BrowserBackendStatus {
  extension: BrowserExtensionBackendStatus;
  managed: BrowserManagedBackendStatus;
}

/** 受管 profile 摘要（设置页列表与状态查询用）。 */
export interface BrowserProfileSummary {
  id: string;
  /** 展示名；缺省时 UI 直接显示 id。 */
  label?: string;
  /** 该 profile 当前是否有受管 Chrome 在运行。 */
  running?: boolean;
}

/** 宿主对外暴露的后端状态快照。 */
export interface BrowserBackendState {
  policy: BrowserPolicy;
  status: BrowserBackendStatus;
  /** 已登记的受管 profile 摘要。 */
  profiles: BrowserProfileSummary[];
}

/**
 * 把状态汇总收敛成 `resolveBrowserBackend` 需要的可用性输入。
 * 只读转换；`available` 是唯一依据，不在这里做任何策略判断。
 */
export function toBrowserBackendAvailability(status: BrowserBackendStatus): BrowserBackendAvailability {
  return { extension: status.extension.available, managed: status.managed.available };
}
