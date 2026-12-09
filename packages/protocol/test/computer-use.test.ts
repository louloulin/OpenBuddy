import { describe, expect, it } from 'vitest';
import {
  COMPUTER_USE_MODEL_COMMANDS,
  computerUseBatchTargets,
  computerUseTarget,
  computerUseTextLength,
  parseComputerUseInput,
} from '../src/computer-use';

describe('computer use protocol', () => {
  it('accepts an observation command and rejects host-owned commands', () => {
    expect(parseComputerUseInput({ command: 'snapshot', args: ['--app', 'TextEdit', '-i'] })).toEqual({
      command: 'snapshot',
      args: ['--app', 'TextEdit', '-i'],
    });
    for (const command of ['session', 'status', 'permissions', 'cursor-overlay', 'trace', 'skills', 'launch', 'close-app', 'clipboard-get', 'key-down', 'mouse-up']) {
      expect(() => parseComputerUseInput({ command })).toThrow(/not available/);
    }
    expect(COMPUTER_USE_MODEL_COMMANDS).toContain('click');
    expect(COMPUTER_USE_MODEL_COMMANDS).not.toContain('session');
  });

  it('rejects host-managed flags, output paths and malformed arguments', () => {
    for (const args of [['--session', 'x'], ['--headed'], ['--agent-id=main'], ['--trace', '/tmp/t.jsonl'], ['--screenshot', '/tmp/a.html'], ['--debug']]) {
      expect(() => parseComputerUseInput({ command: 'snapshot', args })).toThrow(/managed by OpenBuddy/);
    }
    expect(() => parseComputerUseInput({ command: 'screenshot', args: ['/tmp/out.png'] })).toThrow(/output path/);
    expect(() => parseComputerUseInput({ command: 'click', args: ['@s1:e2', '\0'] })).toThrow(/NUL/);
    expect(() => parseComputerUseInput({ command: 'click', args: 'not-an-array' })).toThrow(/array/);
    expect(() => parseComputerUseInput({ command: 'click', args: ['@s1:e2'], headed: true })).toThrow(/unknown field/);
    expect(() => parseComputerUseInput({ command: 'nope' })).toThrow(/not available/);
  });

  it('normalizes the batch ref alias to the native ref_id field', () => {
    const parsed = parseComputerUseInput({ command: 'batch', args: [JSON.stringify([{ command: 'click', args: { ref: '@s1:e2' } }, { command: 'type', args: { ref_id: '@s1:e3', text: 'hi' } }])] });
    const entries = JSON.parse(parsed.args![0]!) as Array<{ args: Record<string, unknown> }>;
    expect(entries[0]!.args).toEqual({ ref_id: '@s1:e2' });
    expect(entries[1]!.args).toEqual({ ref_id: '@s1:e3', text: 'hi' });
    // The resolved targets must see the native field, not the alias.
    expect(computerUseBatchTargets(parsed)).toEqual([
      { command: 'click', target: { ref: '@s1:e2' } },
      { command: 'type', target: { ref: '@s1:e3' } },
    ]);
  });

  it('validates a whole batch before anything runs', () => {
    const entry = (command: string, args: Record<string, unknown> = {}) => ({ command, args });
    expect(parseComputerUseInput({ command: 'batch', args: [JSON.stringify([entry('click', { ref: '@s1:e2' }), entry('type', { ref: '@s1:e3', text: 'hi' })])] }).command).toBe('batch');
    for (const entries of [
      [entry('click', { ref: '@s1:e2' }), entry('session', { action: 'start' })],
      [entry('click', { ref: '@s1:e2' }), entry('batch', {})],
      [entry('click', { ref: '@s1:e2', session: 'other' })],
      [entry('click', { ref: '@s1:e2', headed: true })],
      [entry('screenshot', { output_path: '/tmp/x.png' })],
      Array.from({ length: 65 }, () => entry('click', { ref: '@s1:e2' })),
    ]) {
      expect(() => parseComputerUseInput({ command: 'batch', args: [JSON.stringify(entries)] })).toThrow();
    }
    expect(() => parseComputerUseInput({ command: 'batch', args: ['{not json'] })).toThrow(/JSON array/);
    // The native runtime caps a batch at 64 entries; 64 is accepted, 65 is refused here first.
    expect(parseComputerUseInput({ command: 'batch', args: [JSON.stringify(Array.from({ length: 64 }, () => entry('click', { ref: '@s1:e2' })))] }).command).toBe('batch');
    expect(() => parseComputerUseInput({ command: 'batch', args: [JSON.stringify(Array.from({ length: 65 }, () => entry('click', { ref: '@s1:e2' })))] })).toThrow(/64/);
  });

  it('counts only the typed text, skipping flag values and snapshot refs', () => {
    expect(computerUseTextLength('type', ['--app', 'TextEdit', 'hello'])).toBe(5);
    expect(computerUseTextLength('type', ['@s8f3k2p9:e8', 'hello world'])).toBe(11);
    expect(computerUseTextLength('set-value', ['--ref', '@s8f3k2p9:e8', 'hello'])).toBe(5);
    expect(computerUseTextLength('click', ['@s8f3k2p9:e8'])).toBeUndefined();
  });

  it('resolves the target of a command from its app, window or qualified ref', () => {
    expect(computerUseTarget(parseComputerUseInput({ command: 'snapshot', args: ['--app', 'TextEdit'] }))).toEqual({ app: 'TextEdit' });
    expect(computerUseTarget(parseComputerUseInput({ command: 'snapshot', args: ['--app=TextEdit', '--window-id', 'w-1'] }))).toEqual({ app: 'TextEdit', windowId: 'w-1' });
    expect(computerUseTarget(parseComputerUseInput({ command: 'click', args: ['@s8f3k2p9:e8'] }))).toEqual({ ref: '@s8f3k2p9:e8' });
    expect(computerUseTarget(parseComputerUseInput({ command: 'type', args: ['@s8f3k2p9:e8', 'hello world'] }))).toEqual({ ref: '@s8f3k2p9:e8' });
    expect(computerUseTarget(parseComputerUseInput({ command: 'press', args: ['--app', 'TextEdit', 'return'] }))).toEqual({ app: 'TextEdit' });
    expect(computerUseTarget(parseComputerUseInput({ command: 'press', args: ['return'] }))).toEqual({});
    expect(computerUseTarget(parseComputerUseInput({ command: 'click', args: ['e8'] }))).toEqual({ invalidRef: 'e8' });
  });
});
