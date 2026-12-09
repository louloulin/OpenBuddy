import { useCallback, useEffect, useRef, useState } from "react";

/**
 * 右侧舱共用的轮询骨架（20261209 BD-3 收尾）。
 *
 * 浏览器舱与电脑舱此前各自实现了一遍「in-flight 互斥 + generation 令牌 + 页面隐藏
 * 暂停 + 回前台立刻补拉 + 读取失败分类」，容易出现行为漂移（例如中文 `未提供…命令`
 * 只有一侧被识别为不可用）。这里把这段逻辑收敛成一份：
 *
 * - `load()` 抛出的错误按统一规则分类：`not_implemented` / 中文「未提供…命令」
 *   视为宿主持久不可用（`unavailable`），其余视为暂时失败（`error`）并保留旧数据；
 * - 同一次轮询期间的重复触发合并成一次（`queued`），慢请求不会乱序覆盖；
 * - 页面隐藏时停表，恢复可见立即拉一帧再恢复定时器。
 */
interface DockPollOptions {
  /** 轮询周期（ms）。 */
  intervalMs: number;
  /** 拉取并写入组件状态；抛错由骨架分类。 */
  load: () => Promise<void>;
  /** 是否把错误当作「宿主不可用」（默认按错误文案推断）。 */
  isUnavailable?: (message: string) => boolean;
}

const CLEAN = (e: unknown) => String(e).replace(/^Error:\s*/, "");
const DEFAULT_UNAVAILABLE = (message: string) => /not_implemented|未提供.*命令/i.test(message);

export interface DockPoll {
  refresh: () => Promise<void>;
  loading: boolean;
  error: string | null;
  unavailable: boolean;
  /** 错误分类文案（去掉 `Error:` 前缀），供 toast 等复用。 */
  clean: (e: unknown) => string;
}

export function useDockPoll({ intervalMs, load, isUnavailable }: DockPollOptions): DockPoll {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const alive = useRef(true);
  const inflight = useRef(false);
  const gen = useRef(0);
  const queued = useRef(false);
  // 用 ref 读取 load，避免父组件每次渲染都给新函数导致定时器重建。
  const loadRef = useRef(load);
  loadRef.current = load;
  const unavailableRef = useRef(isUnavailable ?? DEFAULT_UNAVAILABLE);
  unavailableRef.current = isUnavailable ?? DEFAULT_UNAVAILABLE;

  const refresh = useCallback(async () => {
    if (inflight.current) {
      queued.current = true;
      return;
    }
    inflight.current = true;
    const my = ++gen.current;
    let failed = false;
    try {
      await loadRef.current();
    } catch (e) {
      failed = true;
      if (!alive.current) return;
      const message = CLEAN(e);
      // 只有宿主确实没提供命令才是不可用；其余保留旧数据并提示重试。
      if (unavailableRef.current(message)) setUnavailable(true);
      else setError(message);
    } finally {
      inflight.current = false;
      // 成功且仍是本轮时清掉旧的错误标记；失败则保留状态直到下一次成功。
      if (alive.current && my === gen.current) {
        if (!failed) {
          setError(null);
          setUnavailable(false);
        }
        setLoading(false);
      }
      if (queued.current) {
        queued.current = false;
        if (alive.current) void refresh();
      }
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const tick = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    let timer = window.setInterval(tick, intervalMs);
    // 页面隐藏时停表，回到前台立即拉一帧再恢复，避免后台空转和回前台滞后。
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void refresh();
        if (!timer) timer = window.setInterval(tick, intervalMs);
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
  }, [intervalMs, refresh]);

  return { refresh, loading, error, unavailable, clean: CLEAN };
}
