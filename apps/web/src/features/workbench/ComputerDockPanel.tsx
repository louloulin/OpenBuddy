import { useState } from "react";
import {
  computerUseHistory,
  computerUseSetEnabled,
  computerUseStatus,
  computerUseStop,
  type ComputerUseStatus,
} from "@openbuddy/client/agent-client";
import type { ComputerHistoryStep } from "@openbuddy/protocol/computer-use";
import { Activity, CircleStop, Monitor, RefreshCw, ShieldCheck, TriangleAlert } from "@/shared/icons/lucide";
import { useDockPoll } from "./use-dock-poll";

/**
 * 右侧电脑舱（20261208 BD-3，与浏览器舱同构）。
 *
 * 只展示模型操作应用后的执行时间线与「最近一次截图」，不做实时截图：每轮轮询都
 * 触发原生截图会反复弹系统确认。没有截图 / 未授权 / 停用时如实给出下一步，不伪造
 * 示例数据；读取失败只提示重试，不误报「需要桌面端」。
 */
interface ComputerDockPanelProps {
  sessionId: string;
  onToast?: (msg: string) => void;
}

const POLL_MS = 2500;
const MAX_STEPS = 40;
/** 宿主返回的是稳定错误码；面向用户翻成可执行的中文，未知码原样透出便于排障。 */
const REASON_TEXT: Record<string, string> = {
  binary_missing: "本机没有找到随包的电脑操控组件，请安装完整桌面端（或重新运行安装包）。",
  permission_denied: "系统未授予辅助功能 / 屏幕录制权限，请在「系统设置 → 隐私与安全性」中允许 OpenBuddy。",
  unsupported_platform: "当前系统不在电脑操控的支持范围内。",
};
const reasonText = (reason?: string | null, fallback?: string) =>
  (reason ? REASON_TEXT[reason] ?? reason : undefined) ?? fallback ?? "当前宿主没有可用的电脑操控后端，请检查本机权限与随包组件。";

