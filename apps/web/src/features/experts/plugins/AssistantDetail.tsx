/**
 * 「数字助理」详情页 (20261130-buddy §7.6 / B2-7)：一个会自己成长的插件。
 * 三个页签 —— 首页（上岗天数 / 完成任务 / 活跃热力图）、对话任务（交给它做过的事）、
 * 记忆（在协作中沉淀的技能与经验，scope 为 `expert:<id>` 的经验 + 该插件的技能演进）。
 * 数据全部来自本机：`plugins_usage_get` 的计数与 `evolution_candidates_list`。
 */
import { useEffect, useMemo, useState } from "react";
import { evolutionCandidatesList, pluginsUsageGet, type PluginUsage } from "@openbuddy/client/agent-client";
import type { EvolutionCandidate } from "@openbuddy/protocol/evolution";
import { formatTime, type PluginRow } from "./plugin-model";
import "./assistant-detail.css";

type Tab = "home" | "tasks" | "memory";
const TABS: { key: Tab; label: string }[] = [
  { key: "home", label: "首页" },
  { key: "tasks", label: "对话任务" },
  { key: "memory", label: "记忆" },
];

const KIND_LABEL: Record<string, string> = { skills: "技能", commands: "命令", mcp: "连接器", hooks: "钩子" };
const STATUS_LABEL: Record<string, string> = { pending: "待确认", accepted: "已沉淀", rejected: "已忽略" };

const DAY_MS = 86_400_000;
const ymd = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** 本周为最后一列、周日为每列第一格的活跃热力图；未使用的日子也画出来，形成连续网格。 */
function buildHeatmap(days: Record<string, number>, weeks = 20) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = new Date(today);
  start.setDate(start.getDate() - (weeks * 7 - 1));
  start.setDate(start.getDate() - start.getDay()); // 回退到所在周的周日
  const max = Object.values(days).reduce((n, v) => Math.max(n, v), 0);
  const columns: Array<Array<{ key: string; count: number; label: string; level: number }>> = [];
  const cursor = new Date(start);
  for (let w = 0; w < weeks; w += 1) {
    const column = [];
    for (let d = 0; d < 7; d += 1) {
      const key = ymd(cursor);
      const count = days[key] ?? 0;
      const ratio = max > 0 ? count / max : 0;
      const level = count === 0 ? 0 : ratio > 0.75 ? 4 : ratio > 0.5 ? 3 : ratio > 0.25 ? 2 : 1;
      column.push({ key, count, level, label: `${cursor.getMonth() + 1}月${cursor.getDate()}日 · ${count} 次` });
      cursor.setDate(cursor.getDate() + 1);
    }
    columns.push(column);
  }
  return columns;
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="ad-stat">
      <span className="ad-stat-value">{value}</span>
      <span className="ad-stat-label">{label}</span>
      {hint && <span className="ad-stat-hint">{hint}</span>}
    </div>
  );
}

