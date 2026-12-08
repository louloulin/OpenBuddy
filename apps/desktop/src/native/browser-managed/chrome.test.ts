// @vitest-environment node
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  buildChromeArgs,
  CHROME_REQUIRED_ARGS,
  chromeCandidates,
  findChrome,
  launchManagedChrome,
  parseDevToolsActivePort,
  waitForDevToolsActivePort,
} from './chrome.js';

function tempProfileDir(): string {
  return mkdtempSync(join(tmpdir(), 'openbuddy-chrome-'));
}

describe('parseDevToolsActivePort', () => {
  it('读取端口与浏览器级 ws 路径，忽略尾部空行和第三行', () => {
    const parsed = parseDevToolsActivePort('51234\n/devtools/browser/abc-123\nextra\n');
    expect(parsed).toEqual({ port: 51234, wsPath: '/devtools/browser/abc-123' });
  });

  it('兼容 CRLF 与行首尾空白', () => {
    expect(parseDevToolsActivePort(' 9222 \r\n /devtools/browser/x \r\n')).toEqual({
      port: 9222,
      wsPath: '/devtools/browser/x',
    });
  });

  it('拒绝缺失、非法端口或相对路径', () => {
    expect(parseDevToolsActivePort('')).toBeNull();
    expect(parseDevToolsActivePort('51234')).toBeNull();
    expect(parseDevToolsActivePort('0\n/devtools/browser/x')).toBeNull();
    expect(parseDevToolsActivePort('70000\n/devtools/browser/x')).toBeNull();
    expect(parseDevToolsActivePort('abc\n/devtools/browser/x')).toBeNull();
    expect(parseDevToolsActivePort('51234\ndevtools/browser/x')).toBeNull();
  });
});

describe('buildChromeArgs', () => {
  it('包含全部必需开关与独立 user-data-dir', () => {
    const args = buildChromeArgs({ profileDir: '/tmp/profile-1' });
    expect(args[0]).toBe('--user-data-dir=/tmp/profile-1');
    for (const flag of CHROME_REQUIRED_ARGS) expect(args).toContain(flag);
    expect(args).toContain('--remote-debugging-port=0');
    expect(args).toContain('--no-first-run');
    expect(args).toContain('--no-default-browser-check');
    expect(args).toContain('--disable-features=Translate');
    expect(args).not.toContain('--headless=new');
  });

  it('可选 headless 与额外参数，重复参数只保留一次', () => {
    const args = buildChromeArgs({
      profileDir: '/tmp/profile-2',
      headless: true,
      extraArgs: ['--mute-audio', '--mute-audio', ''],
    });
    expect(args).toContain('--headless=new');
    expect(args.filter((arg) => arg === '--mute-audio')).toHaveLength(1);
  });

  it('缺少 profileDir 时报错', () => {
    expect(() => buildChromeArgs({ profileDir: '  ' })).toThrow(/profile_dir_required/);
  });
});

