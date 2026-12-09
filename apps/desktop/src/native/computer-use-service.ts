import type { ComputerHistoryStep, ComputerUseInput, ComputerUseResult, ComputerUseTarget } from '@openbuddy/protocol/computer-use';
import {
  COMPUTER_USE_ACT_COMMANDS,
  ComputerUseInputError,
  computerUseBatchTargets,
  computerUseTarget,
  computerUseTextLength,
  parseComputerUseInput,
} from '@openbuddy/protocol/computer-use';
import type { AgentDesktopBridge } from './agent-desktop/agentDesktopBridge.js';
import { ComputerHistory } from './computer-history.js';

/** 历史截图上限：超过就省略整张图（不截断 base64，避免得到坏图）。 */
const MAX_HISTORY_IMAGE_CHARS = 600_000;

/**
 * 电脑操控的桌面服务（20261204-cu）。原生能力全部来自导入的 `native/agent-desktop`，
 * 这里只负责 OpenBuddy 自己的规则：
 *
 * - 默认关闭；关闭时不弹确认、不启动任何原生进程。
 * - 每次调用都要有明确目标（`--app`、`--window-id` 或已观察快照里的限定 ref），且目标应用已授权。
 * - ref 绑定到产生它的快照所属应用：授权撤销、快照未知或跨会话都会在派发前被拒绝。
 * - 派发前由主进程弹本机确认；同一时间只跑一个调用，`stop()` 立即中止。
 */
export type ComputerUseState = { enabled: boolean; grants: string[] };
export interface ComputerUseStore {
  read(): ComputerUseState;
  write(state: ComputerUseState): void;
}

export type ComputerUseStatus = {
  enabled: boolean;
  available: boolean;
  reason: string | null;
  message?: string;
  platform: string;
  screenRecordingDenied?: boolean;
  grants: string[];
  busy: boolean;
};

export type ComputerUseApp = { name: string; bundleId: string; pid: number; running: boolean };

export interface ComputerUseService {
  /** 同步判断：已启用且随包二进制存在。引擎据此决定是否把工具暴露给模型。 */
  isAvailable(): boolean;
  status(sessionId?: string): Promise<ComputerUseStatus>;
  setEnabled(enabled: boolean): Promise<ComputerUseStatus>;
  setGrant(app: string, granted: boolean): Promise<ComputerUseStatus>;
  listApps(): Promise<ComputerUseApp[]>;
  /** 电脑操控的执行时间线（与浏览器历史同构，按会话过滤）。 */
  history(sessionId?: string): ComputerHistoryStep[];
  requestAccess(): Promise<{ launched: boolean; message?: string }>;
  /** 只停本会话正在执行的调用；传会话时必须匹配，避免跨会话误停。 */
  stop(sessionId?: string): void;
  execute(input: unknown, context: { sessionId: string; toolCallId: string; signal?: AbortSignal }): Promise<ComputerUseResult>;
  endSession(sessionId: string): Promise<void>;
  dispose(): Promise<void>;
}

export type ComputerUseDeps = {
  bridge: AgentDesktopBridge;
  store: ComputerUseStore;
  /** 主进程的本机确认；返回 false 表示用户拒绝。 */
  confirm(title: string, detail: string): Promise<boolean>;
  resolveBinary(): string | null;
  platform?: string;
  log?: (event: string, data: Record<string, unknown>) => void;
};

/** 不需要目标的命令：只列出本机应用与外接显示器，不读取任何应用的界面内容。 */
const UNTARGETED_COMMANDS = new Set(['list-apps', 'list-displays']);
/**
 * 只有纯计时的 `wait <ms>` 可以不指定目标。`wait --text` / `--menu` / `--element`
 * 会观察界面，必须像其它读取一样先声明并授权目标应用。
 */
const allowsUntargeted = (command: string, args: readonly string[]): boolean =>
  UNTARGETED_COMMANDS.has(command) || (command === 'wait' && args.length <= 1 && args.every((arg) => /^\d+$/.test(arg)));
const actCommands = new Set<string>(COMPUTER_USE_ACT_COMMANDS);
const normalize = (app: string) => app.trim().toLowerCase();

function failure(code: string, message: string, delivery: 'not_delivered' | 'delivery_uncertain' = 'not_delivered'): ComputerUseResult {
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code, message, disposition: { delivery, retry: delivery === 'not_delivered' ? 'safe' : 'unsafe' } } }) }],
  };
}

