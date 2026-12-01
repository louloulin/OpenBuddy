#!/usr/bin/env node
/**
 * 只打两种产物：macOS `.dmg` 安装包 + UpUp 应用插件 `.obapp`。
 *
 *   pnpm pack:dmg-obapp                 # 本机默认
 *   APP_REF=WORKTREE pnpm pack:dmg-obapp  # 用 upup 工作区（含未提交改动）打 obapp
 *   SKIP_DMG=1 ... / SKIP_OBAPP=1 ...     # 只打其中一种
 *
 * 步骤：
 * 1. 构建 web + electron（包含类型检查）；
 * 2. 校验 vendor/upup 与源仓库一致；
 * 3. electron-builder 只出 mac dmg（不加 --win、不跑 publish）；
 * 4. node scripts/pack-app.mjs 打 upup 的 .obapp。
 */
import { spawnSync } from "node:child_process";

const run = (cmd, args, extraEnv = {}) => {
  process.stdout.write(`\n$ ${cmd} ${args.join(" ")}\n`);
  const r = spawnSync(cmd, args, { stdio: "inherit", env: { ...process.env, ...extraEnv }, shell: process.platform === "win32" });
  if (r.status !== 0) {
    process.stderr.write(`\n[pack:dmg-obapp] 失败：${cmd} ${args.join(" ")}（exit ${r.status ?? r.signal}）\n`);
    process.exit(r.status ?? 1);
  }
};

const skipDmg = process.env.SKIP_DMG === "1";
const skipObapp = process.env.SKIP_OBAPP === "1";
if (skipDmg && skipObapp) {
  process.stderr.write("[pack:dmg-obapp] SKIP_DMG 与 SKIP_OBAPP 不能同时为 1\n");
  process.exit(1);
}

if (process.platform !== "darwin" && !skipDmg) {
  process.stderr.write("[pack:dmg-obapp] dmg 只能在 macOS 上打；在其他平台请设置 SKIP_DMG=1 只打 obapp\n");
  process.exit(1);
}

if (!skipDmg) {
  run("pnpm", ["build:electron"]);
  run("node", ["scripts/check-vendor-upup.mjs"]);
  run("npx", ["electron-builder", "--mac", "dmg", "--publish", "never"]);
}

if (!skipObapp) {
  run("node", ["scripts/pack-app.mjs"]);
}

process.stdout.write("\n[pack:dmg-obapp] 完成：release/ 下的 .dmg 与 release/apps 下的 .obapp\n");
