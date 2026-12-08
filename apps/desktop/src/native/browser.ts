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
    browser_use_status: () => service().status(),
    browser_use_history: () => service().history(),
    browser_use_mirror: () => service().mirror(),
    browser_use_set_enabled: async (payload) => {
      const status = service().setEnabled(Boolean(payload.enabled));
      // 开关变化后重建会话，让内置工具的可用性重新生效。
      await reload();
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
    // 执行后端与受管 Chrome (20261207 BR-3 / BR-5)：策略与受管实例会改变工具可用性，变更后重建会话。
    browser_use_backends: () => service().backends(),
    browser_use_set_policy: async (payload) => {
      const state = service().setPolicy(payload.policy as BrowserPolicy);
      await reload();
      return state;
    },
    browser_use_profiles_list: () => service().profiles(),
    browser_use_profiles_create: (payload) =>
      service().createProfile(typeof payload.name === 'string' ? payload.name : undefined),
    browser_use_profiles_rename: (payload) => service().renameProfile(String(payload.id), String(payload.name)),
    browser_use_profiles_delete: (payload) => service().deleteProfile(String(payload.id)),
    browser_use_managed_launch: async (payload) => {
      const state = await service().launchManaged({
        ...(typeof payload.profileId === 'string' ? { profileId: payload.profileId } : {}),
        ...(typeof payload.headless === 'boolean' ? { headless: payload.headless } : {}),
      });
      await reload();
      return state;
    },
    browser_use_managed_stop: async (payload) => {
      const state = await service().stopManaged(typeof payload.profileId === 'string' ? payload.profileId : undefined);
      await reload();
      return state;
    },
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
