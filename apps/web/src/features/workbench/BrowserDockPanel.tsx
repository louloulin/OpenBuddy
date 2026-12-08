import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@openbuddy/client";
import {
  browserUseHistory,
  browserUseMirror,
  browserUseSetEnabled,
  browserUseStatus,
  browserUseStop,
  type BrowserHistoryStep,
  type BrowserMirrorFrame,
  type BrowserUseStatus,
} from "@openbuddy/client/agent-client";
import { Activity, CircleStop, Copy, ExternalLink, Globe, Monitor, RefreshCw, ShieldCheck, TriangleAlert } from "@/shared/icons/lucide";

/**
 * 右侧浏览器舱（20261208 BD-1，对标 Codex / Lumos / hope-agent）。
 *
 * 对话右侧的常驻浏览器视图：受控标签页的只读实时镜像 + 当前会话的执行时间线。
 * 与「更多 → 浏览器活动」共用宿主命令，但按会话过滤，避免串台到其它任务。
 *
 * 约束：镜像只读；导航仍由模型经扩展执行并写入审计。没有扩展 / 受控标签页时
 * 如实显示原因，不伪造示例数据；读取失败只提示重试，不误报「需要桌面端」。
 */
interface BrowserDockPanelProps {
  sessionId: string;
  onToast?: (msg: string) => void;
}

const POLL_MS = 2500;
const MAX_STEPS = 40;
const CLEAN = (e: unknown) => String(e).replace(/^Error:\s*/, "");

