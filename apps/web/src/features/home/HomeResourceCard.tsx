/**
 * 首页资源快照卡（实验室开关，C5-11）。
 *
 * 只在实验室开启且宿主提供 `host_stats` 时出现；每 10 秒刷新一次，只展示本机
 * 内存 / CPU 负载 / 磁盘可用，不上传。「详情」打开设置里的完整资源监控。
 */
import { useCallback, useEffect, useState } from "react";
import { Activity, ArrowUpRight, Cpu, HardDrive, MemoryStick, RefreshCw } from "@/shared/icons/lucide";
import { hostStats, type HostStats } from "@openbuddy/client/api/host";
import { useCapability } from "@/app/state/capabilities-store";
import { Button } from "@/shared/ui";
import { formatMb } from "@/shared/lib/metrics";
import "./home-resource.css";

const REFRESH_MS = 10_000;

export function HomeResourceCard() {
  const available = useCapability("host_stats");
  const [stats, setStats] = useState<HostStats | null>(null);

  const load = useCallback(async () => {
    try {
      setStats(await hostStats());
    } catch {
      /* the card is optional; keep the last sample or stay hidden */
    }
  }, []);

  useEffect(() => {
    if (!available) return;
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [available, load]);

  if (!available || !stats) return null;

  const openDetails = () =>
    window.dispatchEvent(new CustomEvent("openbuddy:open-settings", { detail: { section: "resource-monitor" } }));

  return (
    <section className="home__resource home-resource" aria-label="本机资源">
      <header className="home-resource__head">
        <span className="home-resource__title">
          <Activity size={14} aria-hidden="true" /> 本机资源
        </span>
        <div className="home-resource__actions">
          <Button
            variant="ghost"
            size="sm"
            aria-label="刷新资源快照"
            title="刷新资源快照"
            leadingIcon={<RefreshCw size={13} />}
            onClick={() => void load()}
          />
          <Button
            variant="ghost"
            size="sm"
            aria-label="打开资源监控设置"
            leadingIcon={<ArrowUpRight size={13} />}
            onClick={openDetails}
          >
            详情
          </Button>
        </div>
      </header>
      <ul className="home-resource__grid">
        <li className="home-resource__item">
          <span className="home-resource__icon" aria-hidden="true"><MemoryStick size={14} /></span>
          <span className="home-resource__label">内存</span>
          <span className="home-resource__value">{formatMb(stats.process.rssMb)}</span>
        </li>
        <li className="home-resource__item">
          <span className="home-resource__icon" aria-hidden="true"><Cpu size={14} /></span>
          <span className="home-resource__label">负载</span>
          <span className="home-resource__value">{stats.cpu.load1}</span>
        </li>
        <li className="home-resource__item">
          <span className="home-resource__icon" aria-hidden="true"><HardDrive size={14} /></span>
          <span className="home-resource__label">磁盘可用</span>
          <span className="home-resource__value">{stats.disk ? formatMb(stats.disk.freeMb) : "—"}</span>
        </li>
      </ul>
    </section>
  );
}
