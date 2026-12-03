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
import { mobileDevicesList, type MobileDevicesAnswer } from "@openbuddy/client/api/native";
import { mcpList } from "@openbuddy/client/api/mcp";
import type { McpServerEntry } from "@openbuddy/protocol/dto";
import { useCapability } from "@/app/state/capabilities-store";
import { Button, EmptyState, Tag } from "@/shared/ui";
import { formatMb, formatUptime } from "@/shared/lib/metrics";
import { SectionShell, SettingGroup, SettingRow } from "./shared";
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

/** Switch to another settings section in the same window (no second settings window). */
function openSection(section: string) {
  window.dispatchEvent(new CustomEvent("openbuddy:settings-section", { detail: { section } }));
}

export function DeviceConnectionsPanel() {
  const hasStats = useCapability("host_stats");
  const hasMobile = useCapability("mobile_pair_start");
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
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }, [hasStats, hasMobile]);

  useEffect(() => {
    void load();
  }, [load]);

  const browser = browserConnector(connectors);
  const browserBadge = connectorStatus(browser);
  const phones = activeDevices(mobile);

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

      <SettingGroup title="浏览器与桌面操控">
        <SettingRow
          icon={<MonitorSmartphone size={16} />}
          title="浏览器操控"
          desc={
            browser
              ? `通过 ${browser.name} 打开页面、点击与截图；第一次调用仍需在审批卡里放行。`
              : "需要一个 Playwright 类的 MCP 连接器；到「专家·技能·连接器 → 连接器」添加后在此查看状态。"
          }
          control={<Tag tone={browserBadge.tone}>{browserBadge.label}</Tag>}
        />
        <SettingRow
          icon={<ShieldQuestion size={16} />}
          title="电脑操控"
          desc="需要独立的受控 MCP，默认关闭、逐次确认。当前版本不提供，也不在后台开启任何屏幕权限。"
          control={<Tag>暂未开放</Tag>}
        />
      </SettingGroup>

      <p className="device-connections__footnote">
        这里只展示状态：手机配对在「手机接入」，连接器增删在「专家·技能·连接器」。所有工具调用仍走审批。
      </p>
    </SectionShell>
  );
}
