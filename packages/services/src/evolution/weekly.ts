import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { EvolutionSignal } from "@openbuddy/protocol/evolution";
import type { DiscoverFeed, FeaturedWorkflow, FrequentPractice, WeeklyReport } from "@openbuddy/protocol/discover";
import { dayKey, signalStore } from "./signals.js";

/**
 * 「发现」页 (20261130-buddy B4-4) 的数据：进化周报 + 本机最常用的做法 + 精选工作流。
 *
 * - 周报只统计最近 N 天（默认 7）的信号：回合数、赞踩、隐式信号分布、用得最多的技能/插件/专家；
 *   `highlights` 取同一时间段里蒸馏任务（B3-4）写入或更新的 `<appData>/evolution/lessons/*.md` 标题。
 * - 没有任何回合与反馈时 `weekly` 不返回，界面退回只展示精选。
 * - 只读，不改任何文件。
 */
const TOP_N = 5;
const MAX_HIGHLIGHTS = 6;
const IMPLICIT = new Set(["regenerate", "abort", "approval_denied", "tool_failure", "artifact_saved", "artifact_exported", "artifact_copied", "followup_clicked", "edit_resend"]);

export const FEATURED_WORKFLOWS: FeaturedWorkflow[] = [
  { id: "weekly-report", title: "周报生成", description: "汇总本周的会议、文档和待办，写成一份结构化周报。", prompt: "帮我整理本周工作，生成一份周报：本周完成、进行中、下周计划、风险。" },
  { id: "meeting-notes", title: "会议纪要", description: "把零散记录整理成纪要，提取结论与待办。", prompt: "把下面的会议记录整理成纪要，列出结论、待办和负责人：" },
  { id: "data-analysis", title: "表格数据分析", description: "读一份表格，给出关键指标、趋势和图表。", prompt: "分析我给你的表格数据，说明关键指标和趋势，并画出图表。" },
  { id: "research-brief", title: "资料调研", description: "围绕一个主题检索资料，输出带出处的简报。", prompt: "围绕这个主题做一次资料调研，输出带出处的简报：" },
  { id: "make-plugin", title: "把常做的事做成插件", description: "描述一件反复做的事，生成可复用的插件草稿。", prompt: "我经常要做这件事，帮我做成一个插件：" },
];

const top = (counts: Map<string, number>) =>
  [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, TOP_N).map(([id, count]) => ({ id, count }));
const bump = (map: Map<string, number>, key: string | undefined) => {
  if (key) map.set(key, (map.get(key) ?? 0) + 1);
};

export interface WeeklyHighlight {
  kind: string;
  title: string;
  detail?: string;
}

/** Pure: aggregate signals (already limited to the window) into a report; undefined when there is nothing to show. */
export function buildWeeklyReport(signals: EvolutionSignal[], window: { from: string; to: string }, highlights: WeeklyHighlight[] = []): WeeklyReport | undefined {
  const skills = new Map<string, number>();
  const plugins = new Map<string, number>();
  const experts = new Map<string, number>();
  const implicit: Record<string, number> = {};
  let turns = 0;
  let up = 0;
  let down = 0;
  // Latest feedback per turn wins (a 👍 later changed to 👎 counts once); feedback_clear removes it.
  const feedback = new Map<string, "up" | "down">();
  for (const signal of signals) {
    if (signal.kind === "turn") {
      turns += 1;
      for (const id of new Set(signal.refs?.skills ?? [])) bump(skills, id);
      for (const id of new Set(signal.refs?.plugins ?? [])) bump(plugins, id);
      bump(experts, signal.refs?.expertId);
    } else if (signal.kind === "feedback" && (signal.value === "up" || signal.value === "down")) {
      feedback.set(`${signal.sessionId}\n${signal.turnId ?? signal.ts}`, signal.value);
    } else if (signal.kind === "feedback_clear") {
      feedback.delete(`${signal.sessionId}\n${signal.turnId ?? ""}`);
    } else if (IMPLICIT.has(signal.kind)) {
      implicit[signal.kind] = (implicit[signal.kind] ?? 0) + (typeof signal.value === "number" && signal.value > 0 ? signal.value : 1);
    }
  }
  for (const value of feedback.values()) value === "up" ? up++ : down++;
  if (!turns && !up && !down && !highlights.length) return undefined;
  return {
    ...window,
    turns,
    feedbackUp: up,
    feedbackDown: down,
    topSkills: top(skills),
    topPlugins: top(plugins),
    topExperts: top(experts),
    implicit,
    highlights: highlights.slice(0, MAX_HIGHLIGHTS),
  };
}

/** Most-used skills / plugins / experts across the whole retained window (30 days). */
export function frequentPractices(signals: EvolutionSignal[]): FrequentPractice[] {
  const counts = new Map<string, { kind: FrequentPractice["kind"]; id: string; count: number }>();
  const add = (kind: FrequentPractice["kind"], id: string) => {
    const key = `${kind}:${id}`;
    const entry = counts.get(key) ?? { kind, id, count: 0 };
    entry.count += 1;
    counts.set(key, entry);
  };
  for (const signal of signals) {
    if (signal.kind !== "turn") continue;
    for (const id of new Set(signal.refs?.skills ?? [])) add("skill", id);
    for (const id of new Set(signal.refs?.plugins ?? [])) add("plugin", id);
    if (signal.refs?.expertId) add("expert", signal.refs.expertId);
  }
  return [...counts.values()].filter((e) => e.count >= 2).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id)).slice(0, 8);
}

const frontValue = (text: string, key: string) => {
  const head = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
  const line = head.split("\n").find((l) => l.startsWith(`${key}:`));
  return line?.slice(key.length + 1).trim().replace(/^["']|["']$/g, "") || undefined;
};

/** Lessons the distillation job wrote or updated since `sinceMs` (title + status), newest first. */
export async function recentLessons(appData: string, sinceMs: number): Promise<WeeklyHighlight[]> {
  const dir = join(appData, "evolution", "lessons");
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith(".md")).slice(0, 1000);
  } catch {
    return [];
  }
  const out: Array<WeeklyHighlight & { at: number }> = [];
  for (const name of names) {
    try {
      const file = join(dir, name);
      const info = await stat(file);
      if (!info.isFile() || info.mtimeMs < sinceMs || info.size > 64_000) continue;
      const text = await readFile(file, "utf8");
      const status = frontValue(text, "status");
      if (status === "retired") continue;
      const title = frontValue(text, "title") ?? name.replace(/\.md$/, "");
      out.push({ kind: status === "active" ? "lesson" : "lesson_candidate", title, ...(frontValue(text, "trigger") ? { detail: frontValue(text, "trigger") } : {}), at: info.mtimeMs });
    } catch {
      /* unreadable lesson: skip */
    }
  }
  return out.sort((a, b) => b.at - a.at).map(({ at: _at, ...rest }) => rest);
}

export async function discoverFeed(appData: string, { days = 7, now = new Date() }: { days?: number; now?: Date } = {}): Promise<DiscoverFeed> {
  const store = signalStore(appData);
  const all = await store.list({ days: 30 });
  const fromDate = new Date(now.getTime() - (days - 1) * 86_400_000);
  const from = dayKey(fromDate);
  const week = all.filter((s) => dayKey(new Date(s.ts)) >= from);
  const sinceMs = new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate()).getTime();
  const weekly = buildWeeklyReport(week, { from, to: dayKey(now) }, await recentLessons(appData, sinceMs));
  return { ...(weekly ? { weekly } : {}), featured: FEATURED_WORKFLOWS, frequent: frequentPractices(all) };
}