function envelopeOf(result: ComputerUseResult): Record<string, unknown> | undefined {
  const first = result.content.find((part) => part.type === 'text');
  if (!first || first.type !== 'text') return undefined;
  try {
    const value: unknown = JSON.parse(first.text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** 失败信封里人读的原因；信封不是 JSON 时退回首个文本块。 */
function errorMessageOf(result: ComputerUseResult): string | undefined {
  const error = envelopeOf(result)?.error;
  if (error !== null && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  const first = result.content.find((part) => part.type === 'text');
  return result.isError === true && first?.type === 'text' ? first.text : undefined;
}

export function createComputerUse(deps: ComputerUseDeps): ComputerUseService {
  const state = () => deps.store.read();
  const log = deps.log ?? (() => {});
  /** 执行时间线：只记命令、目标、成功与否与输入长度，不落输入内容。 */
  const history = new ComputerHistory();
  /** 已结束的会话：在途调用结束后不得再把步骤写回已清理的历史。 */
  const endedSessions = new Set<string>();
  /** 参数非法时输入可能不是合法结构，命令名退化为 unknown。 */
  const commandOf = (input: unknown): string =>
    input !== null && typeof input === 'object' && typeof (input as { command?: unknown }).command === 'string'
      ? String((input as { command: string }).command)
      : 'unknown';
  const argsOf = (input: unknown): string[] =>
    input !== null && typeof input === 'object' && Array.isArray((input as { args?: unknown }).args)
      ? (input as { args: unknown[] }).args.filter((arg): arg is string => typeof arg === 'string')
      : [];
  /** 输入类动作只记长度：跳过开关值与 ref，不落输入内容。 */
  const textLengthOf = (command: string, args: readonly string[]): number | undefined => computerUseTextLength(command, args);
  const recordStep = (sessionId: string, input: unknown, outcome: { ok: boolean; app?: string; error?: string; image?: string; imageOmitted?: boolean }): void => {
    if (endedSessions.has(sessionId)) return;
    const command = commandOf(input);
    const textLength = textLengthOf(command, argsOf(input));
    history.recordStep({
      sessionId,
      command,
      ...(outcome.app !== undefined ? { app: outcome.app } : {}),
      ok: outcome.ok,
      ...(outcome.error !== undefined ? { error: outcome.error } : {}),
      ...(textLength !== undefined ? { textLength } : {}),
      ...(outcome.image !== undefined ? { image: outcome.image } : {}),
      ...(outcome.imageOmitted === true ? { imageOmitted: true } : {}),
    });
  };
  /** 每条未派发的返回路径都记一条 ok:false，保持时间线诚实。 */
  const fail = (sessionId: string, input: unknown, code: string, message: string, delivery: 'not_delivered' | 'delivery_uncertain' = 'not_delivered'): ComputerUseResult => {
    recordStep(sessionId, input, { ok: false, error: message });
    return failure(code, message, delivery);
  };
  /** 每个 OpenBuddy 会话里已观察到的快照与窗口归属。 */
  const snapshots = new Map<string, Map<string, { app: string; windowId?: string }>>();
  const windows = new Map<string, Map<string, string>>();
  /** 已经实际派发过（因此可能已有原生会话）的 OpenBuddy 会话，以及每个应用被哪些会话用过。 */
  const dispatched = new Set<string>();
  const sessionsByApp = new Map<string, Set<string>>();
  let active: { sessionId: string; apps: Set<string>; controller: AbortController } | undefined;
  let disposed = false;

  /** 释放一个 OpenBuddy 会话的原生会话、覆盖层与全部归属；不存在时是空操作。 */
  const endNativeSession = async (sessionId: string): Promise<void> => {
    snapshots.delete(sessionId);
    windows.delete(sessionId);
    dispatched.delete(sessionId);
    for (const [app, ids] of sessionsByApp) {
      ids.delete(sessionId);
      if (ids.size === 0) sessionsByApp.delete(app);
    }
    await deps.bridge.endSession(sessionId);
  };
  const releaseSessions = async (sessionIds: Iterable<string>): Promise<void> => {
    for (const sessionId of [...sessionIds]) await endNativeSession(sessionId).catch(() => undefined);
  };

  const status = async (sessionId?: string): Promise<ComputerUseStatus> => {
    const native = await deps.bridge.status();
    const platform = deps.platform ?? process.platform;
    const detail = native.detail as { permissions?: { screen_recording?: { state?: string } } } | undefined;
    return {
      enabled: state().enabled,
      available: native.available,
      reason: native.reason,
      ...(native.message ? { message: native.message } : {}),
      platform,
      ...(platform === 'darwin' && detail?.permissions?.screen_recording?.state === 'denied' ? { screenRecordingDenied: true } : {}),
      grants: [...state().grants],
      busy: active !== undefined && (sessionId === undefined || active.sessionId === sessionId),
    };
  };

  /**
   * 记住一次成功结果里的目标归属。原生 `list-windows` 的 `data` 是窗口数组（不是 `{windows}`），
   * 快照的 `data` 是对象，`find` 用 `data.snapshot_id` 给出新的 ref 命名空间；
   * 批处理把逐项结果放在 `data.results` 里，同样逐项记录。
   */
  const rememberEntry = (sessionId: string, command: string, data: unknown, apps: Array<string | undefined>): void => {
    if (data === null || typeof data !== 'object') return;
    if (command === 'snapshot' && !Array.isArray(data)) {
      const entry = data as Record<string, unknown>;
      if (typeof entry.snapshot_id !== 'string' || typeof entry.app !== 'string') return;
      const window = typeof entry.window === 'object' && entry.window ? (entry.window as Record<string, unknown>) : undefined;
      const perSession = snapshots.get(sessionId) ?? new Map<string, { app: string; windowId?: string }>();
      perSession.set(entry.snapshot_id, { app: apps[0] ?? entry.app, ...(typeof window?.id === 'string' ? { windowId: window.id } : {}) });
      snapshots.set(sessionId, perSession);
      return;
    }
    // `find` mints its own snapshot namespace; the result carries no app, so use the call's target.
    if (command === 'find' && !Array.isArray(data)) {
      const entry = data as Record<string, unknown>;
      if (typeof entry.snapshot_id !== 'string' || apps[0] === undefined) return;
      const perSession = snapshots.get(sessionId) ?? new Map<string, { app: string; windowId?: string }>();
      perSession.set(entry.snapshot_id, { app: apps[0] });
      snapshots.set(sessionId, perSession);
      return;
    }
    if (command === 'list-windows' && Array.isArray(data)) {
      const perSession = windows.get(sessionId) ?? new Map<string, string>();
      for (const window of data) {
        if (window !== null && typeof window === 'object' && typeof (window as Record<string, unknown>).id === 'string' && typeof (window as Record<string, unknown>).app_name === 'string') {
          perSession.set(String((window as Record<string, unknown>).id), apps[0] ?? String((window as Record<string, unknown>).app_name));
        }
      }
      windows.set(sessionId, perSession);
      return;
    }
    if (command === 'batch' && !Array.isArray(data) && Array.isArray((data as Record<string, unknown>).results)) {
      const results = (data as Record<string, unknown>).results as unknown[];
      results.forEach((nested, index) => {
        if (nested !== null && typeof nested === 'object' && typeof (nested as Record<string, unknown>).command === 'string' && (nested as Record<string, unknown>).ok === true) {
          rememberEntry(sessionId, String((nested as Record<string, unknown>).command), (nested as Record<string, unknown>).data, apps.slice(index, index + 1));
        }
      });
    }
  };

  const remember = (sessionId: string, input: ComputerUseInput, result: ComputerUseResult, resolvedApps: Array<string | undefined>): void => {
    const envelope = envelopeOf(result);
    if (envelope?.ok !== true) return;
    rememberEntry(sessionId, input.command, envelope.data, resolvedApps);
  };

  /** 解析一次调用（批处理逐项）声明的目标应用；无法解析时抛出带原因的输入错误。 */
  const resolveApp = (sessionId: string, command: string, target: ComputerUseTarget, allowUntargeted: boolean): string | undefined => {
    if (target.invalidRef !== undefined) {
      throw new ComputerUseInputError(`"${target.invalidRef}" is not a qualified ref. Copy a ref such as @s8f3k2p9:e8 from the latest snapshot.`);
    }
    if (target.app) return target.app;
    if (target.ref) {
      const snapshotId = target.ref.slice(1).split(':', 1)[0]!;
      const known = snapshots.get(sessionId)?.get(snapshotId);
      if (!known) throw new ComputerUseInputError(`Ref ${target.ref} does not belong to a snapshot of this session. Observe the app again.`);
      return known.app;
    }
    if (target.windowId) {
      const known = windows.get(sessionId)?.get(target.windowId);
      if (!known) throw new ComputerUseInputError(`Window ${target.windowId} is unknown to this session. Pass --app as well or list windows first.`);
      return known;
    }
    if (allowUntargeted) return undefined;
    throw new ComputerUseInputError('Every command that reads or acts on an app needs --app, --window-id or a qualified ref from a snapshot of this session.');
  };

  return {
    isAvailable: () => state().enabled && deps.resolveBinary() !== null,
    status,
    async setEnabled(enabled) {
      deps.store.write({ ...state(), enabled });
      if (!enabled) {
        active?.controller.abort();
        // 关闭时结束所有原生会话，避免覆盖层或会话残留在屏幕上。
        await releaseSessions(dispatched);
      }
      log('set-enabled', { enabled });
      return status();
    },
    async setGrant(app, granted) {
      const name = normalize(app);
      if (!name) throw new ComputerUseInputError('An application name is required');
      const grants = new Set(state().grants);
      if (granted) grants.add(name);
      else grants.delete(name);
      deps.store.write({ ...state(), grants: [...grants].sort() });
      if (!granted) {
        if (active?.apps.has(name)) active.controller.abort();
        // 撤销应用授权时，用过该应用的原生会话连同其 ref 一起失效。
        await releaseSessions(sessionsByApp.get(name) ?? []);
      }
      log('set-grant', { app: name, granted });
      return status();
    },
    async listApps() {
      const result = await deps.bridge.run('list-apps');
      const data = envelopeOf(result)?.data as { apps?: unknown } | undefined;
      if (!Array.isArray(data?.apps)) return [];
      return data.apps.flatMap((entry) => {
        const app = entry as Record<string, unknown>;
        if (typeof app.name !== 'string') return [];
        return [{ name: app.name, bundleId: typeof app.bundle_id === 'string' ? app.bundle_id : '', pid: typeof app.pid === 'number' ? app.pid : 0, running: app.presentation !== 'background' }];
      });
    },
    history: (sessionId) => history.list(sessionId),
    async requestAccess() {
      const result = await deps.bridge.run('permissions', ['--guide']);
      const envelope = envelopeOf(result);
      return { launched: envelope?.ok === true, ...(typeof envelope?.error === 'object' && envelope.error && typeof (envelope.error as { message?: unknown }).message === 'string' ? { message: String((envelope.error as { message: string }).message) } : {}) };
    },
    stop(sessionId) {
      // 带会话时只停本会话的调用：另一个会话在跑时，本会话的「停止」不应误伤它。
      if (sessionId !== undefined && active !== undefined && active.sessionId !== sessionId) {
        log('stop-skipped', { sessionId, active: active.sessionId });
        return;
      }
      active?.controller.abort();
      log('stop', { sessionId });
    },
    async execute(input, context) {
      const startedAt = Date.now();
      // 同一会话被重新启用时允许再次写入（正常删除后不会复用，但防御性恢复）。
      endedSessions.delete(context.sessionId);
      let parsed: ComputerUseInput;
      try {
        parsed = parseComputerUseInput(input);
      } catch (error) {
        return fail(context.sessionId, input, 'INVALID_ARGS', error instanceof Error ? error.message : String(error));
      }
      if (disposed) return fail(context.sessionId, input, 'POLICY_DENIED', 'Computer Use is shutting down.');
      if (!state().enabled) return fail(context.sessionId, input, 'POLICY_DENIED', 'Computer Use is turned off. Enable it in Settings › Device connections.');
      if (active !== undefined) return fail(context.sessionId, input, 'ACTION_FAILED', 'Another Computer Use call is still running. Wait for it or stop it first.');
      let apps: Array<string | undefined>;
      try {
        const single = parsed.command === 'batch' ? undefined : parsed.args ?? [];
        const targets = parsed.command === 'batch' ? computerUseBatchTargets(parsed) : [{ command: parsed.command, target: computerUseTarget(parsed) }];
        // 批处理条目没有独立的参数数组可供推断纯计时等待，只有发现类命令可以不指定目标。
        apps = targets.map((entry) => resolveApp(context.sessionId, entry.command, entry.target, parsed.command === 'batch' ? UNTARGETED_COMMANDS.has(entry.command) : allowsUntargeted(entry.command, single ?? [])));
      } catch (error) {
        return fail(context.sessionId, input, 'INVALID_ARGS', error instanceof Error ? error.message : String(error));
      }
      const granted = new Set(state().grants);
      const denied = apps.find((app) => app !== undefined && !granted.has(normalize(app)));
      if (denied !== undefined) return fail(context.sessionId, input, 'POLICY_DENIED', `Application "${denied}" is not authorized for Computer Use. Grant it in Settings › Device connections.`);

      const targetApps = [...new Set(apps.filter((app): app is string => app !== undefined))];
      const controller = new AbortController();
      active = { sessionId: context.sessionId, apps: new Set(targetApps.map(normalize)), controller };
      const signal = context.signal ? AbortSignal.any([context.signal, controller.signal]) : controller.signal;
      try {
        if (signal.aborted) return fail(context.sessionId, input, 'POLICY_DENIED', 'Computer Use was cancelled before dispatch.');
        const detail = [parsed.command, ...(parsed.args ?? [])].join(' ');
        const approved = await deps.confirm('允许 OpenBuddy 操控这台电脑？', `${detail}\n\n目标：${targetApps.join('、') || '（无特定应用）'}\n界面内容与截图会发送给当前模型。`);
        if (signal.aborted) return fail(context.sessionId, input, 'POLICY_DENIED', 'Computer Use was cancelled before dispatch.');
        if (!approved) {
          log('declined', { sessionId: context.sessionId, command: parsed.command });
          return fail(context.sessionId, input, 'POLICY_DENIED', 'The user declined this Computer Use call.');
        }
        // 从这里开始原生侧会创建会话；记住归属，关闭或撤销时据此释放。
        dispatched.add(context.sessionId);
        for (const app of targetApps) {
          const key = normalize(app);
          const ids = sessionsByApp.get(key) ?? new Set<string>();
          ids.add(context.sessionId);
          sessionsByApp.set(key, ids);
        }
        let result: ComputerUseResult;
        try {
          result = await deps.bridge.execute(parsed, context.sessionId, signal);
        } catch (error) {
          return fail(context.sessionId, input, 'ACTION_FAILED', error instanceof Error ? error.message : String(error), 'delivery_uncertain');
        }
        if (!signal.aborted) remember(context.sessionId, parsed, result, apps);
        const image = result.content.find((part) => part.type === 'image');
        const imageUrl = image?.type === 'image' ? `data:${image.mimeType};base64,${image.data}` : undefined;
        const keepImage = imageUrl !== undefined && imageUrl.length <= MAX_HISTORY_IMAGE_CHARS;
        recordStep(context.sessionId, parsed, {
          ok: result.isError !== true,
          ...(targetApps[0] !== undefined ? { app: targetApps[0] } : {}),
          ...(result.isError === true ? { error: errorMessageOf(result) ?? 'Computer Use failed.' } : {}),
          // 历史随每次轮询回传；过大就整体省略而不是截断 base64，否则会得到坏图。
          ...(keepImage ? { image: imageUrl } : {}),
          ...(imageUrl !== undefined && !keepImage ? { imageOmitted: true } : {}),
        });
        log('executed', { sessionId: context.sessionId, toolCallId: context.toolCallId, command: parsed.command, apps: targetApps, isError: result.isError === true, durationMs: Date.now() - startedAt });
        return result;
      } finally {
        active = undefined;
      }
    },
    async endSession(sessionId) {
      // 先立墓碑：在途调用的收尾步骤不得写回已删除会话的历史。
      endedSessions.add(sessionId);
      if (active?.sessionId === sessionId) active.controller.abort();
      await endNativeSession(sessionId);
      // 删除会话后不再残留该会话的电脑操控历史。
      history.forgetSession(sessionId);
    },
    async dispose() {
      disposed = true;
      active?.controller.abort();
      snapshots.clear();
      windows.clear();
      dispatched.clear();
      sessionsByApp.clear();
      await deps.bridge.shutdown();
    },
  };
}
