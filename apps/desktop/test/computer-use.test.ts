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

  it('binds a ref to the app of its snapshot and stops when that grant is revoked', async () => {
    const { service, bridge, confirm } = fixture();
    await service.setEnabled(true);
    await service.setGrant('TextEdit', true);
    await observe(service);
    confirm.mockClear();
    const acted = await service.execute({ command: 'click', args: ['@s8f3k2p9:e8'] }, context);
    expect(acted.isError).toBeUndefined();
    expect(bridge.execute).toHaveBeenLastCalledWith({ command: 'click', args: ['@s8f3k2p9:e8'] }, 'session-a', expect.any(AbortSignal));

    await service.setGrant('TextEdit', false);
    const revoked = await service.execute({ command: 'click', args: ['@s8f3k2p9:e8'] }, context);
    expect(errorCode(revoked)).toBe('POLICY_DENIED');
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
});
