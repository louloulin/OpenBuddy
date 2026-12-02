#!/usr/bin/env node
/**
 * Generate the update manifest (`latest.json`) for a GitHub Release.
 *
 * The release job downloads every platform's installer into one directory, then runs this to
 * publish a single manifest the client can read:
 *
 *   {
 *     "version": "1.2.0", "channel": "stable", "publishedAt": "…", "notes": "…",
 *     "download":  { "url": "https://github.com/…/OpenBuddy-1.2.0-mac-arm64.dmg", … },
 *     "downloads": { "darwin-arm64": { … }, "darwin-x64": { … }, "win32-x64": { … } }
 *   }
 *
 * `downloads` is keyed by `${process.platform}-${process.arch}` and is what new clients pick
 * from. `download` stays as a generic fallback so older clients that only know the singular
 * field can still parse the manifest. A `<installer>.sha256` sidecar is written for each asset.
 *
 * Run in CI:
 *   node scripts/generate-update-manifest.mjs \
 *     --dir installers --repo louloulin/OpenBuddy --tag v1.2.0 \
 *     --version 1.2.0 --channel stable --notes "…" --out installers/latest.json
 */

import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_REPO = 'louloulin/OpenBuddy';

const OS_MAP = { mac: 'darwin', darwin: 'darwin', win: 'win32', windows: 'win32' };
const ARCH_MAP = { x64: 'x64', x86_64: 'x64', amd64: 'x64', arm64: 'arm64', aarch64: 'arm64' };

/**
 * Parse `OpenBuddy-<version>-<mac|win>-<x64|arm64>.<dmg|exe>` into a platform key.
 * Returns null for files that are not installers (blockmaps, signature files, …).
 */
export function classifyInstaller(fileName) {
  const match = /(?:^|[-_.])(mac|darwin|win|windows)[-_.](x64|x86_64|amd64|arm64|aarch64)\.(dmg|exe|zip)$/i.exec(fileName);
  if (!match) return null;
  const os = OS_MAP[match[1].toLowerCase()];
  const arch = ARCH_MAP[match[2].toLowerCase()];
  if (!os || !arch) return null;
  return { key: `${os}-${arch}`, os, arch, ext: match[3].toLowerCase() };
}

/** GitHub Release asset URL for a file attached to `tag`. */
export function assetUrl(repo, tag, fileName) {
  return `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(fileName)}`;
}

/** Streaming sha256 of a file (keeps peak memory flat for multi-hundred-MB installers). */
export function hashFile(filePath) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolveHash(hash.digest('hex')));
  });
}

/**
 * Build the manifest object from already-collected assets.
 * `assets`: [{ fileName, key, sha256, size, url? }] — `url` lets a mirror (GitCode) supply the
 * real `browser_download_url` it got back after upload; otherwise the GitHub URL is derived.
 */
export function buildManifest({ version, channel = 'stable', repo = DEFAULT_REPO, tag, notes = '', publishedAt, assets }) {
  if (!version || !tag) throw new Error('version and tag are required');
  if (channel !== 'stable' && channel !== 'beta') throw new Error(`invalid channel: ${channel}`);
  if (!Array.isArray(assets) || assets.length === 0) throw new Error('no installers found');

  const downloads = {};
  for (const asset of assets) {
    if (!asset.key) throw new Error(`unclassified installer: ${asset.fileName}`);
    if (downloads[asset.key]) throw new Error(`duplicate installer for ${asset.key}`);
    downloads[asset.key] = {
      url: asset.url ?? assetUrl(repo, tag, asset.fileName),
      ...(asset.sha256 ? { sha256: asset.sha256 } : {}),
      ...(typeof asset.size === 'number' ? { size: asset.size } : {}),
    };
  }

  // Prefer Apple Silicon for the generic fallback, otherwise the first key in a stable order.
  const fallbackKey = downloads['darwin-arm64'] ? 'darwin-arm64' : Object.keys(downloads).sort()[0];

  return {
    version,
    channel,
    ...(publishedAt ? { publishedAt } : {}),
    ...(notes ? { notes: notes.slice(0, 8000) } : {}),
    download: downloads[fallbackKey],
    downloads,
  };
}

/** Scan `dir` for installers, hash each, and return the asset records. */
export async function collectInstallers(dir) {
  const assets = [];
  for (const entry of readdirSync(dir).sort()) {
    const classified = classifyInstaller(entry);
    if (!classified) continue;
    const filePath = join(dir, entry);
    const stat = statSync(filePath);
    if (!stat.isFile()) continue;
    assets.push({ fileName: entry, ...classified, sha256: await hashFile(filePath), size: stat.size });
  }
  return assets;
}

/** Full run: collect, build, write the manifest and one `.sha256` sidecar per installer. */
export async function generateUpdateManifest({
  dir,
  repo = DEFAULT_REPO,
  tag,
  version,
  channel = 'stable',
  notes = '',
  out,
  publishedAt = new Date().toISOString(),
}) {
  const assets = await collectInstallers(dir);
  const manifest = buildManifest({ version, channel, repo, tag, notes, publishedAt, assets });

  for (const asset of assets) {
    writeFileSync(join(dir, `${asset.fileName}.sha256`), `${asset.sha256}  ${asset.fileName}\n`);
  }

  const outPath = out ?? join(dir, 'latest.json');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { manifest, outPath, assets };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = value;
      i += 1;
    }
  }
  return args;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args.h) {
    console.log(
      'Usage: node scripts/generate-update-manifest.mjs --dir <installers> --tag <tag> --version <x.y.z> ' +
        '[--repo owner/repo] [--channel stable|beta] [--notes text] [--out path]',
    );
  } else if (!args.dir || !args.tag || !args.version) {
    console.error('[manifest] --dir, --tag and --version are required');
    process.exitCode = 1;
  } else {
    generateUpdateManifest({
      dir: resolve(args.dir),
      repo: args.repo || DEFAULT_REPO,
      tag: args.tag,
      version: args.version,
      channel: args.channel === 'beta' ? 'beta' : 'stable',
      notes: typeof args.notes === 'string' ? args.notes : '',
      ...(typeof args.out === 'string' ? { out: resolve(args.out) } : {}),
      ...(typeof args['published-at'] === 'string' ? { publishedAt: args['published-at'] } : {}),
    })
      .then(({ manifest, outPath }) => {
        const platforms = Object.keys(manifest.downloads).join(', ');
        console.log(`[manifest] wrote ${outPath} (${platforms})`);
      })
      .catch((error) => {
        console.error(`[manifest] ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      });
  }
}
