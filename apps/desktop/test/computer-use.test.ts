import { describe, expect, it, vi } from 'vitest';
import { createComputerUse, type ComputerUseService, type ComputerUseState } from '../src/native/computer-use-service.js';
import type { AgentDesktopBridge } from '../src/native/agent-desktop/agentDesktopBridge.js';
import type { ComputerUseInput } from '@openbuddy/protocol/computer-use';

const snapshotEnvelope = (command = 'snapshot') => ({
  ok: true,
  command,
  data: { app: 'TextEdit', snapshot_id: 's8f3k2p9', window: { id: 'w-1', title: 'Untitled' } },
});

function text(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
}

function errorCode(result: { content: Array<{ type: string; text?: string }> }) {
  return JSON.parse(result.content[0]!.text!).error.code as string;
}

function fixture(overrides: Partial<AgentDesktopBridge> = {}) {
  const bridge: AgentDesktopBridge = {
    status: vi.fn(async () => ({ available: true, binaryPath: '/app/agent-desktop', reason: null })),
    run: vi.fn(async (command: string) => text({ ok: true, command, data: { apps: [{ name: 'TextEdit', bundle_id: 'com.apple.TextEdit', pid: 42, presentation: 'foreground' }] } })),
    execute: vi.fn(async (input: ComputerUseInput) => text(snapshotEnvelope(input.command))),
    endSession: vi.fn(async () => {}),
    shutdown: vi.fn(async () => {}),
    ...overrides,
  };
  const state: ComputerUseState = { enabled: false, grants: [] };
  const store = { read: () => state, write: (next: ComputerUseState) => Object.assign(state, next) };
  const confirm = vi.fn(async () => true);
  const service = createComputerUse({ bridge, store, confirm, resolveBinary: () => '/app/agent-desktop' });
  return { service, bridge, confirm, state };
}

const context = { sessionId: 'session-a', toolCallId: 'call-1' };
const observe = (service: ComputerUseService) => service.execute({ command: 'snapshot', args: ['--app', 'TextEdit', '-i'] }, context);