describe('chrome 定位', () => {
  it('OPENBUDDY_CHROME_PATH 优先，并回退到常见路径', () => {
    const candidates = chromeCandidates({
      platform: 'darwin',
      env: { OPENBUDDY_CHROME_PATH: '/opt/custom/chrome' },
      home: '/Users/tester',
    });
    expect(candidates[0]).toBe('/opt/custom/chrome');
    expect(candidates).toContain('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    expect(candidates).toContain('/Applications/Chromium.app/Contents/MacOS/Chromium');
  });

  it('findChrome 返回首个存在的候选，否则 null', () => {
    const env = { OPENBUDDY_CHROME_PATH: '/opt/custom/chrome' };
    expect(findChrome({ platform: 'darwin', env, exists: (p) => p === '/opt/custom/chrome' })).toBe(
      '/opt/custom/chrome',
    );
    expect(findChrome({ platform: 'linux', env: {}, exists: () => false })).toBeNull();
  });

  it('linux 候选包含 google-chrome / chromium 常见位置', () => {
    const candidates = chromeCandidates({ platform: 'linux', env: {} });
    expect(candidates).toContain('/usr/bin/google-chrome');
    expect(candidates).toContain('/usr/bin/chromium');
  });

  it('win32 候选来自 PROGRAMFILES / LOCALAPPDATA', () => {
    const candidates = chromeCandidates({
      platform: 'win32',
      env: { PROGRAMFILES: 'C:\\PF', LOCALAPPDATA: 'C:\\LA' },
    });
    expect(candidates.some((p) => p.startsWith('C:\\PF'))).toBe(true);
    expect(candidates.some((p) => p.startsWith('C:\\LA'))).toBe(true);
  });
});

describe('waitForDevToolsActivePort', () => {
  it('轮询直到文件可解析', async () => {
    let calls = 0;
    const parsed = await waitForDevToolsActivePort('/tmp/profile', {
      timeoutMs: 1000,
      readFile: () => {
        calls += 1;
        if (calls < 3) throw new Error('ENOENT');
        return '43210\n/devtools/browser/late\n';
      },
      delay: async () => undefined,
    });
    expect(parsed).toEqual({ port: 43210, wsPath: '/devtools/browser/late' });
    expect(calls).toBe(3);
  });

  it('超时后抛 devtools_active_port_timeout', async () => {
    await expect(
      waitForDevToolsActivePort('/tmp/profile', {
        timeoutMs: 0,
        readFile: () => {
          throw new Error('ENOENT');
        },
        delay: async () => undefined,
      }),
    ).rejects.toThrow(/devtools_active_port_timeout/);
  });

  it('abort 返回错误时立即中止', async () => {
    await expect(
      waitForDevToolsActivePort('/tmp/profile', {
        readFile: () => '',
        abort: () => new Error('chrome_exited: boom'),
      }),
    ).rejects.toThrow(/chrome_exited/);
  });
});

class FakeChild extends EventEmitter {
  pid = 4242;
  killed: Array<NodeJS.Signals | number | undefined> = [];
  kill(signal?: NodeJS.Signals | number) {
    this.killed.push(signal);
    queueMicrotask(() => this.emit('exit', 0, signal === 'SIGKILL' ? 'SIGKILL' : null));
    return true;
  }
}

describe('launchManagedChrome', () => {
  it('启动后读取 DevToolsActivePort 并生成 wsUrl；stop 先 SIGTERM', async () => {
    const profileDir = tempProfileDir();
    writeFileSync(join(profileDir, 'DevToolsActivePort'), '50001\n/devtools/browser/fake\n');
    const child = new FakeChild();
    let spawnedArgs: string[] | undefined;
    const launch = await launchManagedChrome({
      chromePath: '/fake/chrome',
      profileDir,
      spawn: ((_file: string, args: string[]) => {
        spawnedArgs = args;
        return child as unknown as ChildProcess;
      }) as unknown as typeof import('node:child_process').spawn,
    });

    expect(spawnedArgs?.[0]).toBe(`--user-data-dir=${profileDir}`);
    expect(launch.port).toBe(50001);
    expect(launch.wsPath).toBe('/devtools/browser/fake');
    expect(launch.wsUrl).toBe('ws://127.0.0.1:50001/devtools/browser/fake');
    expect(launch.pid).toBe(4242);

    await launch.stop(1000);
    expect(child.killed).toContain('SIGTERM');
    expect(launch.exited).toBe(true);
  });

  it('启动即退出时拒绝并清理进程', async () => {
    const profileDir = tempProfileDir();
    const child = new FakeChild();
    const spawnFn = ((_file: string) => {
      setTimeout(() => child.emit('exit', 1, null), 0);
      return child as unknown as ChildProcess;
    }) as unknown as typeof import('node:child_process').spawn;

    await expect(
      launchManagedChrome({ chromePath: '/fake/chrome', profileDir, spawn: spawnFn, timeoutMs: 2000 }),
    ).rejects.toThrow(/chrome_exited/);
    expect(child.killed).toContain('SIGKILL');
  });

  it('未找到 Chrome 时抛 chrome_not_found', async () => {
    await expect(
      launchManagedChrome({ profileDir: tempProfileDir(), findChrome: () => null }),
    ).rejects.toThrow(/chrome_not_found/);
  });
});
