/**
 * 设备连接 (20261202-buddy C5-8)。
 *
 * 只读汇总三件事：这台电脑本身（host_stats）、已配对的手机（mobile_devices_list）、
 * 浏览器 / 桌面操控的接入状态（mcp_list + Playwright 识别）。配对码仍在「手机接入」里；
 * 这里只给状态和一键跳转，避免第二套配对界面。
 */
import { useCallback, useEffect, useState } from "react";
import { MonitorSmartphone, RefreshCw, ShieldQuestion, Smartphone } from "@/shared/icons/lucide";
import { hostStats, type HostStats } from "@openbuddy/client/api/host";
import {
  browserUseInstallHost,
  browserUseSetDownloadPolicy,
  browserUseSetEnabled,
  browserUseSetSiteRestriction,
  browserUseSiteGrant,
  browserUseSiteRevoke,
  browserUseSitesGet,
  browserUseStatus,
  browserUseStop,
  computerUseListApps,
  computerUseRequestAccess,
  computerUseSetEnabled,
  computerUseStatus,
  computerUseStop,
  mobileDevicesList,
  type BrowserGuardState,
  type BrowserUseStatus,
  type ComputerUseApp,
  type ComputerUseStatus,
  type MobileDevicesAnswer,
} from "@openbuddy/client/api/native";
import { mcpList } from "@openbuddy/client/api/mcp";
import type { McpServerEntry } from "@openbuddy/protocol/dto";
import { useCapability } from "@/app/state/capabilities-store";
import { Button, EmptyState, Tag } from "@/shared/ui";
import { formatMb, formatUptime } from "@/shared/lib/metrics";
import { SectionShell, SettingGroup, SettingRow } from "./shared";
import { BrowserBackendSection } from "./BrowserBackendSection";
import "./device-connections.css";

/** “Playwright / Puppeteer / Chrome / Browser” 都算浏览器操控接入。 */
export function browserConnector(servers: McpServerEntry[]): McpServerEntry | undefined {
  return servers.find((server) =>
    /playwright|puppeteer|browser|chrome|edge/i.test([server.name, server.vendor, server.target].filter(Boolean).join(" ")),
  );
}

export function connectorStatus(server: McpServerEntry | undefined): { label: string; tone: "default" | "success" | "warning" } {
  if (!server) return { label: "未配置", tone: "default" };
  if (server.untrusted) return { label: "待信任", tone: "warning" };
  return server.enabled ? { label: "已启用", tone: "success" } : { label: "已停用", tone: "warning" };
}

export function activeDevices(answer: MobileDevicesAnswer | null): number {
  return answer ? answer.devices.filter((device) => !device.revokedAt).length : 0;
}

function relative(iso: string | null | undefined): string {
  if (!iso) return "从未连接";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "时间未知";
  const delta = Date.now() - ms;
  if (delta < 60_000) return "刚刚";
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} 分钟前`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} 小时前`;
  return `${Math.floor(delta / 86_400_000)} 天前`;
}

/** 电脑操控状态徽标 (20261204-cu)：只描述用户能改变的事实。 */
export function computerUseBadge(status: ComputerUseStatus | null): { label: string; tone: "default" | "success" | "warning" } {
  if (!status) return { label: "不可用", tone: "default" };
  if (!status.enabled) return { label: "未启用", tone: "default" };
  if (!status.available) return { label: "需要系统权限", tone: "warning" };
  return { label: "已启用", tone: "success" };
}

/** 为什么原生运行时还不可用；文案只指向用户能做的下一步。 */
export function computerUseReason(status: ComputerUseStatus | null): string {
  if (!status || !status.enabled) return "默认关闭。开启后 AI 可以读本机应用界面并执行点击、输入；每次调用都在这台电脑上确认，界面内容会发送给当前模型。";
  if (status.available) return "运行时已就绪。模型每次操作应用前都会在这台电脑上弹确认，可随时停止。";
  switch (status.reason) {
    case "binary_missing":
      return "没有找到本机组件 agent-desktop。请重新安装应用，或在开发环境先构建原生组件。";
    case "accessibility_denied":
      return "需要在「系统设置 › 隐私与安全性 › 辅助功能」中允许 OpenBuddy。";
    case "accessibility_bus_unavailable":
      return "系统的辅助功能接口暂时不可用，稍后重试。";
    case "session_storage_unavailable":
      return status.message ?? "原生会话目录不可写，无法安全运行。";
    default:
      return status.message ?? `原生运行时不可用（${status.reason ?? "未知原因"}）。`;
  }
}

