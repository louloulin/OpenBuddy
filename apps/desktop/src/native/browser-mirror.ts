import type { BrowserBackend, BrowserMirrorFrame, BrowserMirrorTab } from '@openbuddy/protocol/browser-use';

/** 镜像所需的租约快照（与 browser-service 的 TabLease 结构兼容）。 */
export interface MirrorLease {
  tabId: number;
  backend: BrowserBackend;
}

export interface MirrorDeps {
  enabled: () => boolean;
  disabledReason: string;
  /** 是否至少有一个后端在当前策略下可用（用于区分「没有标签页」与「没有后端」）。 */
  hasBackend: () => boolean;
  /** 后端都不可用时的真实原因（引导安装 / 启动）。 */
  noBackendReason: () => string;
  /** 该会话的全部租约，最近接管在前（供 tabs 摘要与按 tabId 选择）。 */
  list: (sessionId: string) => MirrorLease[];
  /** 按会话 / 标签页选租约；不传 sessionId 时选全局任意租约。 */
  pick: (sessionId?: string, tabId?: number) => MirrorLease | undefined;
  /** await 之后复核租约仍属于原来的持有者。 */
  stillLeased: (lease: MirrorLease) => boolean;
  meta: (tabId: number) => { url?: string; title?: string } | undefined;
  attach: (backend: BrowserBackend, tabId: number) => Promise<void>;
  screenshot: (backend: BrowserBackend, tabId: number) => Promise<{ data?: string; bytes?: Buffer; mime?: string } | undefined>;
}

const MAX_IMAGE_CHARS = 1_500_000;

/**
 * 右侧浏览器舱的只读镜像（20261208 BD-1）。
 *
 * 三条硬约束：只认本会话的租约（绝不回退到别的会话）；截图走租约所属后端
 * （用策略挑后端会截到另一后端的同号标签页）；await 后复核租约，避免停止 /
 * 接管瞬间返回别人的画面。超过上限时省略图像，而不是截断 base64 产出半张图。
 *
 * 多标签（同一会话）：传入 sessionId 时返回该会话全部租约摘要（最近接管在前）；
 * 传入 tabId 时只认属于该会话的那个租约，不存在 / 不属于就如实返回 unavailable，
 * 绝不回退到别的标签页或会话。
 */
export async function captureMirror(deps: MirrorDeps, sessionId?: string, tabId?: number): Promise<BrowserMirrorFrame> {
  if (!deps.enabled()) return { available: false, reason: deps.disabledReason };
  const tabs: BrowserMirrorTab[] | undefined = sessionId
    ? deps.list(sessionId).map((lease) => {
        const meta = deps.meta(lease.tabId);
        return { tabId: lease.tabId, title: meta?.title, url: meta?.url };
      })
    : undefined;
  // 无会话时全局视图不返回 tabs（避免把别的会话标签页当成可选）。
  const withTabs = (frame: BrowserMirrorFrame): BrowserMirrorFrame => (tabs ? { ...frame, tabs } : frame);
  const lease = deps.pick(sessionId, tabId);
  if (!lease) {
    if (tabId !== undefined) return withTabs({ available: false, reason: '该标签页不属于本会话或已释放' });
    const reason = sessionId
      ? '本会话还没有受控标签页。模型打开或接管标签页后，这里会显示实时镜像。'
      : deps.hasBackend()
        ? '没有受控标签页。模型打开或接管标签页后，这里会显示实时镜像。'
        : deps.noBackendReason();
    return withTabs({ available: false, reason });
  }
  const meta = deps.meta(lease.tabId);
  try {
    await deps.attach(lease.backend, lease.tabId);
    if (!deps.stillLeased(lease)) {
      return withTabs({ available: false, reason: '该标签页已释放或转由其它任务接管', tabId: lease.tabId, url: meta?.url, title: meta?.title });
    }
    const shot = await deps.screenshot(lease.backend, lease.tabId);
    const base64 = shot?.bytes ? shot.bytes.toString('base64') : typeof shot?.data === 'string' ? shot.data : undefined;
    if (!base64) return withTabs({ available: false, reason: '截图失败：后端没有返回图像数据', tabId: lease.tabId, url: meta?.url, title: meta?.title });
    const image = base64.length > MAX_IMAGE_CHARS ? undefined : `data:${shot?.mime ?? 'image/png'};base64,${base64}`;
    return withTabs({ available: true, tabId: lease.tabId, url: meta?.url, title: meta?.title, ...(image ? { image } : {}), at: Date.now() });
  } catch (error) {
    return withTabs({ available: false, reason: error instanceof Error ? error.message : String(error), tabId: lease.tabId, url: meta?.url, title: meta?.title });
  }
}