export function ComputerDockPanel({ sessionId, onToast }: ComputerDockPanelProps) {
  const [status, setStatus] = useState<ComputerUseStatus | null>(null);
  const [steps, setSteps] = useState<ComputerHistoryStep[]>([]);
  const [stopping, setStopping] = useState(false);
  const [enabling, setEnabling] = useState(false);

  const { refresh, loading, error, unavailable, clean } = useDockPoll({
    intervalMs: POLL_MS,
    load: async () => {
      const [nextStatus, nextHistory] = await Promise.all([
        computerUseStatus(sessionId),
        computerUseHistory(sessionId),
      ]);
      setStatus(nextStatus ?? null);
      // 旧宿主不认 sessionId 参数时会返回全局历史，这里再按会话收一次，避免串台。
      setSteps(Array.isArray(nextHistory) ? nextHistory.filter((step) => step.sessionId === sessionId) : []);
    },
  });

  const stopAll = async () => {
    setStopping(true);
    try {
      await computerUseStop(sessionId);
      onToast?.("已停止本会话的电脑操作");
      await refresh();
    } catch (e) {
      onToast?.(`停止失败：${clean(e)}`);
    } finally {
      setStopping(false);
    }
  };

  const enableComputer = async () => {
    setEnabling(true);
    try {
      setStatus(await computerUseSetEnabled(true));
      onToast?.("已启用电脑操控");
      await refresh();
    } catch (e) {
      onToast?.(`启用失败：${clean(e)}`);
    } finally {
      setEnabling(false);
    }
  };

  if (unavailable) {
    return (
      <div className="dock" role="region" aria-label="电脑">
        <div className="dock__empty">
          <TriangleAlert size={20} strokeWidth={1.5} />
          <div className="dock__empty-title">电脑操控需要桌面端</div>
          <p className="dock__empty-text">当前宿主没有提供电脑操控命令（可能是浏览器预览或旧版本）。请改用桌面端应用。</p>
        </div>
      </div>
    );
  }

  const enabled = status?.enabled !== false;
  const available = status?.available === true;
  const busy = status?.busy === true;
  const pill = !status
    ? "读取中"
    : status.enabled === false
      ? "已停用"
      : status.screenRecordingDenied
        ? "需要屏幕录制权限"
        : status.busy
          ? "运行中"
          : status.available
            ? "就绪"
            : "不可用";
  const failures = steps.filter((step) => !step.ok).length;
  const shown = steps.slice(0, MAX_STEPS);
  // 「最近一次截图」取全量历史里 at 最新的一条，而不是只看截断后的时间线。
  const shot = steps.reduce<ComputerHistoryStep | null>(
    (best, step) => (step.image && (!best || step.at > best.at) ? step : best),
    null,
  );
  const countText = steps.length
    ? `${steps.length > MAX_STEPS ? `${shown.length} / ${steps.length}` : steps.length} 步${failures ? ` · ${failures} 失败` : ""}`
    : "暂无";
  const latest = steps[0];
  const stageTitle = !enabled
    ? "电脑操控已停用"
    : !available
      ? "电脑操控不可用"
      : steps.length > 0
          ? latest?.imageOmitted === true
            ? "最近一次截图未附带图像"
            : "最近一次操作没有截图"
          : "等待模型操作应用";
  const stageHint = !enabled
    ? "右侧舱已就绪，开启后模型才能操作应用。"
    : !available
      ? reasonText(status?.reason, status?.message)
      : steps.length > 0
          ? latest?.imageOmitted === true
            ? "截图成功但图像过大，已从时间线省略；可重新截图或直接在应用中查看。"
            : latest?.ok
              ? "该操作没有返回截图；时间线里有命令与目标应用。"
              : latest?.error ?? "最近一次操作失败，详见下方时间线。"
          : "模型操作应用后，这里会显示最近一次截图。";

  return (
    <div className="dock" role="region" aria-label="电脑">
      <header className="dock__bar">
        <span className={`dock__pill${available && !busy ? " is-on" : ""}`} aria-live="polite">
          <ShieldCheck size={12} strokeWidth={1.8} />
          {pill}
        </span>
        <span className="dock__meta">每次操作需本机确认</span>
        <span className="dock__spacer" />
        <button type="button" className="dock__icon-btn" onClick={() => void refresh()} aria-label="刷新电脑视图" data-tip="刷新">
          <RefreshCw size={14} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className="dock__stop"
          onClick={() => void stopAll()}
          disabled={stopping || !busy}
          aria-label="停止当前电脑操作"
        >
          <CircleStop size={13} strokeWidth={1.8} />
          停止
        </button>
      </header>

      {error && !loading ? (
        <div className="dock__errorbar" role="status">
          <TriangleAlert size={13} strokeWidth={1.8} aria-hidden="true" />
          <span className="dock__errorbar-text" title={error}>读取失败，正在自动重试</span>
          <button type="button" onClick={() => void refresh()}>重试</button>
        </div>
      ) : null}

      {loading ? (
        <div className="dock__empty">
          <RefreshCw size={17} strokeWidth={1.5} className="dock__spin" />
          <p className="dock__empty-text">正在读取电脑状态…</p>
        </div>
      ) : (
        <div className="dock__body">
          <section className="dock__stage" aria-label="最近一次截图">
            {shot?.image ? (
              <>
                <div className="dock__shot-wrap">
                  <img className="dock__shot" src={shot.image} alt={`最近一次截图：${shot.app ?? "应用"}`} />
                </div>
                <div className="dock__address">
                  <Monitor size={13} strokeWidth={1.8} aria-hidden="true" />
                  <span className="dock__step-target" title={shot.app ?? "应用"}>
                    最近一次截图 · {shot.app ?? "应用"} · {formatTime(shot.at)}
                  </span>
                  <span className="dock__badge">只读</span>
                </div>
                <p className="dock__hint">不做实时截图，避免每次轮询触发原生确认。</p>
              </>
            ) : !enabled ? (
              <div className="dock__stage-empty">
                <ShieldCheck size={22} strokeWidth={1.5} />
                <div className="dock__stage-title">{stageTitle}</div>
                <p className="dock__empty-text">{stageHint}</p>
                <button type="button" className="dock__enable" onClick={() => void enableComputer()} disabled={enabling}>
                  {enabling ? "启用中…" : "启用电脑操控"}
                </button>
              </div>
            ) : (
              <div className="dock__stage-empty">
                <Monitor size={22} strokeWidth={1.5} />
                <div className="dock__stage-title">{stageTitle}</div>
                <p className="dock__empty-text">{stageHint}</p>
              </div>
            )}
          </section>

          <section className="dock__timeline" aria-label="电脑操作时间线">
            <div className="dock__timeline-head">
              <span className="dock__timeline-title">
                <Activity size={13} strokeWidth={1.8} aria-hidden="true" />
                操作时间线
              </span>
              <span className="dock__meta">{countText}</span>
            </div>
            {shown.length === 0 ? (
              <div className="dock__timeline-empty">
                {enabled ? "模型的电脑动作会出现在这里。" : "启用后，模型的电脑动作会出现在这里。"}
              </div>
            ) : (
              <ol className="dock__steps">
                {shown.map((step, index) => (
                  <li key={`${step.at}-${step.command}-${index}`} className={`dock__step${step.ok ? "" : " is-error"}`}>
                    <span className="dock__dot" aria-hidden="true" />
                    <span className="dock__time">{formatTime(step.at)}</span>
                    <span className="dock__chip">{step.command}</span>
                    <span className="dock__step-target" title={step.app ?? ""}>{step.app ?? "—"}</span>
                    {typeof step.textLength === "number" && <span className="dock__badge">输入 {step.textLength} 字</span>}
                    {step.imageOmitted ? <span className="dock__badge">截图已省略</span> : null}
                    {step.ok ? null : <span className="dock__fail" title={step.error || "失败"}>失败</span>}
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      )}

      <p className="dock__hint">每 {POLL_MS / 1000}s 自动刷新状态与时间线；操作由模型执行并写入审计。</p>
    </div>
  );
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
