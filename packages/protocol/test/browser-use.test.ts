import { describe, expect, it } from 'vitest';
import {
  BROWSER_USE_MODEL_COMMANDS,
  assertNavigableUrl,
  browserUseInputSchema,
  parseBrowserRef,
  parseBrowserUseInput,
} from '../src/browser-use';

describe('browser use protocol', () => {
  it('exposes only high-level actions and never raw CDP', () => {
    expect(BROWSER_USE_MODEL_COMMANDS).toContain('snapshot');
    expect(BROWSER_USE_MODEL_COMMANDS).toContain('act');
    expect(BROWSER_USE_MODEL_COMMANDS).not.toContain('debugger.sendCommand');
    expect(BROWSER_USE_MODEL_COMMANDS).not.toContain('raw_cdp');
    expect(BROWSER_USE_MODEL_COMMANDS).not.toContain('evaluate');
    const properties = Object.keys((browserUseInputSchema().properties ?? {}) as Record<string, unknown>);
    expect(properties).toEqual(['command', 'url', 'tabId', 'ref', 'action', 'value', 'kind', 'since']);
  });

  it('rejects unknown commands, fields and actions', () => {
    expect(() => parseBrowserUseInput({ command: 'nope' })).toThrow(/not available/);
    expect(() => parseBrowserUseInput({ command: 'snapshot', extra: 1 })).toThrow(/unknown field/);
    expect(() => parseBrowserUseInput({ command: 'act', ref: 't1.f0.r1', action: 'evaluate' })).toThrow(/supported page actions/);
    expect(() => parseBrowserUseInput({ command: 'observe', kind: 'cookies' })).toThrow(/observation channel/);
  });

  it('requires the arguments each command actually needs', () => {
    expect(() => parseBrowserUseInput({ command: 'navigate' })).toThrow(/requires a url/);
    expect(() => parseBrowserUseInput({ command: 'act', ref: 't1.f0.r1' })).toThrow(/requires an action/);
    expect(() => parseBrowserUseInput({ command: 'act', action: 'click' })).toThrow(/requires a ref/);
    expect(() => parseBrowserUseInput({ command: 'observe' })).toThrow(/requires a kind/);
    expect(() => parseBrowserUseInput({ command: 'stop' })).toThrow(/requires a tabId/);
    expect(() => parseBrowserUseInput({ command: 'claim' })).toThrow(/requires a tabId/);
  });

  it('only opens http and https targets', () => {
    expect(parseBrowserUseInput({ command: 'navigate', url: 'https://example.com/a?b=1' }).url).toBe('https://example.com/a?b=1');
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'chrome://settings', 'not a url']) {
      expect(() => parseBrowserUseInput({ command: 'navigate', url })).toThrow();
    }
    expect(() => assertNavigableUrl('ftp://example.com')).toThrow(/http and https/);
  });

  it('parses stable references and rejects malformed ones', () => {
    expect(parseBrowserRef('t12.f0.r4')).toEqual({ tabId: 12, frameId: 0, ref: 4 });
    expect(parseBrowserRef('t12.f3.r0')).toEqual({ tabId: 12, frameId: 3, ref: 0 });
    for (const value of ['12', 't12.f0', 't12.f0.r', 'x1.f0.r1', 't-1.f0.r1', 't1.f0.r1.extra']) {
      expect(parseBrowserRef(value)).toBeUndefined();
      expect(() => parseBrowserUseInput({ command: 'act', ref: value, action: 'click' })).toThrow(/t1\.f0\.r3/);
    }
  });

  it('caps the sizes of model-supplied values', () => {
    expect(() => parseBrowserUseInput({ command: 'act', ref: 't1.f0.r1', action: 'fill', value: 'x'.repeat(9000) })).toThrow(/length limit/);
    expect(() => parseBrowserUseInput({ command: 'act', ref: 't1.f0.r1', action: 'fill', value: 'a\0b' })).toThrow(/NUL/);
    expect(() => parseBrowserUseInput({ command: 'observe', kind: 'console', since: -1 })).toThrow(/timestamp/);
    expect(() => parseBrowserUseInput({ command: 'snapshot', tabId: 1.5 })).toThrow(/integer/);
  });
});
