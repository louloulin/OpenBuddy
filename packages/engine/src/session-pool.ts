import {
  createAgentSession,
  createToolSearchExtension,
  DefaultResourceLoader,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import type { EngineContext } from "./engine-context.js";
import { validateThinkingLevel, type Slot, type ThinkingLevel } from "./types.js";
import { builtinFactories, builtinToolNames, reserveBuiltinToolNames } from "./builtin/index.js";
import { readPromptTemplatesSync } from "./builtin/prompts-sync.js";
import { restoreMode } from "./features/mode.js";
import { favoriteScope } from "./features/agent-settings.js";

/** OpenBuddy's own resources first, then what Pi discovered (packages / CLI / extensions). */
export function mergeByName<T extends { name: string }>(primary: T[], secondary: T[], blocked: ReadonlySet<string> = new Set()) {
  const seen = new Set(primary.map((item) => item.name));
  const merged = [...primary];
  for (const item of secondary) {
    if (!item.name || seen.has(item.name) || blocked.has(item.name)) continue;
    seen.add(item.name);
    merged.push(item);
  }
  return merged;
}

const realDir = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/**
 * Skills 打通 (B1-10 运行时收尾)：去掉目录在 `shadowed` 里的技能（同名技能里输给另一份的副本），
 * 让 Pi 实际加载的那份与技能列表标成「生效」的那份一致。
 */
export function withoutShadowed<T extends { baseDir?: string; path?: string }>(skills: T[], shadowed: readonly string[] = []): T[] {
  if (!shadowed.length) return skills;
  const blocked = new Set(shadowed.map(realDir));
  return skills.filter((skill) => {
    const dir = skill.baseDir ?? skill.path;
    return !dir || !blocked.has(realDir(dir));
  });
}

/** Shadowed skill directories for `cwd`; a failing host callback never breaks a session. */
export function shadowedSkills(engine: Pick<EngineContext, "skillShadows">, cwd: string): readonly string[] {
  try {
    return engine.skillShadows?.(cwd) ?? [];
  } catch {
    return [];
  }
}

/** Trusted plugins' Pi extensions (B1-1a); a failing host callback contributes none. */
export function pluginExtensions(engine: Pick<EngineContext, "pluginExtensionPaths">): string[] {
  try {
    return [...(engine.pluginExtensionPaths?.() ?? [])];
  } catch {
    return [];
  }
}

/** Create a live session for `manager` without touching any other session. */
export async function open(
  engine: EngineContext,
  manager: SessionManager,
  modelId?: string,
  providerId?: string,
  thinkingLevel?: ThinkingLevel,
  /** 子代理 (W3.4): tag the slot from the very first event, so it never becomes a sidebar row. */
  subagent?: { parentId: string; agentName?: string },
  /** 快速问答 (G1-31): a throwaway session that never becomes a task. */
  hidden?: boolean,
): Promise<Slot> {
  const savedContext = manager.buildSessionContext();
  const model = modelId
    ? engine.providers.model(modelId, providerId)
    : savedContext.model
      ? engine.providers.model(
          savedContext.model.modelId,
          savedContext.model.provider,
        )
      : engine.providers.model();
  if (!model) throw Error("model_not_found: 请先配置提供商和模型");
  if (!engine.providers.runtime.hasConfiguredAuth(model.provider))
    throw Error("model_auth_missing: 模型提供商尚未认证");
  const config = engine.settings.config.read();
  const requestedThinking =
    thinkingLevel ??
    (manager.getEntries().some((e) => e.type === "thinking_level_change")
      ? validateThinkingLevel(savedContext.thinkingLevel)
      : config.defaults.defaultThinkingLevel
        ? validateThinkingLevel(config.defaults.defaultThinkingLevel)
        : undefined);
  const cwd = manager.getCwd();
  const trusted = engine.trusted(cwd);
  if (!trusted && config.folderTrustDecisions?.[cwd] === undefined) {
    // The session id rides along so a client (the phone) can show the card in
    // the conversation that triggered it instead of in every conversation.
    const trustSessionId = manager.getSessionId();
    // Record before emitting so a client that fetches `trust_pending` as the
    // event arrives still sees the request (§2.4 path 3).
    engine.folderTrust.record(cwd, trustSessionId);
    engine.emit("agent://folder-trust", { cwd, sessionId: trustSessionId });
  }
  // Persisted Pi settings (pi-settings.json, 20261116-pii W0.4); project settings still need trust.
  const sdkSettings = engine.settings.pi.manager(trusted);
  const sessionId = manager.getSessionId();
  // 电脑操控 (20261204-cu)：宿主未提供端口或用户未启用时，这个内置项不注册、其工具名也不进允许列表。
  const builtinEnabled = (id: string) =>
    engine.settings.pi.builtinEnabled(id) &&
    (id !== "computer-use" || engine.computerUse?.isAvailable() === true) &&
    (id !== "browser-use" || engine.browserUse?.isAvailable() === true) &&
    ((id !== "knowledge-read" && id !== "knowledge-propose") || engine.knowledgeUse?.isAvailable() === true);
  // 项目说明 (W5.4): a project bound to this cwd appends its instructions to the system prompt.
  // Read at session open; edits apply to the next open (the live session keeps its prompt).
  const projectPrompt = engine.projects.instructionsFor(cwd);
  // 当前应用 (20261127-upup U4): 应用身份/边界也是稳定的系统级上下文。
  const appPrompt = engine.appPrompt(cwd);
  const appendedPrompts = [projectPrompt, appPrompt].filter((item): item is string => !!item);
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: engine.settings.dir,
    settingsManager: sdkSettings,
    ...(appendedPrompts.length ? { appendSystemPrompt: appendedPrompts } : {}),
    noExtensions: !(config.extensionsEnabled && trusted),
    // 统一插件 (B1-1a)：已启用且已信任插件的 extension 与用户扩展一起装载（插件信任是它们自己的门）。
    additionalExtensionPaths: [
      ...new Set([
        ...(config.extensionsEnabled ? (config.extensionPaths ?? []).filter((p) => !(config.extensionDisabled ?? []).includes(p)) : []),
        ...pluginExtensions(engine),
      ]),
    ],
    noContextFiles: !trusted,
    // 我的指令 (pii W2.7 / S8): the loader's own scan is replaced by the PromptsService view, so
    // the `/` menu sees exactly the global + trusted-project templates the settings panel edits.
    // The override is synchronous (Pi calls it during reload), so read the files with node:fs.
    // Pi's base result still contributes package / CLI / extension prompts (S16); OpenBuddy's
    // own templates win on a name clash so toggles and scope stay authoritative.
    noPromptTemplates: false,
    promptsOverride: (base) => ({
      prompts: mergeByName(
        readPromptTemplatesSync([
          { dir: join(engine.settings.dir, "prompts"), scope: "global" },
          ...(trusted ? [{ dir: join(cwd, ".pi", "prompts"), scope: "workspace" as const }] : []),
        ]),
        base.prompts,
      ),
      diagnostics: base.diagnostics,
    }),
    // Themes are the web app's own; a Pi package theme cannot restyle the renderer.
    noThemes: true,
    // Package / CLI skills must reach the session (S16): keep Pi's discovery, then merge the
    // app-managed list (which honours per-skill switches) over it.
    noSkills: false,
    // Skills 打通 (B1-10)：同名技能只留生效的一份——先去掉被覆盖的副本再合并，否则旧加载器那份总排在前面。
    skillsOverride: (base) => ({
      skills: (() => {
        const shadowed = shadowedSkills(engine, cwd);
        return mergeByName(withoutShadowed(engine.skills.active(cwd), shadowed), withoutShadowed(base.skills, shadowed), new Set(config.disabledSkills ?? []));
      })(),
      diagnostics: base.diagnostics,
    }),
    extensionFactories: [
      engine.permissions.extension(sessionId),
      // After the permission gate: only calls that may run get a snapshot.
      engine.checkpoints.extension(sessionId, () => cwd),
      engine.mcp.extension(config.sessionMcpDisabled?.[sessionId] ?? []),
      // 延迟暴露 (W2.4 P2 / S11): `tool_search` is only useful when a server defers its tools.
      ...(engine.mcp.usesDeferred() ? [createToolSearchExtension()] : []),
      // Built-in extensions (20261116-pii W0.5): app code, before user extensions.
      ...builtinFactories({ engine, sessionId, cwd }, builtinEnabled),
      ...engine.extensionFactories,
    ],
    // `ob_*` tool names are the built-ins' own: extensions from disk can neither take nor shadow them.
    extensionsOverride: reserveBuiltinToolNames,
  });
  await loader.reload();

  // Pi keeps a process-wide extension-module cache and only clears it when a *loaded* loader reloads.
  // A config change (added / removed / toggled path) must pick up new file contents, so reload once
  // more to invalidate that cache (W2.6).
  if (engine.extensionsDirty) {
    engine.extensionsDirty = false;
    await loader.reload();
  }
  // 扩展中心 (W2.6): a broken extension is skipped and recorded per path — it must not fail the whole
  // session, and 扩展 needs to name the offending path.
  engine.extensionErrors = loader.getExtensions().errors.slice();
  for (const entry of engine.extensionErrors)
    engine.emit("agent://error", { message: `扩展加载失败：${entry.path}: ${entry.error}` });
  // 扩展工具要进会话，必须出现在 `tools` 允许列表里——否则 Pi 的 allowedTools 会把它们全部过滤掉
  // （20261126-upup UP-0 实测：扩展已加载、工具已注册，会话里却只剩内建 13 个）。
  // 扩展本身已受两道门控：extensionsEnabled 且目录可信；`ob_*` 仍由 extensionsOverride 保护。
  const extensionToolNames = [
    ...new Set(
      ((loader as unknown as { extensionsResult?: { extensions?: Array<{ tools?: Map<string, unknown> }> } })
        .extensionsResult?.extensions ?? []).flatMap((extension) => [...(extension.tools?.keys() ?? [])]),
    ),
  ].filter((name) => !name.startsWith("ob_"));

  const { session } = await createAgentSession({
    cwd,
    agentDir: engine.settings.dir,
    modelRuntime: engine.providers.runtime,
    sessionManager: manager,
    resourceLoader: loader,
    settingsManager: sdkSettings,
    model,
    // The enabled built-ins' tools by name (not `ob_*`): a switched-off built-in's name stays unused.
    tools: ["read", "bash", "edit", "write", "grep", "find", "ls", "mcp__*", ...builtinToolNames(builtinEnabled), ...extensionToolNames],
    thinkingLevel: requestedThinking,
    // Favourite models, cycled with Ctrl/Cmd+P (W1.6).
    scopedModels: favoriteScope(engine),
  });
  const defaultTools = session.getActiveToolNames();
  const slot: Slot = {
    defaultTools,
    id: session.sessionId,
    session,
    unsubscribe: () => {},
    busy: false,
    generation: 0,
    cancelledGeneration: -1,
    stale: false,
    lastActive: Date.now(),
    failed: false,
    ...(subagent ? { parentId: subagent.parentId, agentName: subagent.agentName, subagent: true } : {}),
    ...(hidden ? { hidden: true } : {}),
  };
  // 做一做 / 想一想 / 问一问 of the branch being opened (W0.5; in-memory when the built-in is off).
  restoreMode(engine, slot);
  slot.unsubscribe = session.subscribe((event) => engine.onEvent(slot, event));
  try {
    await session.bindExtensions({
      mode: "rpc",
      uiContext: engine.ui.context(slot.id),
      onError: (error) => {
        if (error.event === "command" && engine.slots.get(slot.id) === slot && slot.busy)
          slot.commandError = error.error;
        else engine.emit("agent://error", { sessionId: slot.id, message: error.error });
      },
    });
  } catch (error) {
    slot.unsubscribe();
    session.dispose();
    throw error;
  }
  engine.slots.set(slot.id, slot);
  engine.invalidateList();
  // 快速问答 (G1-31) 是一次性会话：不向渲染层播报它的模型状态，免得看起来像一个任务。
  if (!slot.hidden) engine.emit("agent://model-state", engine.modelState(slot.id));
  await engine.evictOverflow(slot.id);
  return slot;
}
export function focus(engine: EngineContext, id: string) {
  engine.focusedId = id;
  const slot = engine.slots.get(id);
  if (slot) slot.lastActive = Date.now();
}
export async function newSession(
  engine: EngineContext,
  cwd: string,
  modelId?: string,
  providerId?: string,
  thinkingLevel?: ThinkingLevel,
  /** 自动化 (W4.2): a background run must not steal focus from the session the user is reading. */
  background = false,
) {
  const actual = await engine.validCwd(cwd);
  const slot = await engine.open(
    SessionManager.create(actual, engine.sessionDir),
    modelId,
    providerId,
    thinkingLevel,
  );
  if (!background) engine.focus(slot.id);
  return slot.id;
}
/**
 * Sessions currently running work (the renderer's 运行中 view, pii W4.5). A background
 * automation is tagged with its task; sub-agents (W3.4) run inside the parent turn but are
 * listed as their own row so the panel can show and stop them. `pending` counts approval cards
 * waiting on this session; `startedAt` drives 用时.
 */
