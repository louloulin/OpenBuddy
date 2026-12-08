import type { CommandHandlers } from '@openbuddy/protocol/contract';
import type { BrowserPolicy } from '@openbuddy/protocol/browser-use';
import type { NativeContext } from './context.js';
import type { BrowserService, BrowserStatus } from './browser-service.js';

/**
 * 浏览器操控的设置命令 (20261206 BR-7 / 20261207 BR-3 / BR-5)。只有状态、开关、策略、
 * 受管 profile 与登记本机宿主走 IPC；浏览器动作本身由 Pi 内置工具经引擎端口进入主进程，
 * 不接受渲染层直接派发。载荷校验（UUID / 名称长度 / 策略枚举 / headless）由协议层统一做。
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
  const reload = async (): Promise<void> => {
    await native.options.reloadSessions?.();
  };
  return {
    browser_use_status: (payload) =>
      service().status(typeof payload.sessionId === 'string' ? payload.sessionId : undefined),
    browser_use_history: (payload) =>
      service().history(typeof payload.sessionId === 'string' ? payload.sessionId : undefined),
    browser_use_mirror: (payload) =>
      service().mirror(
        typeof payload.sessionId === 'string' ? payload.sessionId : undefined,
        typeof payload.tabId === 'number' ? payload.tabId : undefined,
      ),
    browser_use_set_enabled: async (payload) => {
      const status = service().setEnabled(Boolean(payload.enabled));
      // 开关变化后重建会话，让内置工具的可用性重新生效。
      await reload();
      return status;
    },
    browser_use_install_host: () => service().installHost(),
    browser_use_stop: (payload) => {
      service().stopAll(typeof payload.sessionId === 'string' ? payload.sessionId : undefined);
      return { stopped: true };
    },
    browser_use_sites_get: () => service().sites(),
    browser_use_set_site_restriction: (payload) => service().setSiteRestriction(payload.enabled === true),
    browser_use_site_grant: (payload) => service().grantSite(originOf(payload.origin)),
    browser_use_site_revoke: (payload) => service().revokeSite(originOf(payload.origin)),
    browser_use_set_download_policy: (payload) => service().setDownloadsManaged(payload.managed === true),
    // 执行后端与受管 Chrome (20261207 BR-3 / BR-5)：工具注册只看开关（isAvailable = enabled），
    // 策略 / 受管实例的可用性在 execute 时解析，因此无需重建会话。
    browser_use_backends: () => service().backends(),
    browser_use_set_policy: (payload) => service().setPolicy(payload.policy as BrowserPolicy),
    browser_use_profiles_list: () => service().profiles(),
    browser_use_profiles_create: (payload) =>
      service().createProfile(typeof payload.name === 'string' ? payload.name : undefined),
    browser_use_profiles_rename: (payload) => service().renameProfile(String(payload.id), String(payload.name)),
    browser_use_profiles_delete: (payload) => service().deleteProfile(String(payload.id)),
    browser_use_managed_launch: (payload) =>
      service().launchManaged({
        ...(typeof payload.profileId === 'string' ? { profileId: payload.profileId } : {}),
        ...(typeof payload.headless === 'boolean' ? { headless: payload.headless } : {}),
      }),
    browser_use_managed_stop: (payload) =>
      service().stopManaged(typeof payload.profileId === 'string' ? payload.profileId : undefined),
  };
}

/** 开关 / 站点 / 下载 / 策略存在 `<userData>/browser-use.json`（0600），主进程独占。 */
export {
  createBrowserUseStore,
  browserUseStatePath,
  type BrowserUseState,
  type BrowserUseStore,
} from './browser-settings.js';

export type { BrowserService, BrowserStatus };
