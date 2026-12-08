import { useCallback, useEffect, useState } from "react";
import { invoke } from "@openbuddy/client";
import type { BrowserHistoryStep, BrowserMirrorFrame } from "@openbuddy/client/agent-client";
import {
  browserUseHistory,
  browserUseMirror,
  browserUseStatus,
  browserUseStop,
} from "@openbuddy/client/agent-client";
import { Activity, CircleStop, Copy, ExternalLink, Monitor, RefreshCw, ShieldCheck, TriangleAlert } from "@/shared/icons/lucide";

/**
 * 浏览器活动（20261206 UI-2）：执行历史时间线 + 缩略图回放 + 统计条。
 *
 * 数据来自桌面宿主的真实执行历史（`browser_use_history`）：模型每次经扩展执行
 * navigate / snapshot / act / screenshot 都会落一条。填写内容只记长度，不展示用户输入；
 * 截图步骤带缩略图。没有记录时如实说明原因（扩展未连接 / 还没动作），不造示例数据。
 *
 * UI-1 的「实时帧」仍由模型侧截图承担；这里做**兜底轮询**（3s），扩展不可用时不假装在线。
 */

interface BrowserActivityPanelProps {
  onToast?: (msg: string) => void;
}

interface BrowserActivityStatus {
  enabled: boolean;
  connected: boolean;
  extensionVersion?: string;
  leasedTabs: number;
}

const POLL_MS = 1500;

