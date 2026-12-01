import { create } from "zustand";
import { updateCheck, type UpdateChannel, type UpdateResult } from "@openbuddy/client/api/update";

/**
 * 自动更新状态 (A3)：检查结果与用户偏好。
 *
 * The host does the network work; this store only remembers what it answered, so the About panel,
 * the sidebar badge and the startup check all share one result (and one in-flight request).
 * Preferences and the dismissed version survive reloads; the last result does not need to — a
 * startup check refreshes it.
 */

const KEY = "openbuddy.update";
/** Skip the startup check when the last one is younger than this. */
export const AUTO_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
/** Let the app settle before the background check; never block first paint. */
export const STARTUP_CHECK_DELAY_MS = 6_000;

export type UpdateStatus = "idle" | "checking" | "available" | "up-to-date" | "error";

interface Persisted {
  channel: UpdateChannel;
  autoCheck: boolean;
  dismissedVersion?: string;
  lastCheckedAt?: number;
}

const DEFAULTS: Persisted = { channel: "stable", autoCheck: true };

function load(): Persisted {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Persisted>;
    return {
      channel: raw.channel === "beta" ? "beta" : "stable",
      autoCheck: typeof raw.autoCheck === "boolean" ? raw.autoCheck : DEFAULTS.autoCheck,
      ...(typeof raw.dismissedVersion === "string" ? { dismissedVersion: raw.dismissedVersion } : {}),
      ...(typeof raw.lastCheckedAt === "number" ? { lastCheckedAt: raw.lastCheckedAt } : {}),
    };
  } catch {
    return { ...DEFAULTS };
  }
}

const persist = (state: Persisted) => {
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        channel: state.channel,
        autoCheck: state.autoCheck,
        ...(state.dismissedVersion ? { dismissedVersion: state.dismissedVersion } : {}),
        ...(state.lastCheckedAt ? { lastCheckedAt: state.lastCheckedAt } : {}),
      }),
    );
  } catch {
    /* private mode: keep the in-memory value */
  }
};

export interface UpdateState extends Persisted {
  status: UpdateStatus;
  result?: UpdateResult;
  error?: string;
  /** Check the feed. Resolves to the result, or null on failure (never rejects). */
  check: (options?: { force?: boolean }) => Promise<UpdateResult | null>;
  setChannel: (channel: UpdateChannel) => void;
  setAutoCheck: (autoCheck: boolean) => void;
  /** Hide the sidebar badge for one version; a newer one shows again. */
  dismiss: (version: string) => void;
}

let inflight: Promise<UpdateResult | null> | undefined;

export const useUpdateStore = create<UpdateState>((set, get) => ({
  ...(typeof localStorage === "undefined" ? DEFAULTS : load()),
  status: "idle",

  check: ({ force = false } = {}) => {
    if (inflight) return inflight;
    const { lastCheckedAt } = get();
    if (!force && lastCheckedAt && Date.now() - lastCheckedAt < AUTO_CHECK_INTERVAL_MS) {
      return Promise.resolve(get().result ?? null);
    }
    set({ status: "checking", error: undefined });
    const request = (async () => {
      try {
        const result = await updateCheck({ channel: get().channel });
        set({ status: result.status, result, error: undefined, lastCheckedAt: Date.now() });
        persist(get());
        return result;
      } catch (error) {
        const message = String(error instanceof Error ? error.message : error);
        set({ status: "error", error: message, lastCheckedAt: Date.now() });
        persist(get());
        return null;
      } finally {
        inflight = undefined;
      }
    })();
    inflight = request;
    return request;
  },

  setChannel: (channel) => {
    set({ channel, status: "idle", result: undefined, error: undefined });
    persist(get());
  },

  setAutoCheck: (autoCheck) => {
    set({ autoCheck });
    persist(get());
  },

  dismiss: (version) => {
    set({ dismissedVersion: version });
    persist(get());
  },
}));

/** True when a newer version is known and the user has not dismissed it. */
export const isUpdateNoticeVisible = (state: Pick<UpdateState, "status" | "result" | "dismissedVersion">): boolean =>
  state.status === "available" && !!state.result && state.result.version !== state.dismissedVersion;
