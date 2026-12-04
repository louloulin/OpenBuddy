// Ported from lumos src/utils/computerUse/agentDesktopBridge.ts (lumos Community Source License 1.0, Copyright (c) 2026 lumos).
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { ComputerUseInput, ComputerUseResult } from '@openbuddy/protocol/computer-use';
import { ComputerUseInputError } from '@openbuddy/protocol/computer-use';
import { resolveAgentDesktopBinary } from './agentDesktopBinary.js';
import { prepareAgentDesktopArguments } from './agentDesktopPrepare.js';
import { AgentDesktopProcessError, runAgentDesktopProcess, type AgentDesktopRunner } from './agentDesktopProcess.js';
import {
  agentDesktopToolResult,
  parseAgentDesktopProcessEnvelope,
  type AgentDesktopCursorConfiguration,
  type AgentDesktopEnvelope,
} from './agentDesktopResult.js';

/**
 * agent-desktop 进程桥接（20261204-cu，移植自 Lumos `agentDesktopBridge.ts`）。
 *
 * 保留：原生会话归属、光标覆盖层的尽力启用、已派发动作的“结果未知”语义、状态判定与关闭清理。
 * 改造：状态目录与二进制由 OpenBuddy 主进程提供；一个 OpenBuddy 会话对应一个原生会话；
 * 模型命令一律带 `--session` 与宿主生成的 `--agent-id`。
 */
export type AgentDesktopBridgeOptions = {
  /** 原生状态根目录（`<userData>/agent-desktop`），由主进程创建。 */
  stateRoot: string;
  resolveBinary?: () => string | null;
  runner?: AgentDesktopRunner;
  environment?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
  maxOutputBytes?: number;
  isDisabled?: () => boolean;
};

export type AgentDesktopStatus = {
  available: boolean;
  binaryPath: string | null;
  reason: string | null;
  message?: string;
  detail?: unknown;
};

export interface AgentDesktopBridge {
  status(): Promise<AgentDesktopStatus>;
  /** 宿主自用的无会话命令（status / permissions / version / list-apps）。 */
  run(command: string, args?: string[], signal?: AbortSignal): Promise<ComputerUseResult>;
  /** 模型命令：在该 OpenBuddy 会话所属的原生会话内执行。 */
  execute(input: ComputerUseInput, sessionId: string, signal?: AbortSignal): Promise<ComputerUseResult>;
  endSession(sessionId: string): Promise<void>;
  shutdown(): Promise<void>;
}

type NativeSession = { id: string; cursor: AgentDesktopCursorConfiguration; cursorRequested: boolean };
const CHECK_SESSION_STORAGE = '--check-session-storage';

class AgentDesktopNativeError extends Error {
  constructor(readonly envelope: AgentDesktopEnvelope) {
    super(typeof envelope.error?.message === 'string' ? envelope.error.message : 'Native desktop command failed');
  }
}

function agentIdentity(value: string): string {
  return /^[a-zA-Z0-9_-]{1,64}$/.test(value) ? value : `agent-${createHash('sha256').update(value).digest('hex').slice(0, 32)}`;
}

function bridgeError(command: string, error: unknown, dispatched: boolean): ComputerUseResult {
  if (error instanceof AgentDesktopNativeError) return { isError: true, content: [{ type: 'text', text: JSON.stringify(error.envelope) }] };
  const processError = error instanceof AgentDesktopProcessError ? error : undefined;
  const notDelivered = error instanceof ComputerUseInputError || (processError ? !processError.dispatched : !dispatched);
  return {
    isError: true,
    content: [{
      type: 'text',
      text: JSON.stringify({
        ok: false,
        command,
        error: {
          code: error instanceof ComputerUseInputError ? 'INVALID_ARGS' : processError?.reason === 'disabled' ? 'POLICY_DENIED' : processError?.reason === 'timeout' ? 'TIMEOUT' : 'ACTION_FAILED',
          message: error instanceof Error ? error.message : String(error),
          disposition: { delivery: notDelivered ? 'not_delivered' : 'delivery_uncertain', retry: notDelivered ? 'safe' : 'unsafe' },
        },
      }),
    }],
  };
}