/** 浏览器扩展状态徽标 (20261206 BR-7)：只描述用户能改变的事实。 */
export function browserUseBadge(status: BrowserUseStatus | null): { label: string; tone: "default" | "success" | "warning" } {
  if (!status) return { label: "不可用", tone: "default" };
  if (!status.enabled) return { label: "未启用", tone: "default" };
  if (!status.connected) return { label: "扩展未连接", tone: "warning" };
  return { label: status.leasedTabs ? `已连接 · ${status.leasedTabs} 个标签页` : "已连接", tone: "success" };
}

/** 为什么浏览器能力还不可用；文案只指向用户能做的下一步。 */
export function browserUseReason(status: BrowserUseStatus | null): string {
  if (!status) return "当前宿主不提供浏览器操控。";
  if (!status.enabled) return "默认关闭。开启后 AI 才能在你的 Chrome 里读页面并点击、输入；每次调用都在这台电脑上确认。";
  if (status.connected) return "扩展已连接。AI 可以在你授权的标签页上读页面、点击与输入；页面上的叠加层随时可以叫停。";
  if (!status.nativeHostInstalled || !status.nativeHostCurrent) return "还没有在本机登记扩展宿主。点「登记本机宿主」，然后到 chrome://extensions 加载已解压的扩展程序。";
  return "宿主已登记，但扩展没有连上。确认 Chrome 正在运行，并且扩展已加载（加载后需要点一次扩展图标重连）。";
}

/** Switch to another settings section in the same window (no second settings window). */
function openSection(section: string) {
  window.dispatchEvent(new CustomEvent("openbuddy:settings-section", { detail: { section } }));
}

