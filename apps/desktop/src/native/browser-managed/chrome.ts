import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * 受管 Chrome 的生命周期（20261207 BR-3 受管后端）。
 *
 * 与扩展后端不同，受管后端启动一个独立的 Chrome 实例：专用 user-data-dir、
 * 系统分配的调试端口（`--remote-debugging-port=0`），端口与 WebSocket 路径由
 * Chrome 写进 `<profileDir>/DevToolsActivePort`。这里只管进程与端点发现，
 * 不实现任何浏览器动作（那是 CDP 客户端与后端的事）。
 *
 * 日志约定：只记录事件名与进程号，不打印用户访问的 URL。
 */

/** Chrome 启动时必须带的开关；顺序稳定，便于测试与排障。 */
export const CHROME_REQUIRED_ARGS = [
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-features=Translate',
  '--remote-debugging-port=0',
] as const;

export interface ChromeCandidateOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
}

/**
 * 各平台常见 Chrome/Chromium 可执行文件路径（按优先级）。
 * `OPENBUDDY_CHROME_PATH` 永远排第一，供用户指定非标准安装。
 */
export function chromeCandidates(options: ChromeCandidateOptions = {}): string[] {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const candidates: string[] = [];

  const override = env.OPENBUDDY_CHROME_PATH?.trim();
  if (override) candidates.push(override);

  if (platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    );
  } else if (platform === 'win32') {
    const programFiles = env.PROGRAMFILES ?? 'C:\\Program Files';
    const programFilesX86 = env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)';
    const localAppData = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
    candidates.push(
      join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
    );
  }

  return [...new Set(candidates)];
}

export interface FindChromeOptions extends ChromeCandidateOptions {
  /** 注入存在性判断（测试用）。 */
  exists?: (path: string) => boolean;
}

/** 返回第一个存在的 Chrome/Chromium；都不存在时返回 null。 */
export function findChrome(options: FindChromeOptions = {}): string | null {
  const exists = options.exists ?? existsSync;
  for (const candidate of chromeCandidates(options)) {
    if (exists(candidate)) return candidate;
  }
  return null;
}

export interface ChromeArgsOptions {
  profileDir: string;
  /** 无头模式（`--headless=new`）；默认 false，用户能看到受管窗口。 */
  headless?: boolean;
  extraArgs?: readonly string[];
}

/** 构造受管 Chrome 的启动参数（纯函数）。 */
export function buildChromeArgs(options: ChromeArgsOptions): string[] {
  const profileDir = options.profileDir?.trim();
  if (!profileDir) throw new Error('profile_dir_required: 受管 Chrome 需要独立的 user-data-dir');
  const args = [`--user-data-dir=${profileDir}`, ...CHROME_REQUIRED_ARGS];
  if (options.headless) args.push('--headless=new');
  for (const extra of options.extraArgs ?? []) {
    const value = extra.trim();
    if (value && !args.includes(value)) args.push(value);
  }
  return args;
}

export interface DevToolsActivePort {
  port: number;
  /** `/devtools/browser/<id>`。 */
  wsPath: string;
}

/**
 * 解析 `DevToolsActivePort`：第一行端口，第二行浏览器级 WebSocket 路径。
 * 文件可能带尾部空行或第三行（target id），一律忽略。
 */
export function parseDevToolsActivePort(content: string): DevToolsActivePort | null {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 2) return null;
  const port = Number(lines[0]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const wsPath = lines[1];
  if (!wsPath.startsWith('/')) return null;
  return { port, wsPath };
}

export interface DevToolsPortWaitOptions {
  timeoutMs?: number;
  intervalMs?: number;
  /** 注入文件读取（测试用）；默认同步读 UTF-8。 */
  readFile?: (path: string) => string;
  /** 注入等待（测试用）。 */
  delay?: (ms: number) => Promise<void>;
  /** 每次轮询前调用；返回错误则中止等待（进程已退出等）。 */
  abort?: () => Error | null;
}

const defaultDelay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 轮询 `DevToolsActivePort` 直到可解析；超时或中止时抛错。 */
export async function waitForDevToolsActivePort(
  profileDir: string,
  options: DevToolsPortWaitOptions = {},
): Promise<DevToolsActivePort> {
  const timeoutMs = options.timeoutMs ?? 15000;
  const intervalMs = options.intervalMs ?? 100;
  const readFile = options.readFile ?? ((path: string) => readFileSync(path, 'utf8'));
  const delay = options.delay ?? defaultDelay;
  const file = join(profileDir, 'DevToolsActivePort');
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const abort = options.abort?.();
    if (abort) throw abort;
    try {
      const parsed = parseDevToolsActivePort(readFile(file));
      if (parsed) return parsed;
    } catch {
      // 文件尚未写出或正被 Chrome 重写：继续轮询。
    }
    if (Date.now() >= deadline) {
      throw new Error('devtools_active_port_timeout: 等待受管 Chrome 调试端口超时');
    }
    await delay(intervalMs);
  }
}

