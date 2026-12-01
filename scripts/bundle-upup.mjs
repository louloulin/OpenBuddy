#!/usr/bin/env node
/**
 * 把 UpUp 打进 `vendor/upup`，随安装包分发（计划 20261130-cy §7 P0-1）。
 *
 *   node scripts/bundle-upup.mjs                         # ~/stock/upup 的 HEAD（git archive，仅提交内容）
 *   UPUP_REPO=/path/to/upup UPUP_REF=v2026.10.11 node scripts/bundle-upup.mjs
 *   UPUP_REPO=/path/to/upup/.claude/worktrees/x UPUP_REF=WORKTREE node scripts/bundle-upup.mjs
 *   UPUP_BUNDLE_SKIP_INSTALL=1 …                          # 复用现有 node_modules，不联网 npm install
 *
 * - HEAD / tag：`git archive` 只取提交内容，未提交改动与 node_modules 不会进来；
 * - WORKTREE：复制工作树（含未提交改动），排除 .git / node_modules；
 * - 默认 `npm install --omit=dev --legacy-peer-deps`；SKIP_INSTALL 时把现有 node_modules 挪进产物；
 * - 写 `.openbuddy-bundle.json`（版本 / commit / worktreeDigest / 时间），供 `check-vendor-upup.mjs` 校验。
 * 产物在 `vendor/upup`（gitignore）；禁止手改 vendor，一切改动经本脚本。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const repo = resolve(process.env.UPUP_REPO ?? join(homedir(), 'stock', 'upup'));
const ref = process.env.UPUP_REF ?? 'HEAD';
const worktree = ref.trim().toUpperCase() === 'WORKTREE';
const skipInstall = process.env.UPUP_BUNDLE_SKIP_INSTALL === '1' || process.argv.includes('--skip-install');
const target = join(root, 'vendor', 'upup');
const staging = `${target}.staging`;
// 任意层级都排除的目录名。node_modules 单独处理，不在源码复制范围内。
const EXCLUDE = new Set(['.git', 'node_modules', '.turbo', '.cache', '.codegraph', 'dist', 'coverage', '.DS_Store']);

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', ...opts });
const exists = (path) => existsSync(path);

if (!worktree && !exists(join(repo, '.git'))) {
  console.error(`BUNDLE_UPUP_FAIL 不是 git 仓库：${repo}（WORKTREE 模式需要 UPUP_REF=WORKTREE）`);
  process.exit(1);
}
if (worktree && !exists(join(repo, 'package.json'))) {
  console.error(`BUNDLE_UPUP_FAIL WORKTREE 目录不存在 package.json：${repo}`);
  process.exit(1);
}

function walk(dir, base, out) {
  for (const name of readdirSync(dir)) {
    if (EXCLUDE.has(name)) continue;
    const full = join(dir, name);
    const rel = relative(base, full);
    const info = statSync(full);
    if (info.isDirectory()) walk(full, base, out);
    else if (info.isFile()) out.push(rel);
  }
  return out;
}

/** 工作树摘要：相对路径 + 内容，排序后 sha256。用于判断是否需要重新打包。 */
function worktreeDigest() {
  const hash = createHash('sha256');
  const files = walk(repo, repo, []).sort();
  for (const rel of files) {
    hash.update(rel.replaceAll('\\', '/'));
    hash.update('\0');
    hash.update(readFileSync(join(repo, rel)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

const digest = worktree ? worktreeDigest() : null;
const commit = worktree ? null : run('git', ['-C', repo, 'rev-parse', `${ref}^{commit}`]).trim();

const marker = join(target, '.openbuddy-bundle.json');
if (exists(marker) && exists(join(target, 'node_modules'))) {
  try {
    const current = JSON.parse(readFileSync(marker, 'utf8'));
    const same = worktree ? current.worktree === true && current.worktreeDigest === digest : current.commit === commit;
    if (same) {
      console.log(`BUNDLE_UPUP_OK ${target}（内容未变，跳过）`);
      process.exit(0);
    }
  } catch {
    // 损坏的 marker 当作需要重建。
  }
}

const started = Date.now();
rmSync(staging, { recursive: true, force: true });
mkdirSync(staging, { recursive: true });

if (worktree) {
  // 优先 rsync（保留属性、按目录排除）；没有 rsync 时退回 cpSync。
  try {
    execFileSync('rsync', ['-a', ...['.git', 'node_modules', '.turbo', '.cache', '.codegraph', 'dist', 'coverage'].flatMap((name) => ['--exclude', name]), `${repo}/`, `${staging}/`], { stdio: 'inherit' });
  } catch {
    cpSync(repo, staging, { recursive: true, filter: (src) => !EXCLUDE.has(src.split(/[\\/]/).pop()) });
  }
} else {
  execFileSync('sh', ['-c', `git -C "$REPO" archive --format=tar "$COMMIT" | tar -x -C "$OUT"`], {
    stdio: 'inherit',
    env: { ...process.env, REPO: repo, COMMIT: commit, OUT: staging },
  });
}

const pkg = JSON.parse(readFileSync(join(staging, 'package.json'), 'utf8'));
if (skipInstall) {
  const deps = join(target, 'node_modules');
  if (exists(deps)) {
    renameSync(deps, join(staging, 'node_modules'));
    console.log('BUNDLE_UPUP_SKIP_INSTALL 复用现有 node_modules');
  } else {
    console.warn('BUNDLE_UPUP_WARN 未找到现有 node_modules，产物不含依赖（仅源码可用于漂移校验）');
  }
} else {
  run('npm', ['install', '--omit=dev', '--legacy-peer-deps', '--no-audit', '--no-fund', '--ignore-scripts=false'], { cwd: staging, stdio: 'inherit' });
}

writeFileSync(join(staging, '.openbuddy-bundle.json'), JSON.stringify({
  name: pkg.name,
  version: pkg.version,
  ...(worktree ? { worktree: true, worktreeDigest: digest } : { commit }),
  // 记录打包来源，check-vendor-upup 在未显式设置 UPUP_REPO 时按此校验同一份源码。
  sourceRepo: repo,
  bundledAt: new Date().toISOString(),
}, null, 2));

rmSync(target, { recursive: true, force: true });
renameSync(staging, target);
const mb = exists(join(target, 'node_modules')) ? Number(run('du', ['-sk', target]).split(/\s+/)[0]) / 1024 : 0;
console.log(`BUNDLE_UPUP_OK ${target} ${pkg.name}@${pkg.version} ${worktree ? `WORKTREE ${digest.slice(0, 8)}` : commit.slice(0, 8)} ${mb.toFixed(0)} MB ${((Date.now() - started) / 1000).toFixed(1)} s`);
