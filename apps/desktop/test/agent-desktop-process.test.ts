import { describe, expect, it } from 'vitest';
import { AgentDesktopProcessError, runAgentDesktopProcess } from '../src/native/agent-desktop/agentDesktopProcess.js';

/**
 * 进程层的真实行为（20261204-cu）：用真实的子进程验证中止、超时与派发前取消。
 * 不 mock spawn——被杀掉的进程与退出码就是被测对象。
 */
const sleep = process.platform === 'win32' ? undefined : '/bin/sleep';
const request = (overrides: Partial<Parameters<typeof runAgentDesktopProcess>[0]> = {}) => ({
  binaryPath: sleep!,
  args: ['8'],
  cwd: process.cwd(),
  env: process.env,
  timeoutMs: 30_000,
  maxOutputBytes: 1024 * 1024,
  ...overrides,
});

describe.skipIf(!sleep)('agent-desktop process runner (real child processes)', () => {
  it('kills a running command on abort and reports that it may already have acted', async () => {
    const controller = new AbortController();
    const startedAt = Date.now();
    const pending = runAgentDesktopProcess(request({ signal: controller.signal }));
    setTimeout(() => controller.abort(), 200);
    await expect(pending).rejects.toMatchObject({ name: 'AgentDesktopProcessError', reason: 'aborted', dispatched: true });
    expect(Date.now() - startedAt).toBeLessThan(4000);
  });

  it('kills a command that exceeds its deadline', async () => {
    await expect(runAgentDesktopProcess(request({ timeoutMs: 200 }))).rejects.toMatchObject({ reason: 'timeout', dispatched: true });
  });

  it('never starts a process for a signal that is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(runAgentDesktopProcess(request({ signal: controller.signal }))).rejects.toMatchObject({ reason: 'aborted', dispatched: false });
  });

  it('returns stdout and the exit code of a command that finishes', async () => {
    const result = await runAgentDesktopProcess(request({ args: ['0'] }));
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('');
  });

  it('reports a missing binary as a spawn failure', async () => {
    await expect(runAgentDesktopProcess(request({ binaryPath: '/nonexistent/agent-desktop' }))).rejects.toBeInstanceOf(AgentDesktopProcessError);
  });
});
