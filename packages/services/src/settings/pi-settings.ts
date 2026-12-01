import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type {
  AutoCompactionSettings,
  AutoRetrySettings,
  CacheWarmingMode,
  PersonalizationSettings,
  QueueDeliveryMode,
  ReplyStyle,
} from "@openbuddy/protocol/agent-settings";
import { DEFAULT_PERSONALIZATION, REPLY_STYLES } from "@openbuddy/protocol/agent-settings";

/**
 * `pi-settings.json` (20261116-pii W0.4): the session-behaviour settings that Pi's own
 * `SettingsManager` reads — compaction, retry, queue delivery, cache warming, favourite models —
 * plus the built-in extension switches. It sits next to `openbuddy.json` in the app's Pi data dir;
 * app and security settings stay there (§8).
 *
 * File shape: `{ version: 1, pi: <Pi global settings>, builtins: { [id]: boolean },
 * personalization?: {...}, auxModel?: "<provider>/<model>" }` (个性化与辅助任务模型，20261130-buddy B1-8).
 * Only the Pi keys in PERSISTED_KEYS reach the disk; anything else Pi writes stays in memory, so the
 * file never holds a secret (e.g. an `httpProxy` with credentials).
 */
export const PI_SETTINGS_FILE = "pi-settings.json";
// `packages` carries the configured extension-package sources/filters (S14/S16). Without it
// `DefaultPackageManager.installAndPersist` silently forgets every package on the next launch.
const PERSISTED_KEYS = ["compaction", "retry", "steeringMode", "followUpMode", "cacheWarming", "enabledModels", "deviceId", "packages"];

type Json = Record<string, unknown>;
interface PiSettingsFile {
  version: 1;
  pi: Json;
  builtins: Record<string, boolean>;
  personalization?: PersonalizationSettings;
  /** Pi model reference `<provider>/<modelId>`. */
  auxModel?: string;
}
/** Pi's `SettingsStorage` (not exported from the SDK root; `fromStorage` accepts it structurally). */
interface SettingsStorageLike {
  withLock(scope: "global" | "project", fn: (current: string | undefined) => string | undefined): void;
}

/** What the settings screen shows: stored values resolved against Pi's defaults. */
export interface ResolvedPiSettings {
  autoCompaction: AutoCompactionSettings;
  autoRetry: AutoRetrySettings;
  steeringMode: QueueDeliveryMode;
  followUpMode: QueueDeliveryMode;
  cacheWarming: CacheWarmingMode;
  /** Favourite models as Pi model references (`<provider>/<modelId>`, Pi's `enabledModels`). */
  favoriteRefs: string[];
  builtins: Record<string, boolean>;
  personalization: PersonalizationSettings;
  /** 辅助任务模型的 Pi 引用（`<provider>/<modelId>`）；未设置为 null。 */
  auxModelRef: string | null;
}
export interface PiSettingsPatch {
  autoCompaction?: Partial<AutoCompactionSettings>;
  autoRetry?: Partial<AutoRetrySettings>;
  steeringMode?: QueueDeliveryMode;
  followUpMode?: QueueDeliveryMode;
  cacheWarming?: CacheWarmingMode;
  favoriteRefs?: string[];
  builtins?: Record<string, boolean>;
  personalization?: Partial<PersonalizationSettings>;
  /** null clears it. */
  auxModelRef?: string | null;
}

const isObject = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const pick = (value: Json) => Object.fromEntries(Object.entries(value).filter(([key, v]) => PERSISTED_KEYS.includes(key) && v !== undefined));
const defined = <T extends object>(value: T) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));
/** Hand-edited files: keep only well-typed fields, fall back to the defaults. */
function readPersonalization(value: unknown): PersonalizationSettings | undefined {
  if (!isObject(value)) return undefined;
  const str = (key: keyof PersonalizationSettings) => (typeof value[key] === "string" ? (value[key] as string) : (DEFAULT_PERSONALIZATION[key] as string));
  return {
    userCallName: str("userCallName"),
    assistantName: str("assistantName"),
    replyStyle: REPLY_STYLES.includes(value.replyStyle as ReplyStyle) ? (value.replyStyle as ReplyStyle) : "default",
    instructions: str("instructions"),
    persona: str("persona"),
    concise: value.concise === true,
  };
}

