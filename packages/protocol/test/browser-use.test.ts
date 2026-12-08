import { describe, expect, it } from 'vitest';
import {
  BROWSER_USE_MODEL_COMMANDS,
  BROWSER_USE_OBSERVE_COMMANDS,
  assertNavigableUrl,
  browserUseInputSchema,
  parseBrowserRef,
  parseBrowserUseInput,
  resolveBrowserBackend,
} from '../src/browser-use';
import type { BrowserBackend, BrowserPolicy, BrowserUseCommand } from '../src/browser-use';
import { BROWSER_POLICIES, DEFAULT_BROWSER_POLICY, toBrowserBackendAvailability } from '../src/browser-backend';
import type { BrowserBackendStatus } from '../src/browser-backend';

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

/** 独立于实现的期望值：用来把矩阵钉在规格上，而不是照抄被测逻辑。 */
function expectedBackend(
  policy: BrowserPolicy,
  extension: boolean,
  managed: boolean,
  command: BrowserUseCommand,
): BrowserBackend | null {
  if (extension) return 'extension';
  if (policy === 'required') return null;
  if (policy === 'preferred') {
    const readOnly = (BROWSER_USE_OBSERVE_COMMANDS as readonly string[]).includes(command);
    return readOnly && managed ? 'managed' : null;
  }
  return managed ? 'managed' : null;
}

describe('browser backend resolution (BR-3 / BR-5)', () => {
  it('keeps the default policy fail-closed on the extension', () => {
    expect(DEFAULT_BROWSER_POLICY).toBe('required');
    expect(BROWSER_POLICIES).toEqual(['required', 'preferred', 'allow-cdp']);
    expect(resolveBrowserBackend('status', undefined, { extension: true, managed: false }).backend).toBe('extension');
    expect(resolveBrowserBackend('status', undefined, { extension: false, managed: true }).backend).toBeNull();
    expect(resolveBrowserBackend('navigate', undefined, { extension: false, managed: true }).backend).toBeNull();
  });

  it('covers the full policy x availability x command matrix', () => {
    for (const policy of BROWSER_POLICIES) {
      for (const extension of [true, false]) {
        for (const managed of [true, false]) {
          for (const command of BROWSER_USE_MODEL_COMMANDS) {
            const expected = expectedBackend(policy, extension, managed, command);
            const decision = resolveBrowserBackend(command, policy, { extension, managed });
            expect(
              decision.backend,
              `policy=${policy} extension=${extension} managed=${managed} command=${command}`,
            ).toBe(expected);
            // 正常走扩展时不需要 explanation；拒绝和回退都必须带原因。
            if (expected !== 'extension') {
              expect(decision.reason, `reason for ${policy}/${command}`).toBeTruthy();
            }
          }
        }
      }
    }
  });

  it('never falls back to managed for write actions under "preferred"', () => {
    for (const command of ['navigate', 'claim', 'act', 'stop'] as const) {
      const decision = resolveBrowserBackend(command, 'preferred', { extension: false, managed: true });
      expect(decision.backend).toBeNull();
      expect(decision.reason).toMatch(/read-only|preferred/);
    }
  });

  it('falls back to managed for write actions under "allow-cdp"', () => {
    for (const command of BROWSER_USE_MODEL_COMMANDS) {
      expect(resolveBrowserBackend(command, 'allow-cdp', { extension: false, managed: true }).backend).toBe('managed');
    }
    expect(resolveBrowserBackend('navigate', 'allow-cdp', { extension: true, managed: true }).backend).toBe('extension');
  });

  it('treats an unknown persisted policy as "required" instead of degrading', () => {
    const unknown = 'yolo' as BrowserPolicy;
    expect(resolveBrowserBackend('snapshot', unknown, { extension: false, managed: true }).backend).toBeNull();
    expect(resolveBrowserBackend('snapshot', unknown, { extension: true, managed: true }).backend).toBe('extension');
  });

  it('derives availability from backend status without policy decisions', () => {
    const status: BrowserBackendStatus = {
      extension: { available: true },
      managed: { available: false, reason: 'not installed', installed: false, running: false },
    };
    expect(toBrowserBackendAvailability(status)).toEqual({ extension: true, managed: false });
  });
});
