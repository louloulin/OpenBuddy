import { describe, expect, it, vi } from 'vitest';
import { createAgentDesktopBridge } from '../src/native/agent-desktop/agentDesktopBridge.js';
import { AgentDesktopProcessError, type AgentDesktopProcessResult } from '../src/native/agent-desktop/agentDesktopProcess.js';

const ok = (command: string, data: Record<string, unknown> = {}) => ({ stdout: JSON.stringify({ ok: true, command, data }), stderr: '', exitCode: 0 });

function fixture(reply: (args: string[]) => Partial<AgentDesktopProcessResult> | Error = (args) => ok(args[0] === '--session' ? args[2]! : args[0]!)) {
  const calls: string[][] = [];
  const runner = vi.fn(async ({ args }: { args: string[] }) => {
    calls.push(args);
    const result = reply(args);
    if (result instanceof Error) throw result;
    return { stdout: '', stderr: '', exitCode: 0, ...result } as AgentDesktopProcessResult;
  });
  const bridge = createAgentDesktopBridge({ stateRoot: '/tmp/openbuddy-agent-desktop-test', resolveBinary: () => '/app/agent-desktop', runner, platform: 'darwin' });
  return { bridge, calls, runner };
}

describe('agent-desktop bridge', () => {
  it('maps the native status into an availability decision', async () => {
    const denied = fixture(() => ok('status', { supported_surfaces: ['window'], permissions: { accessibility: { state: 'denied' } } }));
    expect(await denied.bridge.status()).toMatchObject({ available: false, reason: 'accessibility_denied' });
    const empty = fixture(() => ok('status', { supported_surfaces: [] }));
    expect(await empty.bridge.status()).toMatchObject({ available: false, reason: 'accessibility_bus_unavailable' });
    const ready = fixture(() => ok('status', { supported_surfaces: ['window'], permissions: { accessibility: { state: 'granted' } } }));
    expect(await ready.bridge.status()).toMatchObject({ available: true, reason: null });
    const missing = createAgentDesktopBridge({ stateRoot: '/tmp/openbuddy-agent-desktop-test', resolveBinary: () => null });
    expect(await missing.status()).toMatchObject({ available: false, reason: 'binary_missing' });
  });

  it('gives each OpenBuddy session one native session and scopes every command to it', async () => {
    const { bridge, calls } = fixture((args) => (args[0] === 'session' ? ok('session', { session_id: 'native-1' }) : ok(args[2] ?? args[0]!)));
    await bridge.execute({ command: 'snapshot', args: ['--app', 'TextEdit'] }, 'session-a');
    await bridge.execute({ command: 'click', args: ['@s1:e2'] }, 'session-a');
    expect(calls.filter((args) => args[0] === 'session' && args[1] === 'start')).toHaveLength(1);
    const scoped = calls.filter((args) => args[0] === '--session' && args[2] !== 'cursor-overlay');
    expect(scoped).toHaveLength(2);
    for (const args of scoped) expect(args.slice(0, 2)).toEqual(['--session', 'native-1']);
    expect(scoped[0]!.slice(4)).toEqual(['snapshot', '--app', 'TextEdit']);
    expect(scoped[0]!.slice(2, 4)).toEqual(['--agent-id', 'session-a']);
  });

  it('owns screenshot and batch output paths and removes the artifacts afterwards', async () => {
    const { bridge, calls, runner } = fixture((args) => (args[0] === 'session' ? ok('session', { session_id: 'native-1' }) : ok(args[2] ?? args[0]!)));
    await bridge.execute({ command: 'screenshot', args: ['--app', 'TextEdit'] }, 'session-a');
    const shot = calls.at(-1)!;
    const output = shot.at(-1)!;
    expect(output).toMatch(/^\/tmp\/openbuddy-agent-desktop-test\/artifacts\/native-1\/.+\.png$/);
    await bridge.execute({ command: 'batch', args: [JSON.stringify([{ command: 'click', args: { ref: '@s1:e2' } }, { command: 'screenshot', args: { app: 'TextEdit' } }])] }, 'session-a');
    const entries = JSON.parse(calls.at(-1)!.at(-1)!);
    expect(entries.map((entry: { session: string }) => entry.session)).toEqual(['native-1', 'native-1']);
    expect(entries[1].args.output_path).toMatch(/\.png$/);
    const { existsSync } = await import('node:fs');
    expect(existsSync(output)).toBe(false);
    expect(runner).toHaveBeenCalled();
  });

  it('reports a dispatched command that lost its response as uncertain and never replays it', async () => {
    const { bridge, runner } = fixture((args) => (args[0] === 'session' ? ok('session', { session_id: 'native-1' }) : new AgentDesktopProcessError('lost', 'timeout', true)));
    const result = await bridge.execute({ command: 'click', args: ['@s1:e2'] }, 'session-a');
    const envelope = JSON.parse(result.content[0]!.text!);
    expect(envelope.error.disposition).toEqual({ delivery: 'delivery_uncertain', retry: 'unsafe' });
    expect(runner.mock.calls.filter(([request]) => request.args.includes('click'))).toHaveLength(1);
  });

  it('ends the native session on shutdown and refuses to dispatch afterwards', async () => {
    const { bridge, calls } = fixture((args) => (args[0] === 'session' ? ok('session', { session_id: 'native-1' }) : ok(args[2] ?? args[0]!)));
    await bridge.execute({ command: 'snapshot', args: ['--app', 'TextEdit'] }, 'session-a');
    await bridge.shutdown();
    expect(calls.some((args) => args.join(' ') === '--session native-1 session end native-1')).toBe(true);
    const after = await bridge.execute({ command: 'click', args: ['@s1:e2'] }, 'session-a');
    expect(JSON.parse(after.content[0]!.text!).error.code).toBe('ACTION_FAILED');
  });
});
