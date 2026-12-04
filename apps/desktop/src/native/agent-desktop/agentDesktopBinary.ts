// Adapted from lumos src/utils/computerUse/agentDesktopBinary.ts (lumos Community Source License 1.0, Copyright (c) 2026 lumos).
import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';

/**
 * 定位 OpenBuddy 随包的 `agent-desktop` CLI（20261204-cu）。
 *
 * 顺序：显式路径 → 开发期环境变量覆盖 → 安装包 `Resources/agent-desktop/` → 开发期暂存目录与 Cargo 产物。
 * 安装包只运行随包且已签名的二进制，开发覆盖在打包后被忽略。
 */
export type AgentDesktopBinaryOptions = {
  platform?: NodeJS.Platform;
  arch?: string;
  binaryPath?: string;
  projectRoot?: string;
  resourcesPath?: string;
  packaged?: boolean;
  exists?: (candidate: string) => boolean;
};

const ENV_OVERRIDE = 'OPENBUDDY_AGENT_DESKTOP_PATH';

export function agentDesktopFileName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'agent-desktop.exe' : 'agent-desktop';
}

function targetTriple(platform: NodeJS.Platform, arch: string): string | null {
  const cpu = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : null;
  if (!cpu) return null;
  if (platform === 'win32') return `${cpu}-pc-windows-msvc`;
  if (platform === 'linux') return `${cpu}-unknown-linux-gnu`;
  if (platform === 'darwin') return `${cpu}-apple-darwin`;
  return null;
}

function defaultExists(platform: NodeJS.Platform): (candidate: string) => boolean {
  return (candidate) => {
    try {
      if (!statSync(candidate).isFile()) return false;
      accessSync(candidate, platform === 'win32' ? constants.F_OK : constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
}

export function resolveAgentDesktopBinary(options: AgentDesktopBinaryOptions = {}): string | null {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const file = agentDesktopFileName(platform);
  const exists = options.exists ?? defaultExists(platform);
  if (options.binaryPath) return exists(options.binaryPath) ? path.resolve(options.binaryPath) : null;

  const packaged = options.packaged ?? false;
  const candidates: string[] = [];
  const override = process.env[ENV_OVERRIDE];
  if (!packaged && override) candidates.push(path.resolve(override));
  if (options.resourcesPath) candidates.push(path.join(options.resourcesPath, 'agent-desktop', file));
  if (!packaged) {
    const root = options.projectRoot ?? process.cwd();
    candidates.push(path.join(root, 'apps', 'desktop', 'resources', 'agent-desktop', file));
    const target = path.join(root, 'native', 'agent-desktop', 'target');
    const triple = targetTriple(platform, arch);
    for (const profile of ['release', 'debug']) {
      if (triple) candidates.push(path.join(target, triple, profile, file));
      candidates.push(path.join(target, profile, file));
    }
  }
  return candidates.find((candidate) => exists(candidate)) ?? null;
}
