/**
 * 实验室开关 (20261202-buddy C5-11)。
 *
 * 每个开关都对应一处真实行为，默认值与「正式功能」不同，随时可以回滚；只写本机
 * localStorage，不参与引擎配置，也不同步到其它设备。
 */
import { create } from "zustand";

export interface Experiments {
  /** 聊天输入卡上方的技能推荐栏（正式功能，默认开）。 */
  skillRecommend: boolean;
  /** 首页的资源快照卡（实验，默认关）：读取 host_stats，10 秒刷新。 */
  homeResource: boolean;
  /** 导入向导默认不勾选带风险的会话（实验，默认关）。 */
  strictImport: boolean;
  /** 更醒目的键盘焦点环（无障碍实验，默认关）。 */
  strongFocusRing: boolean;
}

export const EXPERIMENT_DEFAULTS: Experiments = {
  skillRecommend: true,
  homeResource: false,
  strictImport: false,
  strongFocusRing: false,
};

/** For the panel: a readable default per switch. */
export const EXPERIMENT_LABELS: Record<keyof Experiments, { title: string; desc: string; defaultOn: boolean }> = {
  skillRecommend: {
    title: "聊天技能推荐栏",
    desc: "根据最近一条消息推荐已启用的技能，点击写入 /skill:<name>。关闭后不再出现。",
    defaultOn: EXPERIMENT_DEFAULTS.skillRecommend,
  },
  homeResource: {
    title: "首页资源快照卡",
    desc: "在首页展示本机内存、CPU 负载与磁盘可用空间；只读本机指标，不上传。",
    defaultOn: EXPERIMENT_DEFAULTS.homeResource,
  },
  strictImport: {
    title: "导入严格模式",
    desc: "外部会话导入时，默认不勾选超大会话、同名冲突或格式未知的条目，减少误导入。",
    defaultOn: EXPERIMENT_DEFAULTS.strictImport,
  },
  strongFocusRing: {
    title: "强焦点环",
    desc: "在键盘导航时使用更粗、对比更高的焦点环，便于低视力用户定位当前控件。",
    defaultOn: EXPERIMENT_DEFAULTS.strongFocusRing,
  },
};

const KEY = "openbuddy.experiments";

function load(): Experiments {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<Experiments>) : {};
    const next = { ...EXPERIMENT_DEFAULTS };
    for (const key of Object.keys(EXPERIMENT_DEFAULTS) as Array<keyof Experiments>) {
      if (typeof parsed[key] === "boolean") next[key] = parsed[key] as boolean;
    }
    return next;
  } catch {
    return { ...EXPERIMENT_DEFAULTS };
  }
}

/** Apply document-level experiments (currently only the focus ring). */
export function applyExperimentAttributes(experiments: Experiments): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.focusRing = experiments.strongFocusRing ? "strong" : "normal";
}

export const useExperiments = create<Experiments & { setExperiment: (key: keyof Experiments, value: boolean) => void; reset: () => void }>((set, get) => ({
  ...load(),
  setExperiment: (key, value) => {
    set({ [key]: value } as Partial<Experiments>);
    const current = get();
    const next = Object.fromEntries(
      (Object.keys(EXPERIMENT_DEFAULTS) as Array<keyof Experiments>).map((name) => [name, current[name]]),
    ) as unknown as Experiments;
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* storage may be unavailable */
    }
    applyExperimentAttributes(next);
  },
  reset: () => {
    set({ ...EXPERIMENT_DEFAULTS });
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
    applyExperimentAttributes(EXPERIMENT_DEFAULTS);
  },
}));

/** Apply the saved attributes before the first paint. */
export function applyExperiments(): void {
  applyExperimentAttributes(load());
}

// 设置窗口与主窗口是两个 document：一个窗口改 localStorage 时，另一个收到 storage
// 事件后同步到内存 store，首页 / 聊天才能立即响应实验开关。
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== KEY) return;
    const next = load();
    useExperiments.setState(next);
    applyExperimentAttributes(next);
  });
}
