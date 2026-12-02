#!/usr/bin/env node
/**
 * 体验指标日采样 (20261130-buddy B5-2 / §10.3)。
 *
 * 从 `<appData>` 读进化数据，算可自动化的指标并落一份带日期的快照：
 *   node tools/verify/experience-metrics.mjs --data-dir <appData> [--days 7] [--out <path>] [--print]
 *
 * 数据来源（都由主进程写）：
 *   - `<appData>/evolution/signals/YYYY-MM-DD.jsonl`：每行一个 EvolutionSignal（turn / feedback / …）；
 *   - `<appData>/evolution/candidates.json`：`{ schemaVersion, candidates: [{ status, … }] }`。
 *
 * 说明：
 *   - 「被注入经验回合的赞/踩比」用 feedback 的 refs.lessons 是否非空区分注入 / 未注入；
 *   - 「蒸馏额外 token」当前蒸馏是确定性启发式、不调模型，记 0；
 *   - 「技能页点击数」「对话创建试跑通过率」属交互/样本型，无法从盘上数据得出，快照里标 null。
 */
import { readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";

const argOf = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const flag = (name) => process.argv.includes(`--${name}`);

const ratio = (signals) => {
  const up = signals.filter((s) => s.value === "up").length;
  const down = signals.filter((s) => s.value === "down").length;
  return up + down ? up / (up + down) : null;
};
const hasLessons = (s) => Array.isArray(s?.refs?.lessons) && s.refs.lessons.length > 0;

/** Pure aggregation, exported for tests/harness. */
export function summarize(signals, candidates) {
  const feedback = signals.filter((s) => s.kind === "feedback");
  const injected = feedback.filter(hasLessons);
  const plain = feedback.filter((s) => !hasLessons(s));
  const decided = candidates.filter((c) => c.status === "accepted" || c.status === "rejected");
  const accepted = candidates.filter((c) => c.status === "accepted").length;
  const acceptRate = decided.length ? accepted / decided.length : null;
  const injectedRatio = ratio(injected);
  const plainRatio = ratio(plain);
  return {
    signals: { total: signals.length, turns: signals.filter((s) => s.kind === "turn").length },
    feedback: {
      up: feedback.filter((s) => s.value === "up").length,
      down: feedback.filter((s) => s.value === "down").length,
      ratio: ratio(feedback),
    },
    injectedVsPlain: { injected: injectedRatio, plain: plainRatio },
    candidates: {
      pending: candidates.filter((c) => c.status === "pending").length,
      accepted,
      rejected: decided.length - accepted,
      acceptRate,
    },
    distill: { modelTokens: 0, note: "确定性启发式蒸馏，不调模型" },
    // 交互/样本型，盘上数据无法得出：
    skillPageClicksToFirstInstall: null,
    pluginChatTryRunPassRate: null,
  };
}

/** Which §10.3 targets the snapshot meets; null = 数据不足/不适用。 */
export function verdict(summary) {
  const pass = (v) => (v === null || v === undefined ? null : v);
  return {
    acceptRateTarget: 0.5,
    acceptRate: pass(summary.candidates.acceptRate),
    acceptRateOk: summary.candidates.acceptRate === null ? null : summary.candidates.acceptRate >= 0.5,
    injectedNotBelowPlain:
      summary.injectedVsPlain.injected === null || summary.injectedVsPlain.plain === null
        ? null
        : summary.injectedVsPlain.injected >= summary.injectedVsPlain.plain,
    distillTokenOk: true, // 恒为 0
  };
}

async function readSignals(dataDir, days) {
  const dir = join(dataDir, "evolution", "signals");
  if (!existsSync(dir)) return [];
  const cutoff = Date.now() - days * 86_400_000;
  const out = [];
  for (const file of (await readdir(dir)).filter((f) => f.endsWith(".jsonl"))) {
    let text = "";
    try {
      text = await readFile(join(dir, file), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const signal = JSON.parse(line);
        const at = Date.parse(signal.ts);
        if (Number.isNaN(at) || at >= cutoff) out.push(signal);
      } catch {
        /* 跳过坏行 */
      }
    }
  }
  return out;
}

async function readCandidates(dataDir) {
  const file = join(dataDir, "evolution", "candidates.json");
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    return Array.isArray(parsed?.candidates) ? parsed.candidates : [];
  } catch {
    return [];
  }
}

async function main() {
  const dataDir = argOf("data-dir");
  if (!dataDir) {
    console.error("usage: experience-metrics.mjs --data-dir <appData> [--days 7] [--out <path>] [--print]");
    process.exit(2);
  }
  const days = Number(argOf("days", "7")) || 7;
  const signals = await readSignals(dataDir, days);
  const candidates = await readCandidates(dataDir);
  const summary = summarize(signals, candidates);
  const snapshot = { date: new Date().toISOString().slice(0, 10), days, generatedAt: new Date().toISOString(), ...summary, verdict: verdict(summary) };

  const out = resolve(argOf("out", join(process.cwd(), "docs", "metrics", `experience-${snapshot.date}.json`)));
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify(snapshot, null, 2)}\n`);
  console.log(JSON.stringify({ out, ...snapshot }, null, 2));
  if (!flag("print")) console.error(`written: ${out}`);
}

if (import.meta.url === `file://${resolve(process.argv[1] ?? "")}`) void main();
