#!/usr/bin/env node
/**
 * 校验 `vendor/upup` 与 UpUp 源码是否一致（计划 20261130-cy §7 P0-1）。
 *
 *   node scripts/check-vendor-upup.mjs
 *   UPUP_REPO=/path/to/upup/.claude/worktrees/x node scripts/check-vendor-upup.mjs
 *
 * 比对 `packages/pi-investment-analysis/{src,extensions,skills}` 的逐文件 sha256：
 * 缺文件、多文件、内容不一致都视为漂移，打印明细并以非 0 退出；一致输出 CHECK_VENDOR_UPUP_OK。
 * 禁止手改 vendor：发现漂移请重跑 `scripts/bundle-upup.mjs`。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const vendor = join(root, 'vendor', 'upup');
// 缺省优先用打包时记录的 sourceRepo（marker），保证默认命令校验的就是产物来源；
// 显式 UPUP_REPO 可覆盖。
const recordedSource = (() => {
  try {
    const marker = JSON.parse(readFileSync(join(vendor, '.openbuddy-bundle.json'), 'utf8'));
    return typeof marker.sourceRepo === 'string' && marker.sourceRepo ? marker.sourceRepo : null;
  } catch {
    return null;
  }
})();
const source = resolve(process.env.UPUP_REPO ?? recordedSource ?? join(homedir(), 'stock', 'upup'));
const SCOPE = ['packages/pi-investment-analysis/src', 'packages/pi-investment-analysis/extensions', 'packages/pi-investment-analysis/skills'];

function walk(dir, base, out) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.DS_Store') continue;
    const full = join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) walk(full, base, out);
    else if (info.isFile()) out.push(relative(base, full).replaceAll('\\', '/'));
  }
  return out;
}

function hashTree(base) {
  const map = new Map();
  for (const rel of SCOPE) {
    const dir = join(base, rel);
    if (!existsSync(dir)) continue;
    for (const file of walk(dir, base, [])) map.set(file, createHash('sha256').update(readFileSync(join(base, file))).digest('hex'));
  }
  return map;
}

if (!existsSync(source)) {
  console.error(`CHECK_VENDOR_UPUP_FAIL 源码目录不存在：${source}（可用 UPUP_REPO 指定）`);
  process.exit(2);
}
if (!existsSync(join(vendor, 'package.json'))) {
  console.error(`CHECK_VENDOR_UPUP_FAIL 未找到 ${vendor}（先运行 scripts/bundle-upup.mjs）`);
  process.exit(2);
}

const src = hashTree(source);
const ven = hashTree(vendor);
const problems = [];
for (const [file, hash] of src) {
  if (!ven.has(file)) problems.push(`缺少 ${file}`);
  else if (ven.get(file) !== hash) problems.push(`内容不一致 ${file}（源码 ${hash.slice(0, 8)} / vendor ${String(ven.get(file)).slice(0, 8)}）`);
}
for (const file of ven.keys()) if (!src.has(file)) problems.push(`vendor 多出 ${file}`);

if (problems.length > 0) {
  console.error(`CHECK_VENDOR_UPUP_FAIL ${problems.length} 处漂移（source=${source}）：`);
  for (const problem of problems.slice(0, 50)) console.error(`  - ${problem}`);
  if (problems.length > 50) console.error(`  … 其余 ${problems.length - 50} 处省略`);
  console.error('请重跑 node scripts/bundle-upup.mjs（禁止手改 vendor/upup）。');
  process.exit(1);
}
console.log(`CHECK_VENDOR_UPUP_OK ${SCOPE.join(', ')} 共 ${src.size} 个文件一致（source=${source}）`);
