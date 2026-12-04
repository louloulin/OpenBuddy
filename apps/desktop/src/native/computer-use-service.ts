import type { ComputerUseInput, ComputerUseResult, ComputerUseTarget } from '@openbuddy/protocol/computer-use';
import {
  COMPUTER_USE_ACT_COMMANDS,
  ComputerUseInputError,
  computerUseBatchTargets,
  computerUseTarget,
  parseComputerUseInput,
} from '@openbuddy/protocol/computer-use';
import type { AgentDesktopBridge } from './agent-desktop/agentDesktopBridge.js';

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
  status(): Promise<ComputerUseStatus>;
  setEnabled(enabled: boolean): Promise<ComputerUseStatus>;
  setGrant(app: string, granted: boolean): Promise<ComputerUseStatus>;
  listApps(): Promise<ComputerUseApp[]>;
  requestAccess(): Promise<{ launched: boolean; message?: string }>;
  stop(): void;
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

/** 不需要目标的命令：发现类与纯等待。 */
const UNTARGETED_COMMANDS = new Set(['list-apps', 'list-displays', 'wait']);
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

export function createComputerUse(deps: ComputerUseDeps): ComputerUseService {
  const state = () => deps.store.read();
  const log = deps.log ?? (() => {});
  /** 每个 OpenBuddy 会话里已观察到的快照与窗口归属。 */
  const snapshots = new Map<string, Map<string, { app: string; windowId?: string }>>();
  const windows = new Map<string, Map<string, string>>();
  let active: { sessionId: string; apps: Set<string>; controller: AbortController } | undefined;
  let disposed = false;

  const status = async (): Promise<ComputerUseStatus> => {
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
      busy: active !== undefined,
    };
  };

  const remember = (sessionId: string, input: ComputerUseInput, result: ComputerUseResult): void => {
    const envelope = envelopeOf(result);
    const data = envelope?.ok === true && typeof envelope.data === 'object' && envelope.data ? (envelope.data as Record<string, unknown>) : undefined;
    if (!data) return;
    if (input.command === 'snapshot' && typeof data.snapshot_id === 'string' && typeof data.app === 'string') {
      const window = typeof data.window === 'object' && data.window ? (data.window as Record<string, unknown>) : undefined;
      const perSession = snapshots.get(sessionId) ?? new Map<string, { app: string; windowId?: string }>();
      perSession.set(data.snapshot_id, { app: data.app, ...(typeof window?.id === 'string' ? { windowId: window.id } : {}) });
      snapshots.set(sessionId, perSession);
    }
    if (input.command === 'list-windows' && Array.isArray(data.windows)) {
      const perSession = windows.get(sessionId) ?? new Map<string, string>();
      for (const entry of data.windows) {
        if (entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).id === 'string' && typeof (entry as Record<string, unknown>).app === 'string') {
          perSession.set(String((entry as Record<string, unknown>).id), String((entry as Record<string, unknown>).app));
        }
      }
      windows.set(sessionId, perSession);
    }
  };

  /** 解析一次调用（批处理逐项）声明的目标应用；无法解析时抛出带原因的输入错误。 */
  const resolveApp = (sessionId: string, command: string, target: ComputerUseTarget): string | undefined => {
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
    if (UNTARGETED_COMMANDS.has(command)) return undefined;
    throw new ComputerUseInputError('Every targeted command needs --app, --window-id or a qualified ref from a snapshot of this session.');
  };

  return {
    isAvailable: () => state().enabled && deps.resolveBinary() !== null,
    status,
    async setEnabled(enabled) {
      deps.store.write({ ...state(), enabled });
      if (!enabled) active?.controller.abort();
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
      if (!granted && active?.apps.has(name)) active.controller.abort();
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
    async requestAccess() {
      const result = await deps.bridge.run('permissions', ['--guide']);
      const envelope = envelopeOf(result);
      return { launched: envelope?.ok === true, ...(typeof envelope?.error === 'object' && envelope.error && typeof (envelope.error as { message?: unknown }).message === 'string' ? { message: String((envelope.error as { message: string }).message) } : {}) };
    },
    stop() {
      active?.controller.abort();
      log('stop', {});
    },
    async execute(input, context) {
      const startedAt = Date.now();
      let parsed: ComputerUseInput;
      try {
        parsed = parseComputerUseInput(input);
      } catch (error) {
        return failure('INVALID_ARGS', error instanceof Error ? error.message : String(error));
      }
      if (disposed) return failure('POLICY_DENIED', 'Computer Use is shutting down.');
      if (!state().enabled) return failure('POLICY_DENIED', 'Computer Use is turned off. Enable it in Settings › Device connections.');
      if (active !== undefined) return failure('ACTION_FAILED', 'Another Computer Use call is still running. Wait for it or stop it first.');
      let apps: Array<string | undefined>;
      try {
        const targets = parsed.command === 'batch' ? computerUseBatchTargets(parsed) : [{ command: parsed.command, target: computerUseTarget(parsed) }];
        apps = targets.map((entry) => resolveApp(context.sessionId, entry.command, entry.target));
      } catch (error) {
        return failure('INVALID_ARGS', error instanceof Error ? error.message : String(error));
      }
      const granted = new Set(state().grants);
      const denied = apps.find((app) => app !== undefined && !granted.has(normalize(app)));
      if (denied !== undefined) return failure('POLICY_DENIED', `Application "${denied}" is not authorized for Computer Use. Grant it in Settings › Device connections.`);

      const targetApps = [...new Set(apps.filter((app): app is string => app !== undefined))];
      const controller = new AbortController();
      active = { sessionId: context.sessionId, apps: new Set(targetApps.map(normalize)), controller };
      const signal = context.signal ? AbortSignal.any([context.signal, controller.signal]) : controller.signal;
      try {
        if (signal.aborted) return failure('POLICY_DENIED', 'Computer Use was cancelled before dispatch.');
        const detail = [parsed.command, ...(parsed.args ?? [])].join(' ');
        const approved = await deps.confirm('允许 OpenBuddy 操控这台电脑？', `${detail}\n\n目标：${targetApps.join('、') || '（无特定应用）'}\n界面内容与截图会发送给当前模型。`);
        if (signal.aborted) return failure('POLICY_DENIED', 'Computer Use was cancelled before dispatch.');
        if (!approved) {
          log('declined', { sessionId: context.sessionId, command: parsed.command });
          return failure('POLICY_DENIED', 'The user declined this Computer Use call.');
        }
        const result = await deps.bridge.execute(parsed, context.sessionId, signal).catch((error: unknown) => failure('ACTION_FAILED', error instanceof Error ? error.message : String(error), 'delivery_uncertain'));
        if (!signal.aborted) remember(context.sessionId, parsed, result);
        log('executed', { sessionId: context.sessionId, toolCallId: context.toolCallId, command: parsed.command, apps: targetApps, isError: result.isError === true, durationMs: Date.now() - startedAt });
        return result;
      } finally {
        active = undefined;
      }
    },
    async endSession(sessionId) {
      if (active?.sessionId === sessionId) active.controller.abort();
      snapshots.delete(sessionId);
      windows.delete(sessionId);
      await deps.bridge.endSession(sessionId);
    },
    async dispose() {
      disposed = true;
      active?.controller.abort();
      snapshots.clear();
      windows.clear();
      await deps.bridge.shutdown();
    },
  };
}
