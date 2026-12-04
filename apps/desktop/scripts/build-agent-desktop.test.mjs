import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { planAgentDesktopBuild, stageAgentDesktop } from './build-agent-desktop.mjs';

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workspace(platform = 'darwin') {
  const root = mkdtempSync(join(tmpdir(), 'openbuddy-agent-desktop-stage-'));
  roots.push(root);
  const { binaries } = planAgentDesktopBuild(platform);
  const built = join(root, 'native', 'agent-desktop', 'target', 'release');
  mkdirSync(built, { recursive: true });
  for (const binary of binaries) writeFileSync(join(built, binary), `binary:${binary}`);
  const source = join(root, 'native', 'agent-desktop');
  for (const file of ['LICENSE', 'NOTICE', 'THIRD-PARTY-NOTICES', 'UPSTREAM.json', 'PATCHES.md']) writeFileSync(join(source, file), file);
  return { root, binaries, out: join(root, 'apps', 'desktop', 'resources', 'agent-desktop') };
}

describe('build-agent-desktop staging', () => {
  it('names the host adapter and its sidecars per platform', () => {
    expect(planAgentDesktopBuild('darwin')).toEqual({ adapter: 'agent-desktop-macos', binaries: ['agent-desktop', 'agent-desktop-macos-helper'] });
    expect(planAgentDesktopBuild('win32')).toEqual({ adapter: 'agent-desktop-windows', binaries: ['agent-desktop.exe'] });
    expect(planAgentDesktopBuild('linux')).toEqual({ adapter: 'agent-desktop-linux', binaries: ['agent-desktop', 'agent-desktop-linux-clipboard-owner'] });
    expect(() => planAgentDesktopBuild('aix')).toThrow(/no adapter/);
  });

  it('stages every binary as executable next to the licence files', () => {
    const { root, binaries, out } = workspace();
    stageAgentDesktop({ root, platform: 'darwin', profile: 'release', out });
    expect(readdirSync(out).sort()).toEqual([...binaries, 'licenses'].sort());
    for (const binary of binaries) expect(statSync(join(out, binary)).mode & 0o111).toBe(0o111);
    expect(readdirSync(join(out, 'licenses')).sort()).toEqual(['LICENSE', 'NOTICE', 'PATCHES.md', 'THIRD-PARTY-NOTICES', 'UPSTREAM.json']);
  });

  it('stages the requested Rust target instead of the host binaries', () => {
    const { root, binaries, out } = workspace();
    const target = 'x86_64-apple-darwin';
    const built = join(root, 'native', 'agent-desktop', 'target', target, 'release');
    mkdirSync(built, { recursive: true });
    for (const binary of binaries) writeFileSync(join(built, binary), `intel:${binary}`);

    stageAgentDesktop({ root, platform: 'darwin', profile: 'release', target, out });
    for (const binary of binaries) expect(readFileSync(join(out, binary), 'utf8')).toBe(`intel:${binary}`);
  });

  it('replaces a previous staging directory and fails when the build lacks a binary', () => {
    const { root, out } = workspace();
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'stale'), 'x');
    stageAgentDesktop({ root, platform: 'darwin', profile: 'release', out });
    expect(existsSync(join(out, 'stale'))).toBe(false);

    rmSync(join(root, 'native', 'agent-desktop', 'target', 'release', 'agent-desktop-macos-helper'));
    expect(() => stageAgentDesktop({ root, platform: 'darwin', profile: 'release', out })).toThrow(/agent-desktop-macos-helper/);
  });
});