export function AssistantDetail({ plugin }: { plugin: PluginRow }) {
  const [tab, setTab] = useState<Tab>("home");
  const [usage, setUsage] = useState<PluginUsage | null | undefined>(undefined);
  const [candidates, setCandidates] = useState<EvolutionCandidate[] | null>(null);

  useEffect(() => {
    if (!plugin.id) return void setUsage(null);
    let live = true;
    pluginsUsageGet(plugin.id)
      .then((result) => live && setUsage(result.usage))
      .catch(() => live && setUsage(null));
    return () => void (live = false);
  }, [plugin.id]);

  useEffect(() => {
    let live = true;
    evolutionCandidatesList()
      .then((list) => live && setCandidates(list))
      .catch(() => live && setCandidates([]));
    return () => void (live = false);
  }, []);

  const days = usage?.days ?? {};
  const heatmap = useMemo(() => buildHeatmap(days), [usage]);
  const activeDays = Object.values(days).filter((n) => n > 0).length;
  const tenure = plugin.installedAt ? Math.max(1, Math.floor((Date.now() - plugin.installedAt) / DAY_MS) + 1) : undefined;

  const components = useMemo(() => {
    const entries = Object.entries(usage?.components ?? {});
    entries.sort((a, b) => b[1].count - a[1].count);
    return entries.map(([key, counter]) => {
      const [kind, ...rest] = key.split("/");
      return { key, label: KIND_LABEL[kind] ?? kind, name: rest.join("/") || kind, ...counter };
    });
  }, [usage]);

  const grown = useMemo(() => {
    if (!candidates) return null;
    const skills = candidates.filter((c) => c.kind === "skill" && c.skillId === plugin.id);
    const lessons = candidates.filter((c) => c.kind === "lesson" && c.scope === `expert:${plugin.id}`);
    return { skills, lessons };
  }, [candidates, plugin.id]);

  const skills = plugin.skillNames ?? [];
  const agents = plugin.agentNames ?? [];

  return (
    <div className="ad">
      <div className="pl-detail-tabs" role="tablist" aria-label="数字助理详情">
        {TABS.map((item) => (
          <button key={item.key} type="button" role="tab" aria-selected={tab === item.key} className="pl-detail-tab" onClick={() => setTab(item.key)}>
            {item.label}
          </button>
        ))}
      </div>

      {tab === "home" && (
        <section className="ad-home" aria-label="首页">
          <div className="ad-stats">
            <Stat label="上岗天数" value={tenure ? `${tenure} 天` : "—"} hint={plugin.installedAt ? formatTime(plugin.installedAt) : "刚上岗"} />
            <Stat label="完成任务" value={usage ? `${usage.count} 次` : "—"} hint={usage?.lastUsedAt ? `最近 ${formatTime(usage.lastUsedAt)}` : "还没派过活"} />
            <Stat label="活跃天数" value={`${activeDays} 天`} hint="近 20 周" />
          </div>

          <div className="ad-card" aria-label="活跃热力图">
            <div className="ad-card-head">
              <h3 className="pl-section-title">活跃热力图</h3>
              <span className="pl-muted">越深的格子代表那天它被用得越多</span>
            </div>
            <div className="ad-heat" role="img" aria-label={`近 ${heatmap.length} 周活跃度`}>
              {heatmap.map((column, index) => (
                <div key={index} className="ad-heat-col">
                  {column.map((cell) => (
                    <span key={cell.key} className={`ad-heat-cell ad-heat-cell--l${cell.level}`} title={`${cell.key} · ${cell.label}`} />
                  ))}
                </div>
              ))}
            </div>
            <div className="ad-heat-legend">
              <span className="pl-muted">少</span>
              {[0, 1, 2, 3, 4].map((level) => <span key={level} className={`ad-heat-cell ad-heat-cell--l${level}`} />)}
              <span className="pl-muted">多</span>
            </div>
          </div>

          {(skills.length > 0 || agents.length > 0) && (
            <div className="ad-card">
              <h3 className="pl-section-title">它能做什么</h3>
              <div className="ad-chips">
                {agents.map((name) => <span key={`a:${name}`} className="ad-chip ad-chip--expert">专家 · {name}</span>)}
                {skills.map((name) => <span key={`s:${name}`} className="ad-chip">技能 · {name}</span>)}
              </div>
            </div>
          )}
        </section>
      )}

      {tab === "tasks" && (
        <section aria-label="对话任务">
          {components.length === 0 ? (
            <div className="ad-empty">
              <p className="pl-muted">还没有交给它做过的事。在对话里召唤它，用过的技能和连接器会记在这里。</p>
            </div>
          ) : (
            <ul className="pl-items">
              {components.map((item) => (
                <li key={item.key} className="pl-item">
                  <span className="pl-item-kind">{item.label}</span>
                  <span style={{ flex: 1 }}>{item.name}</span>
                  <span className="pl-muted">{item.count} 次</span>
                  <span className="pl-muted">{formatTime(item.lastUsedAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {tab === "memory" && (
        <section aria-label="记忆">
          <p className="pl-muted ad-memory-hint">在协作中沉淀的技能与经验，用得越多越懂你。可以在这里查看，去「自我进化」确认。</p>
          {grown === null ? null : grown.skills.length === 0 && grown.lessons.length === 0 ? (
            <div className="ad-empty">
              <p className="pl-muted">还没有沉淀。当它完成足够多的同类任务，新的技能和经验会出现在这里，等你确认。</p>
            </div>
          ) : (
            <div className="ad-grown">
              {grown.lessons.length > 0 && (
                <div className="ad-grown-group">
                  <h3 className="pl-section-title">经验</h3>
                  <ul className="ad-grown-list">
                    {grown.lessons.map((item) => (
                      <li key={item.id} className="ad-grown-item">
                        <div className="ad-grown-head">
                          <span className="ad-grown-title">{item.title}</span>
                          <span className={`pl-tag ad-grown-status ad-grown-status--${item.status}`}>{STATUS_LABEL[item.status] ?? item.status}</span>
                        </div>
                        {item.detail && <p className="ad-grown-body">{item.detail}</p>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {grown.skills.length > 0 && (
                <div className="ad-grown-group">
                  <h3 className="pl-section-title">技能演进</h3>
                  <ul className="ad-grown-list">
                    {grown.skills.map((item) => (
                      <li key={item.id} className="ad-grown-item">
                        <div className="ad-grown-head">
                          <span className="ad-grown-title">{item.title}</span>
                          <span className={`pl-tag ad-grown-status ad-grown-status--${item.status}`}>{STATUS_LABEL[item.status] ?? item.status}</span>
                        </div>
                        {item.summary && <p className="ad-grown-body">{item.summary}</p>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
