/**
 * 模型相关的纯展示格式化（20261206 ARCH-3）。
 *
 * `formatTokens` 同时被模型选择器（models feature）和模型配置面板（settings feature）使用，
 * 放在这里由 models 的出口统一提供，避免两边各留一份或互相深链。
 */

/** 1000000 → "1M", 131072 → "128K", 384000 → "384K". */
export function formatTokens(n?: number): string {
  if (!n) return "";
  // Round decimal sizes stay decimal (384000 → 384K); binary ones read as such (131072 → 128K).
  const unit = n % 1000 !== 0 && n % 1024 === 0 ? 1024 : 1000;
  if (n >= unit * unit) return `${+(n / (unit * unit)).toFixed(1)}M`;
  if (n >= unit) return `${Math.round(n / unit)}K`;
  return String(n);
}