describe('desktop computer use service', () => {
  it('starts disabled and refuses before any confirmation or native process', async () => {
    const { service, bridge, confirm } = fixture();
    expect(service.isAvailable()).toBe(false);
    const result = await observe(service);
    expect(result.isError).toBe(true);
    expect(errorCode(result)).toBe('POLICY_DENIED');
    expect(confirm).not.toHaveBeenCalled();
    expect(bridge.execute).not.toHaveBeenCalled();
  });

  it('needs an explicit, granted target before it asks for confirmation', async () => {
    const { service, bridge, confirm } = fixture();
    await service.setEnabled(true);
    const untargeted = await service.execute({ command: 'click', args: ['@s8f3k2p9:e8'] }, context);
    expect(errorCode(untargeted)).toBe('INVALID_ARGS');
    const ungranted = await observe(service);
    expect(errorCode(ungranted)).toBe('POLICY_DENIED');
    expect(confirm).not.toHaveBeenCalled();
    expect(bridge.execute).not.toHaveBeenCalled();

    await service.setGrant('textedit', true);
    const observed = await observe(service);
    expect(observed.isError).toBeUndefined();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(bridge.execute).toHaveBeenCalledTimes(1);
  });

  it('requires a target for waits that observe the UI, but allows a pure sleep', async () => {
    const { service, bridge } = fixture();
    await service.setEnabled(true);
    await service.setGrant('TextEdit', true);
    // Observing text, menus or elements without a target would reveal UI from an ungranted app.
    for (const args of [['--text', 'secret'], ['--menu'], ['--element', '@s0000000:e1']]) {
      expect(errorCode(await service.execute({ command: 'wait', args }, context))).toBe('INVALID_ARGS');
    }
    const batch = await service.execute({ command: 'batch', args: [JSON.stringify([{ command: 'wait', args: { text: 'secret' } }])] }, context);
    expect(errorCode(batch)).toBe('INVALID_ARGS');
    expect(bridge.execute).not.toHaveBeenCalled();

    // A pure sleep needs no target; an observing wait with --app goes through the grant check.
    expect((await service.execute({ command: 'wait', args: ['50'] }, context)).isError).toBeUndefined();
    expect((await service.execute({ command: 'wait', args: ['--app', 'TextEdit', '--text', 'hello'] }, context)).isError).toBeUndefined();
    expect(bridge.execute).toHaveBeenCalledTimes(2);
  });

  it('binds a ref to the app of its snapshot and stops when that grant is revoked', async () => {
    const { service, bridge, confirm } = fixture();
    await service.setEnabled(true);
    await service.setGrant('TextEdit', true);
    await observe(service);
    confirm.mockClear();
    const acted = await service.execute({ command: 'click', args: ['@s8f3k2p9:e8'] }, context);
    expect(acted.isError).toBeUndefined();
    expect(bridge.execute).toHaveBeenLastCalledWith({ command: 'click', args: ['@s8f3k2p9:e8'] }, 'session-a', expect.any(AbortSignal));

    // Revoking ends the native session, so its snapshot refs are forgotten before the grant check.
    await service.setGrant('TextEdit', false);
    const revoked = await service.execute({ command: 'click', args: ['@s8f3k2p9:e8'] }, context);
    expect(errorCode(revoked)).toBe('INVALID_ARGS');
    const foreign = await service.execute({ command: 'click', args: ['@s0000000:e1'] }, context);
    expect(errorCode(foreign)).toBe('INVALID_ARGS');
    expect(bridge.execute).toHaveBeenCalledTimes(2);

    // A ref observed in one OpenBuddy session is not addressable from another.
    await service.setGrant('TextEdit', true);
    await observe(service);
    const otherSession = await service.execute({ command: 'click', args: ['@s8f3k2p9:e8'] }, { sessionId: 'session-b', toolCallId: 'call-2' });
    expect(errorCode(otherSession)).toBe('INVALID_ARGS');
    expect(bridge.execute).toHaveBeenCalledTimes(3);
  });

  it('releases native sessions when disabled or when the app grant is revoked', async () => {
    const { service, bridge } = fixture();
    await service.setEnabled(true);
    await service.setGrant('TextEdit', true);
    await observe(service);
    expect(bridge.endSession).not.toHaveBeenCalled();

    // Revoking the app that produced the snapshot also ends its native session and forgets refs.
    await service.setGrant('TextEdit', false);
    expect(bridge.endSession).toHaveBeenCalledWith('session-a');
    expect(errorCode(await service.execute({ command: 'get', args: ['@s8f3k2p9:e8', '--property', 'role'] }, context))).toBe('INVALID_ARGS');

    await service.setGrant('TextEdit', true);
    await observe(service);
    vi.mocked(bridge.endSession).mockClear();
    await service.setEnabled(false);
    expect(bridge.endSession).toHaveBeenCalledWith('session-a');
  });

  it('learns window ids from list-windows so a window target can be scoped', async () => {
    const { service, bridge } = fixture({
      execute: vi.fn(async (input: ComputerUseInput) => input.command === 'list-windows'
        ? text({ ok: true, command: 'list-windows', data: [{ id: 'w-1', app_name: 'TextEdit', title: 'Untitled' }] })
        : text(snapshotEnvelope(input.command))),
    });
    await service.setEnabled(true);
    await service.setGrant('textedit', true);

    // Before listing, a window id is unknown and the host refuses it without dispatching.
    expect(errorCode(await service.execute({ command: 'snapshot', args: ['--window-id', 'w-1'] }, context))).toBe('INVALID_ARGS');
    expect(bridge.execute).not.toHaveBeenCalled();

    expect((await service.execute({ command: 'list-windows', args: ['--app', 'TextEdit'] }, context)).isError).toBeUndefined();
    const scoped = await service.execute({ command: 'snapshot', args: ['--window-id', 'w-1'] }, context);
    expect(scoped.isError).toBeUndefined();
    expect(bridge.execute).toHaveBeenLastCalledWith({ command: 'snapshot', args: ['--window-id', 'w-1'] }, 'session-a', expect.any(AbortSignal));

    // Window ids are per OpenBuddy session, like snapshot refs.
    const foreign = await service.execute({ command: 'snapshot', args: ['--window-id', 'w-1'] }, { sessionId: 'session-b', toolCallId: 'call-2' });
    expect(errorCode(foreign)).toBe('INVALID_ARGS');
  });

  it('binds refs produced by find to the app of the same call', async () => {
    const { service, bridge } = fixture({
      execute: vi.fn(async (input: ComputerUseInput) => input.command === 'find'
        ? text({ ok: true, command: 'find', data: { snapshot_id: 'sFind1', match: { ref_id: '@sFind1:e1', role: 'textfield' } } })
        : text({ ok: true, command: input.command, data: {} })),
    });
    await service.setEnabled(true);
    await service.setGrant('textedit', true);
    expect((await service.execute({ command: 'find', args: ['--app', 'TextEdit', '--role', 'textfield', '--first'] }, context)).isError).toBeUndefined();
    const got = await service.execute({ command: 'get', args: ['@sFind1:e1', '--property', 'role'] }, context);
    expect(got.isError).toBeUndefined();
    expect(bridge.execute).toHaveBeenLastCalledWith({ command: 'get', args: ['@sFind1:e1', '--property', 'role'] }, 'session-a', expect.any(AbortSignal));
  });

  it('resolves a batch ref alias to its snapshot target and dispatches the native field', async () => {
    const { service, bridge } = fixture();
    await service.setEnabled(true);
    await service.setGrant('textedit', true);
    await observe(service); // remembers snapshot s8f3k2p9 for TextEdit
    const result = await service.execute({ command: 'batch', args: [JSON.stringify([{ command: 'click', args: { ref: '@s8f3k2p9:e8' } }])] }, context);
    expect(result.isError).toBeUndefined();
    const [input] = vi.mocked(bridge.execute).mock.calls.at(-1)!;
    expect(JSON.parse((input.args ?? [])[0]!)).toEqual([{ command: 'click', args: { ref_id: '@s8f3k2p9:e8' } }]);
  });

  it('rejects bare refs, malformed input and declined confirmations without dispatching', async () => {
    const { service, bridge, confirm } = fixture();
    await service.setEnabled(true);
    await service.setGrant('TextEdit', true);
    for (const input of [{ command: 'click', args: ['e8'] }, { command: 'session', args: [] }, { command: 'snapshot', args: ['--session', 'x'] }, { command: 'snapshot', args: ['--app', 'TextEdit'], headed: true }]) {
      expect(errorCode(await service.execute(input, context))).toBe('INVALID_ARGS');
    }
    confirm.mockResolvedValueOnce(false);
    const declined = await observe(service);
    expect(errorCode(declined)).toBe('POLICY_DENIED');
    expect(bridge.execute).not.toHaveBeenCalled();
  });

  it('runs one call at a time and lets stop() abort the call in flight', async () => {
    let release = () => {};
    const { service, bridge } = fixture({
      execute: vi.fn(async (input: ComputerUseInput, _session: string, signal?: AbortSignal) => {
        await new Promise<void>((resolve, reject) => {
          release = resolve;
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
        return text(snapshotEnvelope(input.command));
      }),
    });
    await service.setEnabled(true);
    await service.setGrant('TextEdit', true);
    const first = observe(service);
    await vi.waitFor(() => expect(bridge.execute).toHaveBeenCalledTimes(1));
    const second = await observe(service);
    expect(errorCode(second)).toBe('ACTION_FAILED');
    expect(bridge.execute).toHaveBeenCalledTimes(1);
    service.stop();
    await expect(first).resolves.toMatchObject({ isError: true });
    release();
  });

  it.each(['stop', 'disable', 'revoke', 'end-session'] as const)('does not dispatch after %s during local confirmation', async (action) => {
    const { service, bridge, confirm } = fixture();
    await service.setEnabled(true);
    await service.setGrant('TextEdit', true);
    let approve!: (approved: boolean) => void;
    confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => { approve = resolve; }));
    const pending = observe(service);
    expect(confirm).toHaveBeenCalledTimes(1);
    if (action === 'stop') service.stop();
    if (action === 'disable') await service.setEnabled(false);
    if (action === 'revoke') await service.setGrant('TextEdit', false);
    if (action === 'end-session') await service.endSession(context.sessionId);
    approve(true);
    expect(errorCode(await pending)).toBe('POLICY_DENIED');
    expect(bridge.execute).not.toHaveBeenCalled();
  });

  it('keeps a second call out while the first is awaiting confirmation', async () => {
    const { service, bridge, confirm } = fixture();
    await service.setEnabled(true);
    await service.setGrant('TextEdit', true);
    let approve!: (approved: boolean) => void;
    confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => { approve = resolve; }));
    const first = observe(service);
    const second = await observe(service);
    approve(true);
    await first;
    expect(errorCode(second)).toBe('ACTION_FAILED');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(bridge.execute).toHaveBeenCalledTimes(1);
  });

  it('reports native status, running apps and keeps settings state', async () => {
    const { service, state } = fixture({
      status: vi.fn(async () => ({ available: false, binaryPath: '/app/agent-desktop', reason: 'accessibility_denied' })),
    });
    expect(await service.status()).toMatchObject({ enabled: false, available: false, reason: 'accessibility_denied', grants: [] });
    await service.setEnabled(true);
    await service.setGrant('TextEdit', true);
    expect(state).toEqual({ enabled: true, grants: ['textedit'] });
    expect(await service.listApps()).toEqual([{ name: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 42, running: true }]);
    expect(await service.status()).toMatchObject({ enabled: true, grants: ['textedit'] });
  });

  it('records a successful action in the session timeline', async () => {
    const { service } = fixture();
    await service.setEnabled(true);
    const result = await service.execute({ command: 'list-apps' }, context);
    expect(result.isError).toBeUndefined();
    const steps = service.history('session-a');
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ sessionId: 'session-a', command: 'list-apps', ok: true });
    expect(service.history('session-b')).toEqual([]);
  });

  it('records a declined confirmation as a failed step', async () => {
    const { service, confirm } = fixture();
    await service.setEnabled(true);
    await service.setGrant('TextEdit', true);
    confirm.mockResolvedValueOnce(false);
    const result = await observe(service);
    expect(errorCode(result)).toBe('POLICY_DENIED');
    const steps = service.history('session-a');
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ command: 'snapshot', ok: false });
    expect(steps[0]!.error).toContain('declined');
  });

  it('keeps per-session history at 100 without evicting another session', async () => {
    const { service } = fixture();
    await service.setEnabled(true);
    for (let index = 0; index < 105; index++) {
      await service.execute({ command: 'list-apps' }, { sessionId: 's1', toolCallId: `s1-${index}` });
    }
    await service.execute({ command: 'list-apps' }, { sessionId: 's2', toolCallId: 's2-0' });
    expect(service.history('s1')).toHaveLength(100);
    expect(service.history('s2')).toHaveLength(1);
    expect(service.history('s2')[0]).toMatchObject({ sessionId: 's2', command: 'list-apps', ok: true });
    expect(service.history()).toHaveLength(101);
  });

  it('forgets a deleted session history without touching other sessions', async () => {
    const { service } = fixture();
    await service.setEnabled(true);
    await service.execute({ command: 'list-apps' }, { sessionId: 's1', toolCallId: 's1-0' });
    await service.execute({ command: 'list-apps' }, { sessionId: 's1', toolCallId: 's1-1' });
    await service.execute({ command: 'list-apps' }, { sessionId: 's2', toolCallId: 's2-0' });
    await service.endSession('s1');
    expect(service.history('s1')).toEqual([]);
    expect(service.history('s2')).toHaveLength(1);
  });

  it('scopes busy state and stop to the calling session', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let seenSignal: AbortSignal | undefined;
    const { service } = fixture({
      execute: vi.fn(async (input: ComputerUseInput, _sessionId: string, signal?: AbortSignal) => {
        seenSignal = signal;
        await gate;
        return text(snapshotEnvelope(input.command));
      }),
    });
    await service.setEnabled(true);
    await service.setGrant('TextEdit', true);
    const run = observe(service);
    for (let i = 0; i < 200 && !(await service.status('session-a')).busy; i++) await new Promise((r) => setTimeout(r, 2));
    expect((await service.status('session-a')).busy).toBe(true);
    expect((await service.status('session-b')).busy).toBe(false);
    // 另一会话点停止不应中止本会话；本会话点停止才真的中止。
    service.stop('session-b');
    expect(seenSignal?.aborted).toBe(false);
    expect((await service.status('session-a')).busy).toBe(true);
    service.stop('session-a');
    expect(seenSignal?.aborted).toBe(true);
    release();
    await run;
    expect((await service.status('session-a')).busy).toBe(false);
  });

  it('does not write a late step after the session ends', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { service } = fixture({
      execute: vi.fn(async (input: ComputerUseInput) => { await gate; return text(snapshotEnvelope(input.command)); }),
    });
    await service.setEnabled(true);
    await service.setGrant('TextEdit', true);
    const run = observe(service);
    for (let i = 0; i < 200 && !(await service.status('session-a')).busy; i++) await new Promise((r) => setTimeout(r, 2));
    await service.endSession('session-a');
    release();
    await run;
    expect(service.history('session-a')).toEqual([]);
  });

  it('keeps only the latest image and reports an oversized screenshot as omitted', async () => {
    const png = (bytes: number) => ({
      content: [
        { type: 'text' as const, text: JSON.stringify({ ok: true, command: 'screenshot', data: { app: 'TextEdit' } }) },
        { type: 'image' as const, data: 'A'.repeat(bytes), mimeType: 'image/png' },
      ],
    });
    const { service, bridge } = fixture({ execute: vi.fn(async () => png(32)) });
    await service.setEnabled(true);
    await service.setGrant('TextEdit', true);
    await service.execute({ command: 'screenshot', args: ['--app', 'TextEdit'] }, context);
    await service.execute({ command: 'screenshot', args: ['--app', 'TextEdit'] }, context);
    let steps = service.history('session-a');
    expect(steps[0]!.image).toBeTruthy();
    // 旧图被新图替换，避免每步都常驻一张 base64。
    expect(steps[1]!.image).toBeUndefined();

    bridge.execute = vi.fn(async () => png(700_000));
    await service.execute({ command: 'screenshot', args: ['--app', 'TextEdit'] }, context);
    steps = service.history('session-a');
    expect(steps[0]!.image).toBeUndefined();
    expect(steps[0]!.imageOmitted).toBe(true);
  });
});