export function BrowserDockPanel({ sessionId, onToast }: BrowserDockPanelProps) {
  const [status, setStatus] = useState<BrowserUseStatus | null>(null);
  const [steps, setSteps] = useState<BrowserHistoryStep[]>([]);
  const [mirror, setMirror] = useState<BrowserMirrorFrame | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [enabling, setEnabling] = useState(false);
  /** 用户在标签切换条里显式选中的受控标签；undefined 表示跟随最近接管的标签。 */
  const [selectedTabId, setSelectedTabId] = useState<number | undefined>(undefined);
  const alive = useRef(true);
  const inflight = useRef(false);
  const gen = useRef(0);
  // 用 ref 读取选中标签，避免 refresh 因 state 变化重建、打断轮询节奏。
  const selectedTabRef = useRef<number | undefined>(undefined);
  // 轮询进行中用户又点了切换：记下来，本轮结束后立即补拉一次，保证「点了就刷新」。
  const queued = useRef(false);

  const refresh = useCallback(async () => {
    if (inflight.current) { queued.current = true; return; } // 截图可能超过轮询间隔，跳过一次，避免请求堆积和乱序覆盖。
    inflight.current = true;
    const my = ++gen.current;
    try {
      const [nextStatus, nextSteps, nextMirror] = await Promise.all([
        browserUseStatus(sessionId),
        browserUseHistory(sessionId),
        // 没有显式选中时保持原调用形态（旧宿主不认第二个参数也能工作）。
        selectedTabRef.current === undefined ? browserUseMirror(sessionId) : browserUseMirror(sessionId, selectedTabRef.current),
      ]);
      if (!alive.current || my !== gen.current) return;
      setStatus(nextStatus ?? null);
      // 旧宿主不认 sessionId 参数时会返回全局历史，这里再按会话收一次，避免串台。
      setSteps(Array.isArray(nextSteps) ? nextSteps.filter((step) => step.sessionId === sessionId) : []);
      // 选中的标签已从会话中消失：回落为未指定（跟随最近租约），并立刻再拉一帧。
      const nextTabs = nextMirror?.tabs;
      if (selectedTabRef.current !== undefined && nextTabs && nextTabs.length > 0 && !nextTabs.some((tab) => tab.tabId === selectedTabRef.current)) {
        selectedTabRef.current = undefined;
        setSelectedTabId(undefined);
        queued.current = true;
      }
      // 单帧不可用（导航瞬间 / 截图失败）时保留上一张同标签页的图，避免画面闪回空态。
      setMirror((prev) => {
        if (!nextMirror) return prev; // 旧宿主不返回镜像：保留上一帧，不崩。
        if (nextMirror.available) return nextMirror;
        if (prev?.image && nextMirror.tabId !== undefined && prev.tabId === nextMirror.tabId) return { ...nextMirror, image: prev.image };
        return nextMirror;
      });
      setError(null);
      setUnavailable(false);
    } catch (e) {
      if (!alive.current) return;
      // 只有「宿主没提供命令」才是真的非桌面端 / 旧版本；其它错误保留旧数据并提示重试。
      if (/not_implemented|未提供浏览器命令/i.test(CLEAN(e))) setUnavailable(true);
      else setError(CLEAN(e));
    } finally {
      inflight.current = false;
      if (alive.current && my === gen.current) setLoading(false);
      if (queued.current) { queued.current = false; if (alive.current) void refresh(); }
    }
  }, [sessionId]);

  useEffect(() => {
    alive.current = true;
    // 换会话时丢弃上一会话的标签选择，避免按错误 tabId 取图。
    selectedTabRef.current = undefined;
    setSelectedTabId(undefined);
    setLoading(true);
    void refresh();
    const tick = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    let timer = window.setInterval(tick, POLL_MS);
    // 页面隐藏时停掉定时器，回到前台立即拉一帧再恢复，避免后台空转和回前台滞后。
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void refresh();
        if (!timer) timer = window.setInterval(tick, POLL_MS);
      } else if (timer) {
        window.clearInterval(timer);
        timer = 0;
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      alive.current = false;
      if (timer) window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refresh]);

  const stopSession = async () => {
    setStopping(true);
    try {
      await browserUseStop(sessionId);
      onToast?.("已停止本会话的浏览器操作");
      await refresh();
    } catch (e) {
      onToast?.(`停止失败：${CLEAN(e)}`);
    } finally {
      setStopping(false);
    }
  };

  const enableBrowser = async () => {
    setEnabling(true);
    try {
      setStatus(await browserUseSetEnabled(true));
      onToast?.("已启用浏览器操控");
      await refresh();
    } catch (e) {
      onToast?.(`启用失败：${CLEAN(e)}`);
    } finally {
      setEnabling(false);
    }
  };

  const copyUrl = async () => {
    if (!mirror?.url) return;
    try {
      await navigator.clipboard.writeText(mirror.url);
      onToast?.("地址已复制");
    } catch {
      onToast?.("复制失败，请手动选择地址");
    }
  };

  const openExternal = async () => {
    if (!mirror?.url) return;
    try {
      await invoke("open_url", { url: mirror.url });
    } catch (e) {
      onToast?.(`打开失败：${CLEAN(e)}`);
    }
  };

  /** 切换受控标签：写入选择后立即拉一帧，轮询进行中则在本轮结束后补拉。 */
  const selectTab = (tabId: number) => {
    if (tabId === selectedTabRef.current) { void refresh(); return; }
    selectedTabRef.current = tabId;
    setSelectedTabId(tabId);
    void refresh();
  };

  if (unavailable) {
    return (
      <div className="bdock" role="region" aria-label="浏览器">
        <div className="bdock__empty">
          <TriangleAlert size={20} strokeWidth={1.5} />
          <div className="bdock__empty-title">浏览器需要桌面端</div>
          <p className="bdock__empty-text">当前宿主没有提供浏览器命令（可能是浏览器预览或旧版本）。请改用桌面端应用。</p>
        </div>
      </div>
    );
  }

  const enabled = status?.enabled !== false;
  const connected = status?.connected === true;
  const leasedTabs = status?.leasedTabs ?? 0;
  // 受管 Chrome（allow-cdp）不会把扩展标成 connected，但只要有本会话的租约就是「受控中」。
  const active = mirror?.available === true || leasedTabs > 0;
  const pill = !enabled ? "已停用" : connected ? "扩展已连接" : active ? "受控中" : "扩展未连接";
  const failures = steps.filter((step) => !step.ok).length;
  const shown = steps.slice(0, MAX_STEPS);
  const hasImage = Boolean(mirror?.image);
  const stageTitle = !enabled
    ? "浏览器操控已停用"
    : leasedTabs > 0
      ? mirror?.reason ?? "镜像暂不可用"
      : connected
        ? "等待受控标签页"
        : "浏览器扩展未连接";
  const stageHint = !enabled
    ? "右侧舱已就绪，开启后模型才能打开并读取页面。"
    : leasedTabs > 0
      ? mirror?.reason ?? "受控标签页暂时无法截图，稍后会自动重试。"
      : !connected
        ? "在「设置 → 设备连接」加载 OpenBuddy 扩展后，右侧会显示受控标签页的实时画面。"
        : mirror?.reason ?? "模型打开或接管标签页后，这里会显示实时镜像。";
  const countText = steps.length
    ? `${steps.length > MAX_STEPS ? `${shown.length} / ${steps.length}` : steps.length} 步${failures ? ` · ${failures} 失败` : ""}`
    : "暂无";
  // 仅在会话确实有多个受控标签时显示切换条；未显式选择时以镜像当前标签为选中项。
  const tabItems = enabled && Array.isArray(mirror?.tabs) && mirror.tabs.length > 1 ? mirror.tabs : null;
  const activeTabId = selectedTabId ?? mirror?.tabId;

  return (
    <div className="bdock" role="region" aria-label="浏览器">
      <header className="bdock__bar">
        <span className={`bdock__pill${active || connected ? " is-on" : ""}`} aria-live="polite">
          <ShieldCheck size={12} strokeWidth={1.8} />
          {pill}
        </span>
        <span className="bdock__meta">受控 {leasedTabs}</span>
        {status?.extensionVersion ? <span className="bdock__meta">扩展 {status.extensionVersion}</span> : null}
        <span className="bdock__spacer" />
        <button type="button" className="bdock__icon-btn" onClick={() => void refresh()} aria-label="刷新浏览器视图" data-tip="刷新">
          <RefreshCw size={14} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className="bdock__stop"
          onClick={() => void stopSession()}
          disabled={stopping || leasedTabs === 0}
          aria-label="停止本会话的浏览器操作"
        >
          <CircleStop size={13} strokeWidth={1.8} />
          停止
        </button>
      </header>

      {error && !loading ? (
        <div className="bdock__errorbar" role="status">
          <TriangleAlert size={13} strokeWidth={1.8} aria-hidden="true" />
          <span className="bdock__errorbar-text" title={error}>读取失败，正在自动重试</span>
          <button type="button" onClick={() => void refresh()}>重试</button>
        </div>
      ) : null}

      {loading ? (
        <div className="bdock__empty">
          <RefreshCw size={17} strokeWidth={1.5} className="bdock__spin" />
          <p className="bdock__empty-text">正在读取浏览器状态…</p>
        </div>
      ) : (
        <div className="bdock__body">
          <section className="bdock__stage" aria-label="实时镜像">
            {tabItems ? (
              <div className="bdock__tabs" role="group" aria-label="受控标签页">
                {tabItems.map((tab) => {
                  const label = tab.title || tab.url || `标签页 #${tab.tabId}`;
                  const selected = activeTabId === tab.tabId;
                  return (
                    <button
                      key={tab.tabId}
                      type="button"
                      className={"bdock__tab" + (selected ? " is-selected" : "")}
                      aria-pressed={selected}
                      title={label}
                      onClick={() => selectTab(tab.tabId)}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            ) : null}
            {!enabled ? (
              <div className="bdock__stage-empty">
                <ShieldCheck size={22} strokeWidth={1.5} />
                <div className="bdock__stage-title">{stageTitle}</div>
                <p className="bdock__empty-text">{stageHint}</p>
                <button type="button" className="bdock__enable" onClick={() => void enableBrowser()} disabled={enabling}>
                  {enabling ? "启用中…" : "启用浏览器操控"}
                </button>
              </div>
            ) : hasImage ? (
              <>
                <div className="bdock__shot-wrap">
                  <img className="bdock__shot" src={mirror!.image} alt={mirror?.title || mirror?.url || "实时镜像"} />
                  {mirror?.available === false ? <span className="bdock__stale" title={mirror.reason}>画面暂停</span> : null}
                </div>
                <div className="bdock__address">
                  <Globe size={13} strokeWidth={1.8} aria-hidden="true" />
                  <input
                    className="bdock__address-input"
                    value={mirror?.url ?? ""}
                    readOnly
                    aria-label="当前受控标签页地址"
                    title="地址只读：导航请让模型执行并写入审计"
                  />
                  <button type="button" className="bdock__icon-btn" onClick={() => void copyUrl()} aria-label="复制地址" data-tip="复制" disabled={!mirror?.url}>
                    <Copy size={13} strokeWidth={1.8} />
                  </button>
                  <button type="button" className="bdock__icon-btn" onClick={() => void openExternal()} aria-label="在浏览器打开" data-tip="在浏览器打开" disabled={!mirror?.url}>
                    <ExternalLink size={13} strokeWidth={1.8} />
                  </button>
                </div>
              </>
            ) : (
              <div className="bdock__stage-empty">
                <Monitor size={22} strokeWidth={1.5} />
                <div className="bdock__stage-title">{stageTitle}</div>
                <p className="bdock__empty-text">{stageHint}</p>
              </div>
            )}
          </section>

          <section className="bdock__timeline" aria-label="执行时间线">
            <div className="bdock__timeline-head">
              <span className="bdock__timeline-title">
                <Activity size={13} strokeWidth={1.8} aria-hidden="true" />
                执行时间线
              </span>
              <span className="bdock__meta">{countText}</span>
            </div>
            {shown.length === 0 ? (
              <div className="bdock__timeline-empty">
                {connected || active ? "模型的下一次浏览器动作会出现在这里。" : "连接扩展后，这里会显示当前任务的浏览器动作。"}
              </div>
            ) : (
              <ol className="bdock__steps">
                {shown.map((step, index) => (
                  <li key={`${step.at}-${step.command}-${step.action ?? ""}-${index}`} className={`bdock__step${step.ok ? "" : " is-error"}`}>
                    <span className="bdock__dot" aria-hidden="true" />
                    <span className="bdock__time">{formatTime(step.at)}</span>
                    <span className="bdock__chip">{step.command}</span>
                    {step.action && <span className="bdock__chip bdock__chip--act">{step.action}</span>}
                    <span className="bdock__step-target" title={step.url || step.title || ""}>
                      {step.title || step.url || (step.tabId !== undefined ? `标签页 #${step.tabId}` : "—")}
                    </span>
                    {typeof step.textLength === "number" && <span className="bdock__badge">输入 {step.textLength} 字</span>}
                    {step.ok ? null : <span className="bdock__fail" title={step.error || "失败"}>失败</span>}
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      )}

      <p className="bdock__hint">镜像每 {POLL_MS / 1000}s 自动刷新；只读，导航与操作由模型执行并写入审计。</p>
    </div>
  );
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