export function running(engine: EngineContext) {
  const meta = engine.settings.config.read().sessions;
  return [...engine.slots.values()]
    .filter((slot) => (slot.busy || slot.userBash) && !slot.hidden)
    .map((slot) => {
      const title = meta[slot.id]?.title ?? slot.session.sessionName ?? "新任务";
      return {
        id: slot.id,
        sessionId: slot.id,
        cwd: slot.session.sessionManager.getCwd(),
        title,
        kind: slot.automation ? "automation" : slot.subagent ? "subagent" : slot.userBash && !slot.busy ? "bash" : "task",
        description: slot.automation?.name ?? slot.agentName ?? title,
        status: slot.userBash && !slot.busy ? "running-bash" : "running",
        startedAt: slot.busySince ?? slot.lastActive,
        pending: engine.permissions.countPending(slot.id) + (engine.ui.hasPending(slot.id) ? 1 : 0),
        ...(slot.parentId ? { parentId: slot.parentId } : {}),
      };
    })
    .sort((a, b) => a.startedAt - b.startedAt);
}
/** Workspaces the preview protocol may serve: live session folders and the inbox. */
export function previewRoots(engine: EngineContext): string[] {
  return [engine.inbox, ...[...engine.slots.values()].map((s) => s.session.sessionManager.getCwd())];
}
/** Close one live session; its persisted history stays on disk. */
export async function close(engine: EngineContext, id: string) {
  const slot = engine.slots.get(id);
  if (!slot) return;
  engine.slots.delete(id);
  if (engine.focusedId === id) engine.focusedId = undefined;
  slot.generation++;
  engine.ui.cancel(id, "session_closed");
  engine.mcp.auth.cancel(id);
  engine.permissions.cancel(id);
  try {
    await slot.session.abort();
    await slot.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  } finally {
    engine.flushDelta(slot);
    slot.unsubscribe();
    slot.session.dispose();
    engine.invalidateList();
  }
}
export async function shutdown(engine: EngineContext) {
  clearInterval(engine.evictTimer);
  engine.evictTimer = undefined;
  engine.lost = [];
  engine.ui.cancel(undefined, "session_closed");
  engine.mcp.auth.cancel();
  await engine.mcp.auth.settle();
  engine.permissions.cancel();
  for (const id of [...engine.slots.keys()]) await engine.close(id);
}
/** Running a turn, or a `!command` (W1.2): such a slot is never evicted, and its rebuild waits. */
const occupied = (slot: Slot) => slot.busy || slot.userBash === true;
/** Close idle sessions over the live limit (least recently used first). */
export async function evictOverflow(engine: EngineContext, keep: string) {
  const candidates = [...engine.slots.values()]
    // 子代理 (W3.4) are owned by their parent: the parent closes them, the pool never evicts them.
    .filter((s) => !s.subagent && s.id !== keep && s.id !== engine.focusedId && !occupied(s) && !engine.permissions.hasPending(s.id) && !engine.ui.hasPending(s.id))
    .sort((a, b) => a.lastActive - b.lastActive);
  while (engine.slots.size > engine.limits.maxLive && candidates.length)
    await engine.close(candidates.shift()!.id);
}
export async function evictIdle(engine: EngineContext, now = Date.now()) {
  for (const slot of [...engine.slots.values()])
    if (
      !slot.subagent &&
      slot.id !== engine.focusedId &&
      !occupied(slot) &&
      !engine.permissions.hasPending(slot.id) &&
      !engine.ui.hasPending(slot.id) &&
      now - slot.lastActive > engine.limits.idleMs
    )
      await engine.close(slot.id);
}
/** Rebuild live sessions after a configuration change; busy ones (or ones running a `!command`) rebuild when settled. */
export async function reload(engine: EngineContext, filter: (slot: Slot) => boolean = () => true) {
  let failure: unknown;
  // Reopen sessions an earlier failed rebuild dropped (the config may have been rolled back since).
  for (const entry of engine.lost.splice(0)) {
    if (engine.slots.has(entry.id)) continue;
    try {
      const next = await engine.open(entry.manager);
      if (entry.focused) engine.focus(next.id);
    } catch (error) {
      engine.lost.push(entry);
      failure ??= error;
    }
  }
  for (const slot of [...engine.slots.values()].filter(filter)) {
    if (occupied(slot)) {
      slot.stale = true;
      continue;
    }
    try {
      await engine.rebuild(slot);
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}
export async function rebuild(engine: EngineContext, slot: Slot) {
  if (engine.slots.get(slot.id) !== slot) return;
  // Closing would abort the turn or the `!command`; whichever ends last rebuilds.
  if (occupied(slot)) {
    slot.stale = true;
    return;
  }
  const focused = engine.focusedId === slot.id;
  const file = slot.session.sessionManager.getSessionFile();
  const manager =
    file && existsSync(file)
      ? SessionManager.open(file, engine.sessionDir)
      : slot.session.sessionManager;
  await engine.close(slot.id);
  let next: Slot;
  try {
    next = await engine.open(manager);
  } catch (error) {
    engine.lost.push({ id: slot.id, manager, focused });
    throw error;
  }
  if (next.id !== slot.id) throw Error("会话重载身份发生变化");
  if (focused) engine.focus(next.id);
}
