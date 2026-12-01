/**
 * 技能补丁 A/B 评估 (20261130-buddy §6.6 / B3-6)。
 *
 * 评估集来自用过该技能的历史回合与插件清单的 `evals`：每条是一个用例，辅助模型对**旧版**与
 * **新版**分别打分，用户最终是否满意给一个标签。这里只做纯计算（不打模型、不读盘）：
 * - `winRate`：新版得分高于旧版的用例比例（平局记 0.5）；
 * - `auc`：把新版得分当排序分数、以用户是否满意为正例的 ROC AUC（并列记 0.5）。
 *
 * 晋升门槛：评估集 ≥ 8 条，且 `winRate ≥ 0.55`、`AUC ≥ 0.60`。不足 8 条时只给候选、不自动晋升。
 */
export const AB_MIN_SAMPLES = 8;
export const AB_MIN_WIN_RATE = 0.55;
export const AB_MIN_AUC = 0.6;

export interface ABSample {
  /** Score the auxiliary model gave the current version (0..1). */
  baseline: number;
  /** Score it gave the proposed patch (0..1). */
  candidate: number;
  /** 1 = the user was satisfied with that turn, 0 = not. */
  label: 0 | 1;
}

export interface ABGate {
  minSamples: number;
  minWinRate: number;
  minAuc: number;
}

export interface ABResult {
  samples: number;
  winRate: number;
  auc: number;
  promote: boolean;
  reason: string;
}

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/** ROC AUC with tie handling: P(pos score > neg score) + 0.5·P(tie). */
export function auc(scores: number[], labels: Array<0 | 1>): number {
  const pos = scores.filter((_, i) => labels[i] === 1);
  const neg = scores.filter((_, i) => labels[i] === 0);
  if (!pos.length || !neg.length) return 0.5; // single-class: no ranking information
  let wins = 0;
  for (const p of pos) for (const n of neg) wins += p > n ? 1 : p === n ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

export function evaluateSkillAB(samples: ABSample[], gate: Partial<ABGate> = {}): ABResult {
  const g: ABGate = { minSamples: AB_MIN_SAMPLES, minWinRate: AB_MIN_WIN_RATE, minAuc: AB_MIN_AUC, ...gate };
  const clean = samples.filter((s) => Number.isFinite(s.baseline) && Number.isFinite(s.candidate));
  const n = clean.length;
  if (!n) return { samples: 0, winRate: 0, auc: 0.5, promote: false, reason: "empty" };
  let wins = 0;
  for (const s of clean) wins += s.candidate > s.baseline ? 1 : s.candidate === s.baseline ? 0.5 : 0;
  const winRate = wins / n;
  const score = auc(clean.map((s) => clamp01(s.candidate)), clean.map((s) => s.label));
  if (n < g.minSamples)
    return { samples: n, winRate, auc: score, promote: false, reason: `评估集不足 ${g.minSamples} 条（当前 ${n}），只给候选` };
  if (winRate < g.minWinRate)
    return { samples: n, winRate, auc: score, promote: false, reason: `winRate ${winRate.toFixed(2)} < ${g.minWinRate}` };
  if (score < g.minAuc) return { samples: n, winRate, auc: score, promote: false, reason: `AUC ${score.toFixed(2)} < ${g.minAuc}` };
  return { samples: n, winRate, auc: score, promote: true, reason: "达到晋升门槛" };
}