export function createAgentDesktopBridge(options: AgentDesktopBridgeOptions): AgentDesktopBridge {
  const platform = options.platform ?? process.platform;
  const isWindows = platform === 'win32';
  const runner = options.runner ?? runAgentDesktopProcess;
  const binary = () => (options.resolveBinary ? options.resolveBinary() : resolveAgentDesktopBinary({ platform }));
  const sessions = new Map<string, Promise<NativeSession>>();
  const owned = new Map<string, NativeSession>();
  const shutdownController = new AbortController();
  let closing = false;

  const environment = (): NodeJS.ProcessEnv => {
    const value = { ...(options.environment ?? process.env) };
    for (const key of Object.keys(value)) if (key.toUpperCase().startsWith('AGENT_DESKTOP_')) delete value[key];
    return {
      ...value,
      AGENT_DESKTOP_HOME: options.stateRoot,
      AGENT_DESKTOP_CURSOR_FEEDBACK: '1',
      ...(isWindows ? { AGENT_DESKTOP_CURSOR_IDLE_MS: '45000' } : {}),
    };
  };

  const raw = async (args: string[], signal: AbortSignal | undefined, overrides: { timeoutMs?: number; isDisabled?: () => boolean } = {}) => {
    if (!isWindows) await mkdir(options.stateRoot, { recursive: true, mode: 0o700 });
    if ((overrides.isDisabled ?? options.isDisabled)?.()) throw new AgentDesktopProcessError('Computer Use was disabled before dispatch. No command was dispatched.', 'disabled', false);
    if (signal?.aborted) throw new AgentDesktopProcessError('Desktop command was cancelled before dispatch', 'aborted', false);
    return runner({
      binaryPath: (await binary())!,
      args,
      env: environment(),
      cwd: options.stateRoot,
      signal,
      timeoutMs: Math.min(300_000, Math.max(1, overrides.timeoutMs ?? options.timeoutMs ?? 90_000)),
      maxOutputBytes: Math.min(64 * 1024 * 1024, Math.max(1024, options.maxOutputBytes ?? 32 * 1024 * 1024)),
    });
  };

  const status = async (): Promise<AgentDesktopStatus> => {
    const binaryPath = binary();
    if (!binaryPath) return { available: false, binaryPath: null, reason: 'binary_missing' };
    try {
      const result = await raw(isWindows ? ['status', CHECK_SESSION_STORAGE] : ['status'], undefined, { timeoutMs: options.timeoutMs ?? 10_000, isDisabled: () => false });
      const envelope = parseAgentDesktopProcessEnvelope(result, 'status');
      if (!envelope.ok || result.exitCode !== 0) {
        const message = envelope.error?.message;
        return { available: false, binaryPath, reason: 'runtime_unavailable', ...(typeof message === 'string' ? { message } : {}), detail: envelope.error ?? envelope };
      }
      const detail = envelope.data;
      if (envelope.command !== 'status' || !detail || !Array.isArray(detail.supported_surfaces)) return { available: false, binaryPath, reason: 'invalid_response', detail: envelope };
      const accessibility = (detail.permissions as { accessibility?: { state?: string } } | undefined)?.accessibility;
      if (accessibility?.state === 'denied') return { available: false, binaryPath, reason: 'accessibility_denied', detail };
      if (detail.supported_surfaces.length === 0) return { available: false, binaryPath, reason: 'accessibility_bus_unavailable', detail };
      const storage = detail.session_storage as { ready?: boolean; message?: string } | undefined;
      if (isWindows && storage?.ready !== true) {
        return { available: false, binaryPath, reason: 'session_storage_unavailable', ...(typeof storage?.message === 'string' ? { message: storage.message } : {}), detail };
      }
      return { available: true, binaryPath, reason: null, detail };
    } catch (error) {
      return { available: false, binaryPath, reason: error instanceof AgentDesktopProcessError ? error.reason : 'invalid_response', detail: error instanceof Error ? error.message : String(error) };
    }
  };

  const configureCursor = async (session: NativeSession, signal?: AbortSignal): Promise<void> => {
    if (session.cursorRequested) return;
    session.cursorRequested = true;
    try {
      const result = await raw(['--session', session.id, 'cursor-overlay', 'enable', '--multi-agent', '--fill', '#3B82F6', '--rim', '#FFFFFF', '--accent', '#60A5FA', '--size', '1'], signal, { timeoutMs: 2_000 });
      const envelope = parseAgentDesktopProcessEnvelope(result, 'cursor-overlay');
      session.cursor = envelope.ok && result.exitCode === 0
        ? { configured: true }
        : { configured: false, warning: { code: String(envelope.error?.code ?? 'CURSOR_CONFIGURATION_FAILED'), message: String(envelope.error?.message ?? 'cursor overlay unavailable') } };
    } catch (error) {
      if (error instanceof AgentDesktopProcessError && (error.reason === 'disabled' || error.reason === 'aborted')) throw error;
      session.cursor = { configured: false, warning: { code: 'CURSOR_CONFIGURATION_FAILED', message: error instanceof Error ? error.message : String(error) } };
    }
  };

  const startSession = async (sessionId: string, signal?: AbortSignal): Promise<NativeSession> => {
    const result = await raw(['session', 'start', '--name', `openbuddy-${sessionId}`.slice(0, 128)], signal);
    const envelope = parseAgentDesktopProcessEnvelope(result, 'session');
    if (!envelope.ok || result.exitCode !== 0) throw new AgentDesktopNativeError(envelope);
    const id = envelope.data?.session_id;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw new Error('agent-desktop returned an invalid session id');
    const session: NativeSession = { id, cursor: { configured: null }, cursorRequested: false };
    owned.set(id, session);
    return session;
  };

  const sessionFor = (sessionId: string, signal?: AbortSignal): Promise<NativeSession> => {
    let pending = sessions.get(sessionId);
    if (!pending) {
      pending = startSession(sessionId, signal);
      sessions.set(sessionId, pending);
      void pending.catch(() => { if (sessions.get(sessionId) === pending) sessions.delete(sessionId); });
    }
    return pending;
  };

  const endSession = async (sessionId: string): Promise<void> => {
    const pending = sessions.get(sessionId);
    sessions.delete(sessionId);
    const session = await pending?.catch(() => undefined);
    if (!session) return;
    owned.delete(session.id);
    if (!binary()) return;
    if (session.cursor.configured === true) {
      await raw(['--session', session.id, 'cursor-overlay', 'disable'], undefined, { timeoutMs: 2_000, isDisabled: () => false }).catch(() => undefined);
    }
    await raw(['--session', session.id, 'session', 'end', session.id], undefined, { timeoutMs: 1_500, isDisabled: () => false }).catch(() => undefined);
  };

  return {
    status,
    async run(command, args = [], signal) {
      let dispatched = false;
      try {
        if (!binary()) throw new Error('The bundled agent-desktop binary is unavailable.');
        dispatched = true;
        return await agentDesktopToolResult(await raw([command, ...args], signal), options.stateRoot, false, command);
      } catch (error) {
        return bridgeError(command, error, dispatched);
      }
    },
    async execute(input, sessionId, signal) {
      const combined = signal ? AbortSignal.any([signal, shutdownController.signal]) : shutdownController.signal;
      let dispatched = false;
      let artifactRoot: string | undefined;
      try {
        const binaryPath = binary();
        if (!binaryPath) throw new Error('The bundled agent-desktop binary is unavailable.');
        const session = await sessionFor(sessionId, combined);
        artifactRoot = path.join(options.stateRoot, 'artifacts', session.id, randomUUID());
        const args = await prepareAgentDesktopArguments(input, session.id, artifactRoot);
        await configureCursor(session, combined);
        dispatched = true;
        const result = await raw(['--session', session.id, '--agent-id', agentIdentity(sessionId), input.command, ...args], combined);
        return await agentDesktopToolResult(result, artifactRoot, false, input.command, session.cursor);
      } catch (error) {
        return bridgeError(input.command, error, dispatched);
      } finally {
        if (artifactRoot) await rm(artifactRoot, { recursive: true, force: true }).catch(() => undefined);
      }
    },
    endSession,
    async shutdown() {
      if (closing) return;
      closing = true;
      shutdownController.abort();
      for (const sessionId of [...sessions.keys()]) await endSession(sessionId).catch(() => undefined);
      sessions.clear();
      owned.clear();
    },
  };
}
