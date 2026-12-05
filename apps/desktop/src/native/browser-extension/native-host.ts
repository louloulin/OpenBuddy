import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

/**
 * Chrome native messaging 宿主的安装与发现文件（20261206 BR-4）。
 *
 * Chrome 只会把 native messaging 交给操作系统登记过的可执行文件。OpenBuddy 是 Electron，
 * 所以登记的是一段 `ELECTRON_RUN_AS_NODE=1 <electron> <shim>` 的启动脚本；脚本本身在
 * `resources/browser-extension/` 下随包分发。**扩展永远不能被静默安装**——这里只登记
 * native host，扩展仍需用户在 `chrome://extensions` 里手动加载。
 */

/** 未打包开发时的扩展 ID（由 manifest.key 固定），与商店上架后的正式 ID 并列白名单。 */
export const OPENBUDDY_EXTENSION_ID = 'dffcmmmejmhpnboodhhfflcdlbhighii';
export const OPENBUDDY_NATIVE_HOST_NAME = 'com.openbuddy.chrome';

export interface NativeHostPaths {
  /** 发现文件（垫片读取它拿到套接字与 token）。 */
  discoveryFile: string;
  /** Chrome 读取的 native host 清单。 */
  manifestFile: string;
  /** 生成的启动脚本。 */
  launcherFile: string;
}

/** 桌面端在各平台登记 native host 的位置。 */
export function nativeHostPaths(userData: string, home = homedir()): NativeHostPaths {
  const discoveryFile = join(userData, 'browser-extension', 'host.json');
  const launcherFile = join(userData, 'browser-extension', `openbuddy-native-host${process.platform === 'win32' ? '.cmd' : '.sh'}`);
  let manifestFile: string;
  switch (process.platform) {
    case 'darwin':
      manifestFile = join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts', `${OPENBUDDY_NATIVE_HOST_NAME}.json`);
      break;
    case 'win32':
      manifestFile = join(process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'OpenBuddy', 'browser-extension', `${OPENBUDDY_NATIVE_HOST_NAME}.json`);
      break;
    default:
      manifestFile = join(home, '.config', 'google-chrome', 'NativeMessagingHosts', `${OPENBUDDY_NATIVE_HOST_NAME}.json`);
      break;
  }
  return { discoveryFile, manifestFile, launcherFile };
}

/** 垫片脚本的实际位置：打包后随 resources 分发，开发时从仓库里取。 */
export function resolveShimPath(packaged: boolean, resourcesPath: string, appPath: string): string {
  return packaged
    ? join(resourcesPath, 'browser-extension-host', 'openbuddy-native-host.cjs')
    : join(appPath, 'apps', 'desktop', 'resources', 'browser-extension', 'openbuddy-native-host.cjs');
}

/** 写入发现文件：垫片靠它找到桌面主进程。 */
export function writeDiscoveryFile(file: string, socketPath: string, token: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ socketPath, token, protocolVersion: 1 }, null, 2), { mode: 0o600 });
}

export function createBridgeToken(): string {
  return randomBytes(24).toString('hex');
}

/**
 * 生成启动脚本。Electron 二进制以 `ELECTRON_RUN_AS_NODE=1` 运行纯 Node 脚本，
 * 这样不需要在系统里额外装 Node，也不会引入 PATH 依赖。
 */
function writeLauncher(file: string, electronPath: string, shimPath: string, discoveryFile: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') {
    writeFileSync(file, `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${electronPath}" "${shimPath}" "${discoveryFile}"\r\n`, 'utf8');
    return;
  }
  writeFileSync(file, `#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec "${electronPath}" "${shimPath}" "${discoveryFile}"\n`, 'utf8');
  chmodSync(file, 0o755);
}

/**
 * 登记 native host。返回实际写入的路径，供设置页展示与排障。
 * 只写清单与启动脚本，不触碰 Chrome 扩展本身。
 */
export function installNativeHost(options: {
  paths: NativeHostPaths;
  electronPath: string;
  shimPath: string;
  extensionIds?: string[];
}): { manifestFile: string; launcherFile: string; discoveryFile: string } {
  const { paths, electronPath, shimPath } = options;
  if (!existsSync(shimPath)) throw new Error(`native host 垫片缺失：${shimPath}`);
  writeLauncher(paths.launcherFile, electronPath, shimPath, paths.discoveryFile);
  const ids = options.extensionIds?.length ? options.extensionIds : [OPENBUDDY_EXTENSION_ID];
  const manifest = {
    name: OPENBUDDY_NATIVE_HOST_NAME,
    description: 'OpenBuddy 浏览器扩展的本机宿主',
    path: paths.launcherFile,
    type: 'stdio',
    allowed_origins: ids.map((id) => `chrome-extension://${id}/`),
  };
  mkdirSync(dirname(paths.manifestFile), { recursive: true, mode: 0o700 });
  writeFileSync(paths.manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { manifestFile: paths.manifestFile, launcherFile: paths.launcherFile, discoveryFile: paths.discoveryFile };
}

export interface NativeHostStatus {
  installed: boolean;
  manifestFile: string;
  launcherFile: string;
  discoveryFile: string;
  /** 清单里的 path 是否指向当前运行的应用。 */
  current: boolean;
}

/** 读取当前登记状态，供设置页展示。 */
export function nativeHostStatus(paths: NativeHostPaths, electronPath: string, shimPath: string): NativeHostStatus {
  let installed = false;
  let current = false;
  try {
    const raw = JSON.parse(readFileSync(paths.manifestFile, 'utf8')) as { path?: string };
    installed = true;
    current = raw.path === paths.launcherFile && existsSync(shimPath);
  } catch {
    installed = false;
  }
  return { installed, current, manifestFile: paths.manifestFile, launcherFile: paths.launcherFile, discoveryFile: paths.discoveryFile };
}
