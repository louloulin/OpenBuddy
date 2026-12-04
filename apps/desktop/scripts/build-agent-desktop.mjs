// Builds the imported agent-desktop CLI (native/agent-desktop) for the host platform and stages it
// for packaging (20261204-cu). The Rust workspace is vendored from lumos; this script only builds
// the host's own adapter and copies the binaries and licence files next to the app resources.
//
//   node apps/desktop/scripts/build-agent-desktop.mjs            # host platform
//   node apps/desktop/scripts/build-agent-desktop.mjs --debug    # debug profile
//   AGENT_DESKTOP_TARGET=x86_64-apple-darwin node apps/desktop/scripts/build-agent-desktop.mjs
//
// 各操作系统在自己的 runner 上构建，可通过 Rust target 选择同平台的另一套架构。
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LICENCES = ['LICENSE', 'NOTICE', 'THIRD-PARTY-NOTICES', 'UPSTREAM.json', 'PATCHES.md'];

/** The cargo package that provides this platform's adapter, and the binaries that must ship together. */
export function planAgentDesktopBuild(platform) {
  if (platform === 'darwin') return { adapter: 'agent-desktop-macos', binaries: ['agent-desktop', 'agent-desktop-macos-helper'] };
  if (platform === 'win32') return { adapter: 'agent-desktop-windows', binaries: ['agent-desktop.exe'] };
  if (platform === 'linux') return { adapter: 'agent-desktop-linux', binaries: ['agent-desktop', 'agent-desktop-linux-clipboard-owner'] };
  throw new Error(`agent-desktop has no adapter for ${platform}`);
}

/** Copies a finished cargo build into the staging directory electron-builder packs as extraResources. */
export function stageAgentDesktop({ root, platform, profile, target, out }) {
  const { binaries } = planAgentDesktopBuild(platform);
  const built = join(root, 'native', 'agent-desktop', 'target', target ?? '', profile);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, 'licenses'), { recursive: true });
  for (const binary of binaries) {
    const source = join(built, binary);
    if (!existsSync(source)) throw new Error(`agent-desktop build did not produce ${source}`);
    const target = join(out, binary);
    copyFileSync(source, target);
    if (platform !== 'win32') chmodSync(target, 0o755);
  }
  for (const file of LICENCES) {
    const source = join(root, 'native', 'agent-desktop', file);
    if (existsSync(source)) copyFileSync(source, join(out, 'licenses', file));
  }
  return binaries;
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const manifest = join(root, 'native', 'agent-desktop', 'Cargo.toml');
  const out = join(root, 'apps', 'desktop', 'resources', 'agent-desktop');
  const debug = process.argv.includes('--debug');
  const profile = debug ? 'debug' : 'release';
  const { adapter } = planAgentDesktopBuild(process.platform);
  const target = process.env.AGENT_DESKTOP_TARGET || undefined;

  const args = ['build', '--locked', '--manifest-path', manifest, '-p', 'agent-desktop', '-p', adapter];
  if (target) args.push('--target', target);
  if (!debug) args.push('--release');
  execFileSync(process.env.CARGO ?? 'cargo', args, { cwd: root, stdio: 'inherit' });

  const binaries = stageAgentDesktop({ root, platform: process.platform, profile, target, out });
  console.log(`AGENT_DESKTOP_STAGED ${target ?? `${process.platform}/${process.arch}`} ${binaries.join(', ')} -> ${out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
