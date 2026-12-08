/**
 * 浏览器操控的持久设置（20261206 BR-7）：开关、站点白名单、受控下载策略。
 *
 * 抽成独立类，既给 `browser-service` 瘦身，也让「按站点授权」的归一化与判定有唯一的实现：
 * - 只接受 http/https；输入可以是完整 URL 或裸域名（归一成 `scheme://host[:port]`）。
 * - 白名单是可选的：`restrictSites` 默认关闭时允许任意站点（仍逐次审批）；打开后只放行名单里的 origin。
 */
export interface BrowserRuntimeSettings {
  enabled: boolean;
  restrictSites: boolean;
  sites: string[];
  downloadsManaged: boolean;
}

export interface BrowserGuardState {
  restrict: boolean;
  sites: string[];
  downloadsManaged: boolean;
}

/** 把用户输入 / 页面地址归一成 `scheme://host[:port]`；只接受 http/https。 */
export function normalizeOrigin(value: string): string | undefined {
  const raw = value.trim();
  if (!raw) return undefined;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

export class BrowserGuard {
  private settings: BrowserRuntimeSettings;
  private readonly siteSet: Set<string>;

  constructor(initial: BrowserRuntimeSettings, private readonly persist: (state: BrowserRuntimeSettings) => void) {
    this.siteSet = new Set((initial.sites ?? []).map(normalizeOrigin).filter((value): value is string => !!value));
    this.settings = { ...initial, sites: [...this.siteSet] };
  }

  get enabled(): boolean {
    return this.settings.enabled;
  }

  get downloadsManaged(): boolean {
    return this.settings.downloadsManaged;
  }

  get restrict(): boolean {
    return this.settings.restrictSites;
  }

  setEnabled(enabled: boolean): void {
    this.settings.enabled = enabled;
    this.save();
  }

  setDownloadsManaged(managed: boolean): BrowserGuardState {
    this.settings.downloadsManaged = managed;
    this.save();
    return this.state();
  }

  setRestriction(enabled: boolean): BrowserGuardState {
    this.settings.restrictSites = enabled;
    this.save();
    return this.state();
  }

  grant(input: string): BrowserGuardState {
    const origin = normalizeOrigin(input);
    if (!origin) throw new Error('无效的站点地址：请填写 http/https 地址或域名');
    this.siteSet.add(origin);
    this.save();
    return this.state();
  }

  revoke(input: string): BrowserGuardState {
    const origin = normalizeOrigin(input);
    if (origin) this.siteSet.delete(origin);
    this.save();
    return this.state();
  }

  state(): BrowserGuardState {
    return { restrict: this.settings.restrictSites, sites: [...this.siteSet].sort(), downloadsManaged: this.settings.downloadsManaged };
  }

  /** 白名单开启时，只有 http/https 且已在名单里的站点才能导航 / 接管；返回拒绝原因。 */
  blockReason(url: string): string | undefined {
    if (!this.settings.restrictSites) return undefined;
    const origin = normalizeOrigin(url);
    if (!origin) return 'browser_site_not_authorized: 只允许 http/https 站点，且需要先加入白名单。';
    if (!this.siteSet.has(origin)) return `browser_site_not_authorized: 尚未允许访问 ${origin}。请在「设置 → 设备连接 → 浏览器 → 站点授权」中添加。`;
    return undefined;
  }

  private save(): void {
    this.settings.sites = [...this.siteSet];
    this.persist({ ...this.settings, sites: [...this.siteSet] });
  }
}
