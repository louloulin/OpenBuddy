import { useCallback, useEffect, useMemo, useState } from "react";
import { automationsSetStatus, automationsSnapshot } from "@openbuddy/client/api/automations";
import type { Automation } from "@openbuddy/protocol/dto";
import { Button } from "@/shared/ui/Button";
import { Tag } from "@/shared/ui/Tag";
import { timeUntil } from "@/shared/lib/files/file-utils";
import { useLocale } from "@/shared/i18n";
import "./home-schedule.css";

/**
 * 首页定时任务卡 (20261202-buddy C5-9 / WorkBuddy home.schedule 对齐)。
 * 只读列表 + 暂停/恢复；没有任务时整卡隐藏，保持首页轻量。
 */
export function HomeScheduleCard({ onOpenAutomation }: { onOpenAutomation?: () => void }) {
  const { locale } = useLocale();
  const [items, setItems] = useState<Automation[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [, setTick] = useState(0);

  const load = useCallback(async () => {
    try {
      const snapshot = await automationsSnapshot();
      setItems(snapshot.automations.filter((item) => item.status === "ACTIVE" || item.status === "PAUSED"));
    } catch {
      // 首页不展示定时任务的错误；自动化页仍可看到完整状态。
      setItems([]);
    }
  }, []);

  useEffect(() => {
    void load();
    const refresh = window.setInterval(() => void load(), 60_000);
    return () => window.clearInterval(refresh);
  }, [load]);

  // 每分钟刷新一次倒计时文案，不重新请求。
  useEffect(() => {
    const tick = window.setInterval(() => setTick((value) => value + 1), 30_000);
    return () => window.clearInterval(tick);
  }, []);

  const visible = useMemo(() => {
    const rank = (item: Automation) => (item.status === "ACTIVE" ? 0 : 1);
    return [...items]
      .sort((a, b) => rank(a) - rank(b) || (Date.parse(a.nextRunAt ?? "") || Infinity) - (Date.parse(b.nextRunAt ?? "") || Infinity))
      .slice(0, 3);
  }, [items]);

  if (visible.length === 0) return null;

  const toggle = async (item: Automation) => {
    setBusyId(item.id);
    try {
      await automationsSetStatus(item.id, item.status === "ACTIVE" ? "PAUSED" : "ACTIVE");
      await load();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="home__schedule" aria-label="定时任务">
      <div className="home__schedule-head">
        <h2 className="home__schedule-title">定时任务</h2>
        {onOpenAutomation ? (
          <button type="button" className="home__schedule-more" onClick={onOpenAutomation}>
            查看全部
          </button>
        ) : null}
      </div>
      <ul className="home__schedule-list">
        {visible.map((item) => {
          const active = item.status === "ACTIVE";
          return (
            <li key={item.id} className="home__schedule-row">
              <div className="home__schedule-main">
                <span className="home__schedule-name">{item.name}</span>
                <span className="home__schedule-time">
                  {active ? timeUntil(item.nextRunAt, locale) : "已暂停"}
                </span>
              </div>
              <div className="home__schedule-actions">
                <Tag tone={active ? "brand" : "default"}>{active ? "进行中" : "已暂停"}</Tag>
                <Button
                  size="sm"
                  variant="ghost"
                  loading={busyId === item.id}
                  onClick={() => void toggle(item)}
                >
                  {active ? "暂停" : "恢复"}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