export class PiSettingsStore {
  readonly path: string;
  /** Set while the file on disk does not parse; the next write keeps a copy aside first. */
  private corrupt = false;
  constructor(dir: string) {
    this.path = join(dir, PI_SETTINGS_FILE);
  }
  private load(): PiSettingsFile {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.path, "utf8"));
      this.corrupt = false;
    } catch (error) {
      this.corrupt = (error as NodeJS.ErrnoException).code !== "ENOENT" && existsSync(this.path);
      raw = undefined;
    }
    const data = isObject(raw) ? raw : {};
    const builtins = isObject(data.builtins)
      ? Object.fromEntries(Object.entries(data.builtins).filter(([, on]) => typeof on === "boolean")) as Record<string, boolean>
      : {};
    const personalization = readPersonalization(data.personalization);
    const auxModel = typeof data.auxModel === "string" && data.auxModel.includes("/") ? data.auxModel : undefined;
    return { version: 1, pi: isObject(data.pi) ? pick(data.pi) : {}, builtins, ...(personalization ? { personalization } : {}), ...(auxModel ? { auxModel } : {}) };
  }
  private save(file: PiSettingsFile) {
    if (this.corrupt && existsSync(this.path)) renameSync(this.path, `${this.path}.corrupt-${Date.now()}`);
    this.corrupt = false;
    const temp = `${this.path}.${randomUUID()}.tmp`;
    const extra = { ...(file.personalization ? { personalization: file.personalization } : {}), ...(file.auxModel ? { auxModel: file.auxModel } : {}) };
    writeFileSync(temp, JSON.stringify({ version: 1, pi: pick(file.pi), builtins: file.builtins, ...extra }, null, 2), { mode: 0o600 });
    renameSync(temp, this.path);
  }
  /**
   * Pi `SettingsStorage`: the global scope is this file's `pi` section. Project settings are never
   * read from disk (a workspace's `.pi/settings.json` was not read before W0.4 either), so this
   * file is the single source and the settings screen never disagrees with what runs; the
   * per-session `projectTrusted` flag is still handed to Pi for everything else it gates.
   */
  private readonly storage: SettingsStorageLike = {
    withLock: (scope, fn) => {
      if (scope === "project") {
        fn(undefined);
        return;
      }
      const file = this.load();
      const next = fn(Object.keys(file.pi).length ? JSON.stringify(file.pi) : undefined);
      if (next === undefined) return;
      const parsed: unknown = JSON.parse(next);
      file.pi = isObject(parsed) ? pick(parsed) : {};
      this.save(file);
    },
  };
  /** A real Pi `SettingsManager` backed by this file; one per session (trust differs per workspace). */
  manager(projectTrusted: boolean): SettingsManager {
    return SettingsManager.fromStorage(this.storage, { projectTrusted });
  }
  resolved(): ResolvedPiSettings {
    const file = this.load();
    const m = this.manager(false);
    let compaction = { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 };
    let retry = { enabled: true, maxRetries: 3 };
    try { compaction = m.getCompactionSettings(); } catch { /* hand-edited bad numbers: Pi's defaults */ }
    try { const r = m.getRetrySettings(); retry = { enabled: r.enabled, maxRetries: r.maxRetries }; } catch { /* defaults */ }
    const refs = m.getEnabledModels();
    return {
      autoCompaction: { enabled: compaction.enabled, reserveTokens: compaction.reserveTokens, keepRecentTokens: compaction.keepRecentTokens },
      autoRetry: retry,
      steeringMode: m.getSteeringMode(),
      followUpMode: m.getFollowUpMode(),
      cacheWarming: m.getCacheWarmingMode(),
      favoriteRefs: Array.isArray(refs) ? refs.filter((r): r is string => typeof r === "string") : [],
      builtins: file.builtins,
      personalization: file.personalization ?? { ...DEFAULT_PERSONALIZATION },
      auxModelRef: file.auxModel ?? null,
    };
  }
  /** 个性化（每次任务开始时读，改完下一回合即生效）。 */
  personalization(): PersonalizationSettings {
    return this.load().personalization ?? { ...DEFAULT_PERSONALIZATION };
  }
  /** 辅助任务模型的 Pi 引用（`<provider>/<modelId>`），未设置为 null。 */
  auxModelRef(): string | null {
    return this.load().auxModel ?? null;
  }
  /** Built-ins are on unless switched off (pii §5: each can be turned off on its own). */
  builtinEnabled(id: string): boolean {
    return this.load().builtins[id] !== false;
  }
  update(patch: PiSettingsPatch): ResolvedPiSettings {
    const file = this.load();
    const pi = file.pi;
    if (patch.autoCompaction) pi.compaction = { ...(isObject(pi.compaction) ? pi.compaction : {}), ...defined(patch.autoCompaction) };
    if (patch.autoRetry) pi.retry = { ...(isObject(pi.retry) ? pi.retry : {}), ...defined(patch.autoRetry) };
    if (patch.steeringMode) pi.steeringMode = patch.steeringMode;
    if (patch.followUpMode) pi.followUpMode = patch.followUpMode;
    if (patch.cacheWarming) pi.cacheWarming = patch.cacheWarming;
    if (patch.favoriteRefs) pi.enabledModels = patch.favoriteRefs.length ? [...patch.favoriteRefs] : undefined;
    if (patch.builtins) file.builtins = { ...file.builtins, ...patch.builtins };
    if (patch.personalization) file.personalization = { ...(file.personalization ?? DEFAULT_PERSONALIZATION), ...defined(patch.personalization) };
    if (patch.auxModelRef !== undefined) {
      if (patch.auxModelRef) file.auxModel = patch.auxModelRef;
      else delete file.auxModel;
    }
    this.save(file);
    return this.resolved();
  }
}