export function DeviceConnectionsPanel() {
  const hasStats = useCapability("host_stats");
  const hasMobile = useCapability("mobile_pair_start");
  const hasComputerUse = useCapability("computer_use_status");
  const hasBrowserUse = useCapability("browser_use_status");
  const [computer, setComputer] = useState<ComputerUseStatus | null>(null);
  const [computerApps, setComputerApps] = useState<ComputerUseApp[]>([]);
  const [computerBusy, setComputerBusy] = useState(false);
  /** 「打开授权向导」的结果回执：点完必须看到发生了什么，而不是静默。 */
  const [computerNotice, setComputerNotice] = useState<string | null>(null);
  const [browserUse, setBrowserUse] = useState<BrowserUseStatus | null>(null);
  const [browserGuard, setBrowserGuard] = useState<BrowserGuardState | null>(null);
  const [siteInput, setSiteInput] = useState("");
  const [browserBusy, setBrowserBusy] = useState(false);
  const [stats, setStats] = useState<HostStats | null>(null);
  const [mobile, setMobile] = useState<MobileDevicesAnswer | null>(null);
  const [connectors, setConnectors] = useState<McpServerEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      if (hasStats) setStats(await hostStats());
      if (hasMobile) setMobile(await mobileDevicesList());
      try {
        setConnectors(await mcpList());
      } catch {
        setConnectors([]);
      }
      if (hasComputerUse) {
        const status = await computerUseStatus();
        setComputer(status);
        setComputerApps(status.enabled ? await computerUseListApps().catch(() => []) : []);
      }
      if (hasBrowserUse) {
        setBrowserUse(await browserUseStatus().catch(() => null));
        setBrowserGuard(await browserUseSitesGet().catch(() => null));
      }
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }, [hasStats, hasMobile, hasComputerUse, hasBrowserUse]);

  const runComputer = useCallback(async (action: () => Promise<ComputerUseStatus>) => {
    setComputerBusy(true);
    try {
      const status = await action();
      setComputer(status);
      setComputerApps(status.enabled ? await computerUseListApps().catch(() => []) : []);
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setComputerBusy(false);
    }
  }, []);

  const runBrowserUse = useCallback(async (action: () => Promise<BrowserUseStatus>) => {
    setBrowserBusy(true);
    try {
      setBrowserUse(await action());
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBrowserBusy(false);
    }
  }, []);

  const runGuard = useCallback(async (action: () => Promise<BrowserGuardState>) => {
    setBrowserBusy(true);
    try {
      setBrowserGuard(await action());
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBrowserBusy(false);
    }
  }, []);

  const addSite = () => {
    const value = siteInput.trim();
    if (!value) return;
    void runGuard(async () => {
      const next = await browserUseSiteGrant(value);
      setSiteInput("");
      return next;
    });
  };

  useEffect(() => {
    void load();
  }, [load]);

  const browser = browserConnector(connectors);
  const browserBadge = connectorStatus(browser);
  const phones = activeDevices(mobile);
  const computerTone = computerUseBadge(computer);
  const browserUseTone = browserUseBadge(browserUse);
  const visibleApps = computerApps.filter((app) => app.running);

  return (
    <SectionShell
      title="设备连接"
      desc="这台电脑、已配对的手机，以及浏览器 / 桌面操控的接入状态。配对码在「手机接入」里生成。"
    >
      <div className="device-connections__toolbar">
        <Button size="sm" leadingIcon={<RefreshCw size={14} />} onClick={() => void load()} loading={busy}>
          刷新
        </Button>
        {error && <span className="device-connections__error" role="alert">{error}</span>}
      </div>

      <SettingGroup title="本机">
        {stats ? (
          <>
            <SettingRow
              icon={<MonitorSmartphone size={16} />}
              title="系统与版本"
              desc={`${stats.system.platform}/${stats.system.arch}${stats.system.electron ? ` · Electron ${stats.system.electron}` : ""} · Node ${stats.system.node}`}
            />
            <SettingRow
              title="运行时长"
              desc={`已运行 ${formatUptime(stats.system.uptimeSec)}`}
              control={<Tag>{stats.cpu.count} 核</Tag>}
            />
            <SettingRow
              title="应用数据盘"
              desc={stats.disk ? stats.disk.path : "当前卷不支持读取磁盘空间"}
              control={<Tag>{(stats.disk ? `${formatMb(stats.disk.freeMb)} 可用` : "—")}</Tag>}
            />
          </>
        ) : (
          <EmptyState inline title="暂时读不到本机信息" description="宿主没有返回 host_stats；稍后刷新重试。" />
        )}
      </SettingGroup>

      <SettingGroup title="手机">
        {hasMobile ? (
          mobile?.configured ? (
            <>
              <SettingRow
                icon={<Smartphone size={16} />}
                title="已配对手机"
                desc={
                  mobile.devices.length === 0
                    ? "还没有手机连接过这台电脑。"
                    : `共 ${mobile.devices.length} 台，${phones} 台可用；最近连接：${relative(
                        [...mobile.devices].sort((a, b) => String(b.lastSeenAt ?? "").localeCompare(String(a.lastSeenAt ?? "")))[0]?.lastSeenAt,
                      )}`
                }
                control={<Tag tone={phones > 0 ? "success" : "default"}>{phones} 台可用</Tag>}
              />
              <SettingRow
                title="网关"
                desc={mobile.gatewayUrl ?? "尚未配置网关地址"}
                control={<Button size="sm" onClick={() => openSection("mobile")}>管理手机接入</Button>}
              />
            </>
          ) : (
            <SettingRow
              icon={<Smartphone size={16} />}
              title="还没有配置网关"
              desc="手机接入需要一个网关地址；配置后才能在手机端扫码配对。"
              control={<Button size="sm" onClick={() => openSection("mobile")}>去手机接入</Button>}
            />
          )
        ) : (
          <EmptyState inline title="当前宿主不支持手机接入" description="桌面版提供配对与设备管理；浏览器预览不提供。" />
        )}
      </SettingGroup>

      <BrowserBackendSection />

      <SettingGroup title="浏览器与桌面操控">
        <SettingRow
          icon={<MonitorSmartphone size={16} />}
          title="MCP 浏览器连接器"
          desc={
            browser
              ? `通过 ${browser.name} 打开页面、点击与截图；第一次调用仍需在审批卡里放行。`
              : "需要一个 Playwright 类的 MCP 连接器；到「专家·技能·连接器 → 连接器」添加后在此查看状态。"
          }
          control={<Tag tone={browserBadge.tone}>{browserBadge.label}</Tag>}
        />
        {hasBrowserUse ? (
          <>
            <SettingRow
              icon={<ShieldQuestion size={16} />}
              title="浏览器扩展（原生）"
              desc={browserUseReason(browserUse)}
              control={
                <div className="device-connections__computer-actions">
                  <Tag tone={browserUseTone.tone}>{browserUseTone.label}</Tag>
                  {browserUse?.enabled ? (
                    <Button size="sm" variant="ghost" loading={browserBusy} onClick={() => void runBrowserUse(() => browserUseSetEnabled(false))}>
                      关闭
                    </Button>
                  ) : (
                    <Button size="sm" loading={browserBusy} onClick={() => void runBrowserUse(() => browserUseSetEnabled(true))}>
                      开启
                    </Button>
                  )}
                </div>
              }
            />
            <SettingRow
              title="本机宿主"
              desc={
                browserUse?.nativeHostCurrent
                  ? `已登记：${browserUse.nativeHostManifest}`
                  : "还没有登记。点「登记本机宿主」写入 native messaging 清单与启动脚本。"
              }
              control={
                <div className="device-connections__computer-actions">
                  <Button size="sm" loading={browserBusy} onClick={() => void runBrowserUse(async () => {
                    await browserUseInstallHost();
                    return browserUseStatus();
                  })}>
                    登记本机宿主
                  </Button>
                  {browserUse?.leasedTabs ? (
                    <Button size="sm" variant="ghost" onClick={() => void browserUseStop()}>
                      停止控制
                    </Button>
                  ) : null}
                </div>
              }
            />
            <SettingRow
              title="加载扩展"
              desc={`在 chrome://extensions 打开开发者模式，用「加载已解压的扩展程序」选择：${browserUse?.extensionDirectory ?? "见设置页"}`}
              control={
                <Button size="sm" variant="ghost" loading={browserBusy} onClick={() => void load()}>
                  刷新
                </Button>
              }
            />
            <SettingRow
              title="站点授权"
              desc={
                browserGuard?.restrict
                  ? `只允许访问白名单里的 ${browserGuard.sites.length} 个站点；不在名单里的导航 / 接管会被拒绝。`
                  : "当前允许模型访问任意站点（每次动作仍需审批）。开启后只允许白名单里的站点。"
              }
              control={
                <Button
                  size="sm"
                  variant={browserGuard?.restrict ? "ghost" : "primary"}
                  loading={browserBusy}
                  onClick={() => void runGuard(() => browserUseSetSiteRestriction(!(browserGuard?.restrict ?? false)))}
                >
                  {browserGuard?.restrict ? "关闭限制" : "开启限制"}
                </Button>
              }
            />
            {browserGuard?.restrict ? (
              <div className="device-connections__sites" aria-label="允许的网站">
                {browserGuard.sites.length === 0 ? (
                  <div className="device-connections__sites-empty">还没有允许的站点。添加后模型才能打开它们。</div>
                ) : (
                  <ul className="device-connections__site-list">
                    {browserGuard.sites.map((site) => (
                      <li key={site} className="device-connections__site-row">
                        <span className="device-connections__site-name">{site}</span>
                        <Button size="sm" variant="ghost" loading={browserBusy} onClick={() => void runGuard(() => browserUseSiteRevoke(site))}>
                          移除
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="device-connections__site-add">
                  <input
                    className="device-connections__site-input"
                    value={siteInput}
                    placeholder="例如 https://example.com"
                    aria-label="添加允许的网站"
                    onChange={(event) => setSiteInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        addSite();
                      }
                    }}
                  />
                  <Button size="sm" loading={browserBusy} disabled={!siteInput.trim()} onClick={addSite}>
                    添加
                  </Button>
                </div>
              </div>
            ) : null}
            <SettingRow
              title="受控下载"
              desc={
                browserGuard?.downloadsManaged
                  ? "模型在受控标签页触发的下载会归到 OpenBuddy 的下载目录（browser-downloads），便于集中查看。"
                  : "下载留在浏览器默认位置；OpenBuddy 只记录落点并在活动时间线里显示。"
              }
              control={
                <Button
                  size="sm"
                  variant="ghost"
                  loading={browserBusy}
                  onClick={() => void runGuard(() => browserUseSetDownloadPolicy(!(browserGuard?.downloadsManaged ?? false)))}
                >
                  {browserGuard?.downloadsManaged ? "改回默认位置" : "归到下载目录"}
                </Button>
              }
            />
          </>
        ) : (
          <SettingRow
            icon={<ShieldQuestion size={16} />}
            title="浏览器扩展（原生）"
            desc="桌面版提供真实 Chrome 的扩展操控；当前宿主不提供。"
            control={<Tag>不可用</Tag>}
          />
        )}
        {hasComputerUse ? (
          <>
            <SettingRow
              icon={<ShieldQuestion size={16} />}
              title="电脑操控"
              desc={computerUseReason(computer)}
              control={
                <div className="device-connections__computer-actions">
                  <Tag tone={computerTone.tone}>{computerTone.label}</Tag>
                  {computer?.enabled ? (
                    <Button size="sm" variant="ghost" loading={computerBusy} onClick={() => void runComputer(() => computerUseSetEnabled(false))}>
                      关闭
                    </Button>
                  ) : (
                    <Button size="sm" loading={computerBusy} onClick={() => void runComputer(() => computerUseSetEnabled(true))}>
                      开启
                    </Button>
                  )}
                </div>
              }
            />
            {computer?.enabled && (
              <>
                <SettingRow
                  title="系统权限"
                  desc={
                    computerNotice ??
                    (computer.screenRecordingDenied
                      ? "截图需要在「系统设置 › 隐私与安全性 › 屏幕录制」中允许 OpenBuddy。"
                      : computer.available === false && computer.reason === "binary_missing"
                        ? "本机组件 agent-desktop 缺失，授权向导无法启动；请先安装完整桌面端。"
                        : "辅助功能与屏幕录制由操作系统管理。")
                  }
                  control={
                    <Button
                      size="sm"
                      loading={computerBusy}
                      disabled={computer.available === false && computer.reason === "binary_missing"}
                      onClick={() => void runComputer(async () => {
                        const result = await computerUseRequestAccess();
                        if (!result.launched) {
                          // 不抛错：把真实原因留在行内，用户能读、能照做；抛错只会滚到顶部。
                          setComputerNotice(result.message || "无法打开系统授权向导，请手动前往系统设置允许 OpenBuddy。");
                          return computerUseStatus();
                        }
                        setComputerNotice("已打开系统授权向导；允许后回到这里点「刷新」。");
                        return computerUseStatus();
                      })}
                    >
                      打开授权向导
                    </Button>
                  }
                />
                <SettingRow
                  title="可操作的应用"
                  desc={
                    visibleApps.length
                      ? `当前运行中的 ${visibleApps.length} 个应用都可被操作；模型每次点击 / 输入前都会在这台电脑上弹确认。`
                      : "没有检测到前台应用。打开要操作的应用后点「刷新」。"
                  }
                  control={
                    <div className="device-connections__computer-actions">
                      <Button size="sm" variant="ghost" loading={computerBusy} onClick={() => void load()}>
                        刷新
                      </Button>
                      {computer.busy && (
                        <Button size="sm" variant="ghost" onClick={() => void computerUseStop()}>
                          停止
                        </Button>
                      )}
                    </div>
                  }
                />
                {visibleApps.length > 0 && (
                  <div className="device-connections__app-chips" aria-label="当前运行的应用">
                    {visibleApps.slice(0, 12).map((app) => (
                      <Tag key={app.bundleId || app.name}>{app.name}</Tag>
                    ))}
                    {visibleApps.length > 12 ? <Tag>+{visibleApps.length - 12}</Tag> : null}
                  </div>
                )}
              </>
            )}
          </>
        ) : (
          <SettingRow
            icon={<ShieldQuestion size={16} />}
            title="电脑操控"
            desc="桌面版提供本机应用操控；当前宿主不提供。"
            control={<Tag>不可用</Tag>}
          />
        )}
      </SettingGroup>

      <p className="device-connections__footnote">
        这里只展示状态：手机配对在「手机接入」，连接器增删在「专家·技能·连接器」。所有工具调用仍走审批。
      </p>
    </SectionShell>
  );
}
