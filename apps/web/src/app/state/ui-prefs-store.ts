import { create } from "zustand";

/** Per-device display preferences (not synced, not part of the engine config). */
export interface UiPrefs {
  /** 简洁模式: fold a finished turn's steps behind "已完成 · 用时 Xs". */
  conciseMode: boolean;
  /** 代码块自动预览 (§10.2): auto-switch a closed html/svg fence to its preview. */
  codeAutoPreview: boolean;
  /** §7.3: show up to three follow-up suggestions after a turn (default on). */
  followupSuggestions: boolean;
}

const KEY = "openbuddy.ui-prefs";
const DEFAULTS: UiPrefs = { conciseMode: true, codeAutoPreview: true, followupSuggestions: true };

function load(): UiPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<UiPrefs>) : {};
    return {
      conciseMode: typeof parsed.conciseMode === "boolean" ? parsed.conciseMode : DEFAULTS.conciseMode,
      codeAutoPreview:
        typeof parsed.codeAutoPreview === "boolean" ? parsed.codeAutoPreview : DEFAULTS.codeAutoPreview,
      followupSuggestions:
        typeof parsed.followupSuggestions === "boolean" ? parsed.followupSuggestions : DEFAULTS.followupSuggestions,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export const useUiPrefs = create<UiPrefs & { setPrefs: (patch: Partial<UiPrefs>) => void }>((set, get) => ({
  ...load(),
  setPrefs: (patch) => {
    set(patch);
    try {
      localStorage.setItem(
        KEY,
        JSON.stringify({ conciseMode: get().conciseMode, codeAutoPreview: get().codeAutoPreview, followupSuggestions: get().followupSuggestions }),
      );
    } catch {
      /* storage unavailable: keep the in-memory value */
    }
  },
}));
