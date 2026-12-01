import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assetUrl,
  buildManifest,
  classifyInstaller,
  generateUpdateManifest,
  hashFile,
} from './generate-update-manifest.mjs';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

test('classifyInstaller maps electron-builder artifact names to platform keys', () => {
  assert.deepEqual(classifyInstaller('OpenBuddy-1.2.0-mac-arm64.dmg'), {
    key: 'darwin-arm64', os: 'darwin', arch: 'arm64', ext: 'dmg',
  });
  assert.deepEqual(classifyInstaller('OpenBuddy-1.2.0-mac-x64.dmg'), {
    key: 'darwin-x64', os: 'darwin', arch: 'x64', ext: 'dmg',
  });
  assert.deepEqual(classifyInstaller('OpenBuddy-1.2.0-win-x64.exe'), {
    key: 'win32-x64', os: 'win32', arch: 'x64', ext: 'exe',
  });
  // Non-installers and unsupported platforms are ignored, not misclassified.
  assert.equal(classifyInstaller('OpenBuddy-1.2.0-mac-arm64.dmg.blockmap'), null);
  assert.equal(classifyInstaller('latest.json'), null);
  assert.equal(classifyInstaller('OpenBuddy-1.2.0-linux-x64.AppImage'), null);
});

test('assetUrl points at the GitHub Release attachment', () => {
  assert.equal(
    assetUrl('owner/repo', 'v1.2.0', 'OpenBuddy-1.2.0-mac-arm64.dmg'),
    'https://github.com/owner/repo/releases/download/v1.2.0/OpenBuddy-1.2.0-mac-arm64.dmg',
  );
});

test('buildManifest emits per-platform downloads and a generic fallback', () => {
  const assets = [
    { fileName: 'OpenBuddy-1.2.0-mac-arm64.dmg', key: 'darwin-arm64', sha256: 'a'.repeat(64), size: 100 },
    { fileName: 'OpenBuddy-1.2.0-win-x64.exe', key: 'win32-x64', sha256: 'b'.repeat(64), size: 200 },
  ];
  const manifest = buildManifest({
    version: '1.2.0', channel: 'stable', repo: 'owner/repo', tag: 'v1.2.0',
    notes: '修复若干问题', publishedAt: '2026-12-01T00:00:00.000Z', assets,
  });

  assert.equal(manifest.version, '1.2.0');
  assert.equal(manifest.channel, 'stable');
  assert.equal(manifest.downloads['darwin-arm64'].size, 100);
  assert.equal(manifest.downloads['win32-x64'].sha256, 'b'.repeat(64));
  // Apple Silicon is preferred for the singular fallback older clients read.
  assert.equal(manifest.download.url, manifest.downloads['darwin-arm64'].url);
  assert.match(manifest.notes, /修复/);
});

test('buildManifest rejects empty, duplicate and unclassified assets', () => {
  assert.throws(() => buildManifest({ version: '1.0.0', tag: 'v1.0.0', assets: [] }), /no installers/);
  assert.throws(
    () => buildManifest({ version: '1.0.0', tag: 'v1.0.0', assets: [{ fileName: 'x', sha256: 'a'.repeat(64) }] }),
    /unclassified/,
  );
  const dup = { fileName: 'a.dmg', key: 'darwin-arm64', sha256: 'a'.repeat(64) };
  assert.throws(() => buildManifest({ version: '1.0.0', tag: 'v1.0.0', assets: [dup, { ...dup, fileName: 'b.dmg' }] }), /duplicate/);
});

test('generateUpdateManifest hashes installers, writes sidecars and the manifest', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ob-manifest-'));
  try {
    const macName = 'OpenBuddy-1.2.0-mac-arm64.dmg';
    const winName = 'OpenBuddy-1.2.0-win-x64.exe';
    writeFileSync(join(dir, macName), 'mac-bytes');
    writeFileSync(join(dir, winName), 'win-bytes');
    writeFileSync(join(dir, `${macName}.blockmap`), 'ignore me');

    const { manifest, outPath, assets } = await generateUpdateManifest({
      dir, repo: 'owner/repo', tag: 'v1.2.0', version: '1.2.0', channel: 'beta',
      notes: '', publishedAt: '2026-12-01T00:00:00.000Z',
    });

    assert.equal(assets.length, 2);
    assert.equal(manifest.channel, 'beta');
    assert.equal(manifest.downloads['darwin-arm64'].sha256, sha256('mac-bytes'));
    assert.equal(manifest.downloads['win32-x64'].size, 9);
    assert.deepEqual(JSON.parse(readFileSync(outPath, 'utf8')), manifest);
    assert.match(readFileSync(join(dir, `${macName}.sha256`), 'utf8'), new RegExp(`^${sha256('mac-bytes')}`));
    // The blockmap is not an installer and gets no sidecar.
    assert.throws(() => readFileSync(join(dir, `${macName}.blockmap.sha256`)));
    assert.equal(await hashFile(join(dir, winName)), sha256('win-bytes'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