export function BrowserActivityPanel({ onToast }: BrowserActivityPanelProps) {
  const [status, setStatus] = useState<BrowserActivityStatus | null>(null);
  const [steps, setSteps] = useState<BrowserHistoryStep[]>([]);
  const [mirror, setMirror] = useState<BrowserMirrorFrame | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const refresh = useCallback(async () => {
    try {
      const [nextStatus, nextSteps, nextMirror] = await Promise.all([
        browserUseStatus(),
        browserUseHistory(),
        browserUseMirror(),
      ]);
      setStatus(nextStatus);
      setSteps(nextSteps);
      setMirror(nextMirror);
      setUnavailable(false);
    } catch {
      // 非桌面宿主 / 老版本：如实说明不可用，不显示假数据。
      setUnavailable(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void refresh();
    const timer = setInterval(() => {
      if (!cancelled) void refresh();
    }, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [refresh, refreshKey]);

  const stopAll = async () => {
    try {
      await browserUseStop();
      onToast?.("已停止对受控标签页的操作");
      setRefreshKey((k) => k + 1);
    } catch (e) {
      onToast?.(`停止失败：${String(e).replace(/^Error:\s*/, "")}`);
    }
  };

  const copy = async (url: string) => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      onToast?.("地址已复制");
    } catch {
      onToast?.("复制失败，请手动选择地址");
    }
  };

  const openExternal = async (url?: string) => {
    if (!url) return;
    try {
      await invoke("open_url", { url });
    } catch (e) {
      onToast?.(`打开失败：${String(e).replace(/^Error:\s*/, "")}`);
    }
  };

  if (unavailable) {
    return (
      <div className="browser-activity" role="region" aria-label="浏览器活动">
        <div className="browser-activity__empty">
          <TriangleAlert size={22} strokeWidth={1.5} />
          <h2>浏览器活动需要桌面端</h2>
          <p>当前宿主没有提供浏览器执行历史（可能是浏览器预览或旧版本）。请改用桌面端应用。</p>
        </div>
      </div>
    );
  }

  const errors = steps.filter((step) => !step.ok).length;
  const shots = steps.filter((step) => !!step.image).length;

  return (
    <div className="browser-activity" role="region" aria-label="浏览器活动">
      <header className="browser-activity__head">
        <div className="browser-activity__title-wrap">
          <span className="browser-activity__icon" aria-hidden="true">
            <Activity size={18} strokeWidth={1.8} />
          </span>
          <div>
            <h1 className="browser-activity__title">浏览器活动</h1>
            <p className="browser-activity__subtitle">
              模型经扩展执行过的动作与截图；填写内容只记长度，不保留原文。
            </p>
          </div>
        </div>
        <div className="browser-activity__actions">
          <button type="button" className="browser-activity__btn" onClick={() => void refresh()}>
            <RefreshCw size={14} strokeWidth={1.8} />
            刷新
          </button>
          <button
            type="button"
            className="browser-activity__btn browser-activity__btn--danger"
            onClick={() => void stopAll()}
            disabled={!status?.connected || (status?.leasedTabs ?? 0) === 0}
          >
            <CircleStop size={14} strokeWidth={1.8} />
            停止全部
          </button>
        </div>
      </header>

      <div className="browser-activity__status" aria-live="polite">
        <span className={`browser-activity__pill${status?.connected ? " is-on" : ""}`}>
          <ShieldCheck size={12} strokeWidth={1.8} />
          {status?.enabled === false ? "已停用" : status?.connected ? "扩展已连接" : "扩展未连接"}
        </span>
        {status?.extensionVersion && <span className="browser-activity__meta">扩展 {status.extensionVersion}</span>}
        <span className="browser-activity__meta">受控标签页 {status?.leasedTabs ?? 0}</span>
        <span className="browser-activity__meta">每 {POLL_MS / 1000}s 自动刷新</span>
      </div>

      <section className="browser-activity__mirror" aria-label="实时镜像">
        <div className="browser-activity__mirror-head">
          <span className="browser-activity__mirror-title">
            <Monitor size={13} strokeWidth={1.8} aria-hidden="true" />
            实时镜像
          </span>
          {mirror?.available && (
            <span className="browser-activity__meta">
              #{mirror.tabId} {mirror.title || mirror.url || ""}
            </span>
          )}
        </div>
        {mirror?.available && mirror.image ? (
          <>
            <img className="browser-activity__mirror-shot" src={mirror.image} alt="实时镜像" />
            <div className="browser-activity__address">
              <input
                className="browser-activity__address-input"
                value={mirror.url ?? ""}
                readOnly
                aria-label="当前受控标签页地址"
                title="地址只读：为避免绕过审计，导航请让模型执行"
              />
              <button
                type="button"
                className="browser-activity__btn"
                onClick={() => void copy(mirror.url ?? "")}
              >
                <Copy size={13} strokeWidth={1.8} />
                复制
              </button>
              <button
                type="button"
                className="browser-activity__btn"
                onClick={() => void openExternal(mirror.url)}
                disabled={!mirror.url}
              >
                <ExternalLink size={13} strokeWidth={1.8} />
                在浏览器打开
              </button>
            </div>
            <p className="browser-activity__mirror-hint">
              镜像每 {POLL_MS / 1000}s 刷新一次；地址只读，导航动作仍由模型经扩展执行并写入审计。
            </p>
          </>
        ) : (
          <div className="browser-activity__mirror-empty">
            {mirror?.reason ?? "等待受控标签页…"}
          </div>
        )}
      </section>

      <div className="browser-activity__stats">
        <Stat label="步骤" value={steps.length} />
        <Stat label="失败" value={errors} tone={errors > 0 ? "warn" : undefined} />
        <Stat label="截图" value={shots} />
      </div>

      {loading ? (
        <div className="browser-activity__empty">
          <RefreshCw size={18} strokeWidth={1.5} className="browser-activity__spin" />
          <p>正在读取执行历史…</p>
        </div>
      ) : steps.length === 0 ? (
        <div className="browser-activity__empty">
          <Activity size={22} strokeWidth={1.5} />
          <h2>{status?.connected ? "还没有浏览器操作记录" : "浏览器扩展未连接"}</h2>
          <p>
            {status?.connected
              ? "模型下一次执行浏览器动作（打开、快照、点击、截图）后，会实时出现在这里。"
              : "请确认 Chrome 正在运行、已加载 OpenBuddy 扩展，并在「设置 → 设备连接」里登记本机宿主。"}
          </p>
        </div>
      ) : (
        <ol className="browser-activity__timeline" aria-label="执行历史">
          {steps.map((step) => (
            <li key={`${step.at}-${step.command}-${step.action ?? ""}`} className={`browser-activity__step${step.ok ? "" : " is-error"}`}>
              <span className="browser-activity__dot" aria-hidden="true" />
              <div className="browser-activity__step-body">
                <div className="browser-activity__step-head">
                  <span className="browser-activity__time">{formatTime(step.at)}</span>
                  <span className="browser-activity__chip">{step.command}</span>
                  {step.action && <span className="browser-activity__chip browser-activity__chip--action">{step.action}</span>}
                  {step.ok ? (
                    <span className="browser-activity__ok">成功</span>
                  ) : (
                    <span className="browser-activity__fail">失败</span>
                  )}
                </div>
                {(step.title || step.url) && (
                  <div className="browser-activity__target" title={step.url}>
                    {step.title || step.url}
                    {step.title && step.url && <span className="browser-activity__url">{step.url}</span>}
                  </div>
                )}
                {typeof step.textLength === "number" && (
                  <div className="browser-activity__meta">填写内容 {step.textLength} 字（不保留原文）</div>
                )}
                {step.error && <div className="browser-activity__error">{step.error}</div>}
                {step.image && (
                  <img className="browser-activity__shot" src={step.image} alt="截图缩略图" loading="lazy" />
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "warn" }) {
  return (
    <div className={`browser-activity__stat${tone ? ` browser-activity__stat--${tone}` : ""}`}>
      <span className="browser-activity__stat-value">{value}</span>
      <span className="browser-activity__stat-label">{label}</span>
    </div>
  );
}

function formatTime(ts: number): string {
  const date = new Date(ts);
  return date.toLocaleTimeString("zh-CN", { hour12: false });
}