export interface ManagedChromeExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface ManagedChrome {
  readonly chromePath: string;
  readonly pid: number | undefined;
  readonly port: number;
  readonly wsPath: string;
  /** `ws://127.0.0.1:<port><wsPath>`。 */
  readonly wsUrl: string;
  readonly exited: boolean;
  /** SIGTERM → 超时 SIGKILL；已退出时直接返回。 */
  stop(timeoutMs?: number): Promise<void>;
  /** 退出/异常回调；返回取消函数。 */
  onExit(listener: (exit: ManagedChromeExit) => void): () => void;
  /** 进程退出结果（含启动失败）。 */
  whenExited(): Promise<ManagedChromeExit>;
}

interface ExitTracker {
  readonly exited: boolean;
  readonly info: ManagedChromeExit | null;
  readonly spawnError: Error | null;
  onExit(listener: (exit: ManagedChromeExit) => void): () => void;
  whenExited(): Promise<ManagedChromeExit>;
}

function trackExit(child: ChildProcess): ExitTracker {
  let settled = false;
  let info: ManagedChromeExit | null = null;
  let spawnError: Error | null = null;
  const listeners = new Set<(exit: ManagedChromeExit) => void>();
  let resolve!: (exit: ManagedChromeExit) => void;
  const promise = new Promise<ManagedChromeExit>((done) => {
    resolve = done;
  });

  const settle = (exit: ManagedChromeExit) => {
    if (settled) return;
    settled = true;
    info = exit;
    resolve(exit);
    for (const listener of listeners) {
      try {
        listener(exit);
      } catch {
        // 回调异常不能影响 Chrome 生命周期。
      }
    }
  };

  child.once('exit', (code, signal) => settle({ code, signal }));
  child.once('error', (error) => {
    spawnError = error;
    settle({ code: null, signal: null });
  });

  return {
    get exited() {
      return settled;
    },
    get info() {
      return info;
    },
    get spawnError() {
      return spawnError;
    },
    onExit(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    whenExited() {
      return promise;
    },
  };
}

async function waitForExit(tracker: ExitTracker, timeoutMs: number): Promise<boolean> {
  if (tracker.exited) return true;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([tracker.whenExited().then(() => true), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface ChromeLaunchOptions {
  /** 已解析的可执行文件路径；缺省时自动查找。 */
  chromePath?: string;
  profileDir: string;
  headless?: boolean;
  extraArgs?: readonly string[];
  /** 等待 DevToolsActivePort 的超时（默认 15s）。 */
  timeoutMs?: number;
  /** 注入 spawn（测试用）。 */
  spawn?: typeof nodeSpawn;
  /** 注入可执行文件查找（测试用）。 */
  findChrome?: () => string | null;
  log?: (event: string, data: Record<string, unknown>) => void;
}

/** 启动受管 Chrome 并等待其暴露 CDP 端点。 */
export async function launchManagedChrome(options: ChromeLaunchOptions): Promise<ManagedChrome> {
  const chromePath = options.chromePath ?? (options.findChrome ?? (() => findChrome()))();
  if (!chromePath) {
    throw new Error('chrome_not_found: 未找到 Chrome/Chromium；可通过 OPENBUDDY_CHROME_PATH 指定');
  }

  const args = buildChromeArgs({
    profileDir: options.profileDir,
    headless: options.headless,
    extraArgs: options.extraArgs,
  });
  const spawn = options.spawn ?? nodeSpawn;
  const child = spawn(chromePath, args, { stdio: 'ignore' });
  const tracker = trackExit(child);

  let activePort: DevToolsActivePort;
  try {
    activePort = await waitForDevToolsActivePort(options.profileDir, {
      timeoutMs: options.timeoutMs,
      abort: () => {
        if (!tracker.exited) return null;
        const reason = tracker.spawnError?.message ?? `code=${tracker.info?.code ?? 'null'}`;
        return new Error(`chrome_exited: 受管 Chrome 启动后退出了（${reason}）`);
      },
    });
  } catch (error) {
    try {
      child.kill('SIGKILL');
    } catch {
      // 进程可能已退出。
    }
    throw error;
  }

  options.log?.('chrome.spawned', { pid: child.pid ?? null, port: activePort.port });

  return {
    chromePath,
    pid: child.pid,
    port: activePort.port,
    wsPath: activePort.wsPath,
    wsUrl: `ws://127.0.0.1:${activePort.port}${activePort.wsPath}`,
    get exited() {
      return tracker.exited;
    },
    async stop(timeoutMs = 5000) {
      if (tracker.exited) return;
      try {
        child.kill('SIGTERM');
      } catch {
        // 进程可能已退出。
      }
      if (await waitForExit(tracker, timeoutMs)) return;
      try {
        child.kill('SIGKILL');
      } catch {
        // 进程可能已退出。
      }
      await waitForExit(tracker, 2000);
    },
    onExit(listener) {
      return tracker.onExit(listener);
    },
    whenExited() {
      return tracker.whenExited();
    },
  };
}
