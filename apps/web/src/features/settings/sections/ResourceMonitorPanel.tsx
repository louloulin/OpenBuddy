/**
 * 资源监控 (20261202-buddy C5-11)。
 *
 * 只读展示本机指标：进程内存、CPU 负载、应用数据盘空间与系统运行时长。
 * 数据来自宿主 `host_stats`（`packages/host/src/modules/host.ts`），每 5 秒刷新一次，
 * 不落盘、不上传。浏览器预览没有宿主命令时显示明确的不可用说明。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, Check, Copy, Cpu, HardDrive, MemoryStick, RefreshCw } from "@/shared/icons/lucide";
import { hostStats, type HostStats } from "@openbuddy/client/api/host";
import { clipboardWriteText } from "@openbuddy/client/api/native";
import { useCapability } from "@/app/state/capabilities-store";
import { Button, EmptyState, ErrorState, LoadingState, Switch } from "@/shared/ui";
import { clampPercent, formatMb, formatUptime } from "@/shared/lib/metrics";
import { SectionShell, SettingGroup, SettingRow } from "./shared";
import "./resource-monitor.css";

export { clampPercent, formatMb, formatUptime } from "@/shared/lib/metrics";

/** Printed by the 复制诊断 button; plain text so it can go into a bug report. */
export function diagnosticsText(stats: HostStats): string {
  const lines = [
    `OpenBuddy 资源快照 ${stats.at}`,
    `平台：${stats.system.platform}/${stats.system.arch} · Node ${stats.system.node}${stats.system.electron ? ` · Electron ${stats.system.electron}` : ""}`,
    `进程内存：RSS ${formatMb(stats.process.rssMb)} · 堆 ${formatMb(stats.process.heapUsedMb)} / ${formatMb(stats.process.heapTotalMb)} · 外部 ${formatMb(stats.process.externalMb)}`,
    `CPU：${stats.cpu.count} 核 · 负载 ${stats.cpu.load1} / ${stats.cpu.load5} / ${stats.cpu.load15}`,
    `系统运行：${formatUptime(stats.system.uptimeSec)}`,
  ];
  if (stats.disk) lines.push(`磁盘：${formatMb(stats.disk.freeMb)} 可用 / ${formatMb(stats.disk.totalMb)}（${stats.disk.path}）`);
  return lines.join("\n");
}

interface MetricCard {
  key: string;
  icon: React.ReactNode;
  label: string;
  value: string;
  hint: string;
  percent?: number;
}

export function ResourceMonitorPanel() {
  const available = useCapability("host_stats");
  const [stats, setStats] = useState<HostStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [auto, setAuto] = useState(true);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      setStats(await hostStats());
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!available) { setLoading(false); return; }
    void load();
  }, [available, load]);

  useEffect(() => {
    if (!available || !auto) return;
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [available, auto, load]);

  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);

  const copy = async () => {
    if (!stats) return;
    try {
      await clipboardWriteText(diagnosticsText(stats));
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard may be unavailable in a sandboxed preview */
    }
  };

  const cards: MetricCard[] = stats ? [
    {
      key: "memory",
      icon: <MemoryStick size={16} />,
      label: "进程内存",
      value: formatMb(stats.process.rssMb),
      hint: `堆 ${formatMb(stats.process.heapUsedMb)} / ${formatMb(stats.process.heapTotalMb)} · 外部 ${formatMb(stats.process.externalMb)}`,
      percent: clampPercent(stats.process.heapTotalMb ? (stats.process.heapUsedMb / stats.process.heapTotalMb) * 100 : 0),
    },
    {
      key: "cpu",
      icon: <Cpu size={16} />,
      label: "CPU 负载",
      value: `${stats.cpu.load1}`,
      hint: `${stats.cpu.count} 核 · 5 分钟 ${stats.cpu.load5} · 15 分钟 ${stats.cpu.load15}`,
      percent: clampPercent(stats.cpu.count ? (stats.cpu.load1 / stats.cpu.count) * 100 : 0),
    },
  ] : [];
  if (stats?.disk) {
    cards.push({
      key: "disk",
      icon: <HardDrive size={16} />,
      label: "磁盘可用",
      value: formatMb(stats.disk.freeMb),
      hint: `共 ${formatMb(stats.disk.totalMb)} · ${stats.disk.path}`,
      percent: clampPercent(stats.disk.totalMb ? ((stats.disk.totalMb - stats.disk.freeMb) / stats.disk.totalMb) * 100 : 0),
    });
  }
  if (stats) {
    cards.push({
      key: "uptime",
      icon: <Activity size={16} />,
      label: "系统运行",
      value: formatUptime(stats.system.uptimeSec),
      hint: `${stats.system.platform}/${stats.system.arch} · Node ${stats.system.node}`,
    });
  }

  return (
    <SectionShell
      title="资源监控"
      desc="本机内存、CPU 负载与磁盘占用，只读取、不上传；默认每 5 秒自动刷新。"
    >
      {!available ? (
        <EmptyState
          inline
          title="此环境不支持资源监控"
          description="资源监控需要桌面版宿主提供 host_stats；浏览器预览不读取本机指标。"
        />
      ) : (
        <>
          <SettingGroup>
            <SettingRow
              icon={<Activity size={16} />}
              title="实时采样"
              desc={stats ? `上次采样 ${new Date(stats.at).toLocaleTimeString("zh-CN", { hour12: false })}` : "正在读取本机指标…"}
              control={
                <div className="resource-monitor__actions">
                  <label className="resource-monitor__auto">
                    <Switch checked={auto} onChange={setAuto} label="自动刷新（5 秒）" />
                    <span>自动刷新</span>
                  </label>
                  <Button size="sm" leadingIcon={<RefreshCw size={14} />} onClick={() => void load()} loading={loading && !stats}>
                    刷新
                  </Button>
                </div>
              }
            >
              {error ? (
                <ErrorState inline message={error} onRetry={() => void load()} />
              ) : loading && !stats ? (
                <LoadingState inline label="正在读取本机指标…" />
              ) : (
                <ul className="resource-grid" aria-label="本机资源指标">
                  {cards.map((card) => (
                    <li className="resource-card" key={card.key}>
                      <div className="resource-card__head">
                        <span className="resource-card__icon" aria-hidden="true">{card.icon}</span>
                        <span className="resource-card__label">{card.label}</span>
                      </div>
                      <div className="resource-card__value">{card.value}</div>
                      {card.percent !== undefined && (
                        <div
                          className="resource-card__bar"
                          role="progressbar"
                          aria-label={`${card.label} 使用率`}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={card.percent}
                        >
                          <span className="resource-card__fill" style={{ width: `${card.percent}%` }} />
                        </div>
                      )}
                      <p className="resource-card__hint" title={card.hint}>{card.hint}</p>
                    </li>
                  ))}
                </ul>
              )}
              {stats && (
                <div className="resource-monitor__foot">
                  <p className="resource-monitor__note">
                    {stats.system.electron ? `Electron ${stats.system.electron} · ` : ""}Node {stats.system.node}
                    {stats.cpu.model ? ` · ${stats.cpu.model}` : ""}
                  </p>
                  <Button
                    size="sm"
                    variant="ghost"
                    leadingIcon={copied ? <Check size={14} /> : <Copy size={14} />}
                    onClick={() => void copy()}
                  >
                    {copied ? "已复制" : "复制诊断"}
                  </Button>
                </div>
              )}
            </SettingRow>
          </SettingGroup>
          <p className="resource-monitor__privacy">指标只来自本机进程与操作系统，不会上传；关闭此页即停止采样。</p>
        </>
      )}
    </SectionShell>
  );
}
