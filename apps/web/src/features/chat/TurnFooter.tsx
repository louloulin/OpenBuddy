import type { ReactNode } from "react";
import { formatDuration } from "@openbuddy/chat-core/tool-summary";
import "./turn-footer.css";

export interface TurnFooterStats {
  /** Files modified in this turn. */
  changedFiles?: number;
  /** Artifacts created in this turn. */
  artifacts?: number;
  durationMs?: number;
  /** Open the right panel's changes tab. */
  onOpenChanges?: () => void;
  /** Open the right panel's artifacts tab. */
  onOpenArtifacts?: () => void;
}

/** "改动 2 个文件 · 产物 1 份 · 用时 1m 12s" (zero counts are omitted). */
export function formatTurnFooterStats(stats: TurnFooterStats): string {
  return [
    stats.changedFiles ? `改动 ${stats.changedFiles} 个文件` : "",
    stats.artifacts ? `产物 ${stats.artifacts} 份` : "",
    stats.durationMs !== undefined && stats.durationMs > 0 ? `用时 ${formatDuration(stats.durationMs)}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * §7.3 回合尾：一行统计（点击打开右侧面板对应 tab），下面是消息操作条。
 * 操作按钮由 TurnView 传入（复用现有复制 / 分支 / 反馈 / 更多），本组件只负责排版。
 */
export function TurnFooter({ stats, children }: { stats: TurnFooterStats; children?: ReactNode }) {
  const text = formatTurnFooterStats(stats);
  const nothing = !stats.changedFiles && !stats.artifacts;
  return (
    <div className="turn-footer">
      {text && (
        <div className="turn-footer__stats" aria-label="本回合统计">
          {stats.changedFiles ? (
            stats.onOpenChanges ? (
              <button type="button" className="turn-footer__link" onClick={stats.onOpenChanges}>改动 {stats.changedFiles} 个文件</button>
            ) : (
              <span>改动 {stats.changedFiles} 个文件</span>
            )
          ) : null}
          {stats.changedFiles && stats.artifacts ? <span className="turn-footer__sep"> · </span> : null}
          {stats.artifacts ? (
            stats.onOpenArtifacts ? (
              <button type="button" className="turn-footer__link" onClick={stats.onOpenArtifacts}>产物 {stats.artifacts} 份</button>
            ) : (
              <span>产物 {stats.artifacts} 份</span>
            )
          ) : null}
          {!nothing && stats.durationMs !== undefined && stats.durationMs > 0 ? <span className="turn-footer__sep"> · </span> : null}
          {stats.durationMs !== undefined && stats.durationMs > 0 ? <span className="turn-footer__time">用时 {formatDuration(stats.durationMs)}</span> : null}
        </div>
      )}
      {children}
    </div>
  );
}
