#!/usr/bin/env node
/**
 * 打 OpenBuddy 标准应用包 `.obapp`（20261130-upup-dynamic）。发版机运行，产物供用户「从文件安装应用」。
 *
 *   node scripts/pack-app.mjs                                   # ~/stock/upup 的 HEAD
 *   APP_REPO=/path/to/upup APP_REF=v2026.10.11 node scripts/pack-app.mjs
 *   APP_REF=WORKTREE node scripts/pack-app.mjs                  # 工作区（含未提交改动），只用于本机联调
 *   APP_OUT=/tmp/apps node scripts/pack-app.mjs                 # 输出目录，默认 release/apps
 *
 * 1. `git archive <ref>`（或 WORKTREE：`git ls-files --cached --others --exclude-standard`）导出源码；
 * 2. `npm install --omit=dev --legacy-peer-deps`：用户机器上不再跑 npm；
 * 3. 删 `node_modules/.bin`，其余符号链接写进 `.openbuddy-app.json#links` 后从目录里删掉
 *    （Windows 解压 tar 里的链接需要开发者模式，安装时由 OpenBuddy 重建，win32 用 junction）；
 * 4. `tar -czf <id>-<version>-<commit8>.obapp`，打印 sha256 与大小。
 *
 * 构建机需要 git、npm 和访问应用仓库的权限。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const repo = resolve(process.env.APP_REPO ?? join(homedir(), 'stock', 'upup'));
const ref = process.env.APP_REF ?? 'HEAD';
const outDir = resolve(process.env.APP_OUT ?? join(root, 'release', 'apps'));
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', ...opts });
const fail = (message) => {
  console.error(`PACK_APP_FAIL ${message}`);
  process.exit(1);
};

if (!existsSync(join(repo, '.git'))) fail(`不是 git 仓库：${repo}`);
const worktree = ref === 'WORKTREE';
const commit = run('git', ['-C', repo, 'rev-parse', `${worktree ? 'HEAD' : ref}^{commit}`]).trim();

const started = Date.now();
const work = mkdtempSync(join(tmpdir(), 'openbuddy-pack-'));
const staging = join(work, 'app');
mkdirSync(staging);
try {
  if (worktree) {
    const files = run('git', ['-C', repo, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { maxBuffer: 256 * 1024 * 1024 })
      .split('\0')
      .filter((f) => f && existsSync(join(repo, f)));
    const list = join(work, 'files');
    writeFileSync(list, files.join('\0'));
    execFileSync('sh', ['-c', 'tar -C "$REPO" --null -T "$LIST" -cf - | tar -x -C "$OUT"'], {
      stdio: 'inherit',
      env: { ...process.env, REPO: repo, LIST: list, OUT: staging },
    });
  } else {
    execFileSync('sh', ['-c', 'git -C "$REPO" archive --format=tar "$COMMIT" | tar -x -C "$OUT"'], {
      stdio: 'inherit',
      env: { ...process.env, REPO: repo, COMMIT: commit, OUT: staging },
    });
  }

  const pkg = JSON.parse(readFileSync(join(staging, 'package.json'), 'utf8'));
  if (!pkg.name || !pkg.pi || typeof pkg.pi !== 'object') fail('package.json 缺少 name 或 pi 字段，不是 Pi 包');
  // 与 OpenBuddy 的 readAppEntry 一致：应用 id = package.json#name。
  const id = pkg.name;

  run('npm', ['install', '--omit=dev', '--legacy-peer-deps', '--no-audit', '--no-fund'], { cwd: staging, stdio: 'inherit' });
  rmSync(join(staging, 'node_modules', '.bin'), { recursive: true, force: true });

  // 收集并删除符号链接：目标统一记成「相对链接所在目录」，越出包根的直接丢弃。
  const links = [];
  const dropped = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) {
        const raw = readlinkSync(path);
        const absolute = isAbsolute(raw) ? raw : resolve(dirname(path), raw);
        const rel = relative(staging, absolute);
        const linkPath = relative(staging, path).split(sep).join('/');
        if (rel.startsWith('..') || isAbsolute(rel)) dropped.push(linkPath);
        else links.push({ path: linkPath, target: relative(dirname(path), absolute).split(sep).join('/') || '.' });
        rmSync(path, { force: true });
      } else if (stat.isDirectory()) walk(path);
      else if (!stat.isFile()) fail(`不支持的文件类型：${relative(staging, path)}`);
    }
  };
  walk(staging);
  links.sort((a, b) => a.path.localeCompare(b.path));

  writeFileSync(
    join(staging, '.openbuddy-app.json'),
    JSON.stringify({ format: 1, id, version: pkg.version, commit, ...(worktree ? { worktree: true } : {}), packedAt: new Date().toISOString(), links }, null, 2),
  );

  mkdirSync(outDir, { recursive: true });
  const fileName = `${id.replace(/^@/, '').replace(/[^\w.-]+/g, '__')}-${pkg.version ?? '0'}-${commit.slice(0, 8)}${worktree ? '-worktree' : ''}.obapp`;
  const file = join(outDir, fileName);
  rmSync(file, { force: true });
  // COPYFILE_DISABLE：macOS bsdtar 不写 `._*` 扩展属性文件。
  execFileSync('tar', ['-czf', file, '-C', staging, '.'], { stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE: '1' } });

  const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
  const size = statSync(file).size;
  writeFileSync(`${file}.sha256`, `${sha256}  ${fileName}\n`);
  if (dropped.length) console.warn(`PACK_APP_WARN 丢弃 ${dropped.length} 个越界链接：${dropped.slice(0, 5).join(', ')}`);
  console.log(
    `PACK_APP_OK ${file} ${id}@${pkg.version} ${commit.slice(0, 8)} links=${links.length} ${(size / 1024 / 1024).toFixed(1)} MB sha256=${sha256} ${((Date.now() - started) / 1000).toFixed(1)} s`,
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
