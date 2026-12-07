import type {
  AgentSession,
  AgentSessionEvent,
  ExtensionFactory,
  SessionInfo,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import type { McpService } from "@openbuddy/services/mcp/mcp";
import type { MemoryService } from "@openbuddy/services/memory/memory";
import type { SkillCatalogService } from "@openbuddy/services/skills/catalog";
import type { PromptsService } from "@openbuddy/services/prompts/prompts";
import type { UsageService } from "@openbuddy/services/usage/usage";
import type { ProjectsService } from "@openbuddy/services/projects/projects";
import type { Providers } from "@openbuddy/services/providers/providers";
import type { Settings } from "@openbuddy/services/settings/settings";
import type { SkillsService } from "@openbuddy/services/skills/skills";
import type { CheckpointStore } from "./checkpoints/store.js";
import type { ExtensionUiBridge } from "./extension-ui/bridge.js";
import type { FolderTrustRequests } from "./folder-trust-requests.js";
import type { SessionSearchIndex } from "./session-search.js";
import type { Emit, Permissions } from "./permissions/permissions.js";
import type { AgentMode, PoolLimits, PromptImages, SessionRunStatus, Slot, ThinkingLevel } from "./types.js";
import type { SessionModelState } from "@openbuddy/protocol/agent-settings";
import type { ComputerUsePort } from "@openbuddy/protocol/computer-use";
import type { BrowserUsePort } from "@openbuddy/protocol/browser-use";
import type { KnowledgeUsePort } from "@openbuddy/protocol/knowledge-use";
import type { OfficeCellEdit } from "@openbuddy/protocol/office-edit";
import type { AppEntry } from "@openbuddy/services/apps/manifest";
import type { InstalledPackage } from "@openbuddy/services/apps/catalog";

/**
 * The PiEngine members used by the modules split out of pi-engine.ts (event pipeline,
 * session pool / runtime / catalog, features/*). Those modules receive the engine as
 * their first argument and type it with this interface instead of importing
 * pi-engine.ts, which imports them; PiEngine satisfies it structurally.
 * Calls go through these members (not module-to-module) so behaviour and test
 * overrides on the instance are unchanged.
 */
export interface EngineContext {
  readonly settings: Settings;
  readonly emit: Emit;
  readonly limits: PoolLimits;
  readonly permissions: Permissions;
  readonly ui: ExtensionUiBridge;
  /** Untrusted folders awaiting a decision; replayed by `trust_pending` (§2.4 path 3). */
  readonly folderTrust: FolderTrustRequests;
  readonly providers: Providers;
  readonly skills: SkillsService;
  readonly mcp: McpService;
  readonly memory: MemoryService;
  readonly skillCatalog: SkillCatalogService;
  readonly prompts: PromptsService;
  /** 用量统计 (W5.6); the per-session snapshot method is `usage(id)`. */
  readonly usageStats: UsageService;
  /** 项目 (W5.4): `instructionsFor(cwd)` feeds the session's appended system prompt. */
  readonly projects: ProjectsService;
  readonly checkpoints: CheckpointStore;
  extensionFactories: ExtensionFactory[];
  /** 电脑操控 (20261204-cu)：桌面宿主注入；其它宿主不提供，对应内置工具不注册。 */
  readonly computerUse?: ComputerUsePort;
  /** 浏览器操控 (20261206 BR-2)：桌面宿主注入；扩展未连接时不提供，对应内置工具不注册。 */
  readonly browserUse?: BrowserUsePort;
  /** 知识工具 (20261206 KB-5)：宿主注入；工具平面授权在服务层逐次判定。 */
  readonly knowledgeUse?: KnowledgeUsePort;
  modes: Map<string, AgentMode>;
  slots: Map<string, Slot>;
  focusedId?: string;
  lost: Array<{ id: string; manager: SessionManager; focused: boolean }>;
  /** Per-path extension load failures recorded instead of failing a session (W2.6). */
  extensionErrors: Array<{ path: string; error: string }>;
  /** Set when the extension configuration changed; the next open reloads modules from disk (W2.6). */
  extensionsDirty: boolean;
  /**
   * Skills 打通 (B1-10 运行时收尾)：宿主注入。返回某个 cwd 下会话不得加载的技能目录（同名技能里
   * 输给另一份的副本），让 Pi 实际加载的那份与技能列表的「生效」一致。未注入时不过滤。
   */
  skillShadows?: (cwd: string) => readonly string[];
  /** 统一插件 (B1-1a)：宿主注入。已启用且已信任插件的 Pi extension 路径，会话打开时与用户扩展一起装载。 */
  pluginExtensionPaths?: () => readonly string[];
  inbox: string;
  sessionDir: string;
  listCache?: { at: number; items: Promise<SessionInfo[]> };
  modelCache: Map<string, { mtime: number; model?: { provider: string; modelId: string } }>;
  /** Full-text index over the saved sessions (pii W1.4). */
  readonly searchIndex: SessionSearchIndex;
  evictTimer?: ReturnType<typeof setInterval>;
  validCwd(path: string): Promise<string>;
  trusted(cwd: string): boolean;
  /** 当前应用的身份/边界 (U4)，会话打开时并入 system prompt。 */
  appPrompt(cwd?: string): string | undefined;
  /** 已安装应用与包 (U5)：与宿主 `apps_list` 同一份 `collectApps()`，供应用推荐使用。 */
  appCatalog(cwd?: string): { apps: AppEntry[]; packages: InstalledPackage[] };
  /** 应用使用统计 (U5 / UP-6.4)：工具调用结束时按来源包记一次最近使用日。 */
  recordToolUse(slot: Slot, toolName: string): void;
  slot(id: string): Slot;
  live(id: string): AgentSession;
  emitEvent(slot: Slot, event: unknown): void;
  flushDelta(slot: Slot): void;
  emitStatus(slot: Slot): void;
  runStatus(slot?: Slot): SessionRunStatus;
  invalidateList(): void;
  toolArgProgress(slot: Slot, source: { contentIndex?: number; delta?: string; partial?: { content?: Array<{ arguments?: unknown }> } }): void;
  onEvent(slot: Slot, event: AgentSessionEvent): void;
  ensureTitle(slot: Slot, text: string): void;
  open(manager: SessionManager, modelId?: string, providerId?: string, thinkingLevel?: ThinkingLevel, subagent?: { parentId: string; agentName?: string }, hidden?: boolean): Promise<Slot>;
  /** Create a fresh session (W1.7 handoff, W4 automation); returns its id. */
  newSession(cwd: string, modelId?: string, providerId?: string, thinkingLevel?: ThinkingLevel, background?: boolean): Promise<string>;
  focus(id: string): void;
  all(): Promise<SessionInfo[]>;
  resolve(id: string, cwd?: string): Promise<SessionInfo>;
  savedModel(item: SessionInfo): { provider: string; modelId: string } | undefined;
  validateImages(session: AgentSession, images?: PromptImages): void;
  send(id: string, prompt: string, images?: PromptImages): Promise<void>;
  /** 换模型（换模型重新生成用；见 features/rewind.ts）。 */
  setModel(id: string, modelId: string, providerId?: string): Promise<SessionModelState>;
  navigateBefore(slot: Slot, entryId: string): Promise<string>;
  writablePath(id: string, path: string): string;
  artifactEditCells(
    id: string,
    path: string,
    input: { sheet: string; edits: OfficeCellEdit[]; expectedHash?: string; preview?: boolean },
    opts?: { source?: "user" | "tool"; toolCallId?: string },
  ): Promise<{ changedSheets: string[]; changes: Array<{ sheet: string; ref: string; before: unknown; after: unknown }> }>;
  queueState(id: string): { steering: string[]; followUp: string[] };
  close(id: string): Promise<void>;
  /** 做一做 / 想一想 / 问一问 (uses the session's slot; persistence is per branch). */
  setMode(id: string, mode: AgentMode): void;
  evictOverflow(keep: string): Promise<void>;
  rebuild(slot: Slot): Promise<void>;
  reload(filter?: (slot: Slot) => boolean): Promise<void>;
  /** Duplicate a live session onto a new id (features/fork.ts; also used by 会话导入, W6.5). */
  fork(id: string): Promise<string>;
  metadata(id: string, patch: { title?: string; pinned?: boolean; archived?: boolean; handoffFrom?: { sessionId: string; title?: string } | null }): void;
  /** Only forwarded as an event payload by the split-out modules. */
  modelState(id: string): SessionModelState;
}
