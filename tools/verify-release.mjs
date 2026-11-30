#!/usr/bin/env node
// 发布前置校验（release preflight）。镜像 .github/workflows/release.yml 的 verify 作业，
// 并可对已打出的 DMG 做产物级校验（存在性、版本、架构、签名/公证状态、体积、sha256）。
//
// 用法：
//   node tools/verify-release.mjs                 # 源码门禁 + build:electron + perf + sbom
//   node tools/verify-release.mjs --with-e2e       # 额外跑完整 Electron 真机走查（test:electron-ui）
//   node tools/verify-release.mjs --dmg <path>     # 额外校验指定 DMG
//   node tools/verify-release.mjs --dmg-auto       # 校验 release/ 里与当前版本匹配的 DMG
//   node tools/verify-release.mjs --tag v1.0.1     # 断言 tag 与 package.json 版本一致
//   node tools/verify-release.mjs --require-signed # 未签名/未公证即判失败（公网分发）
//   node tools/verify-release.mjs --package        # 过门禁后直接 dist:mac 打包并校验 DMG（mac）
//
// 环境变量：
//   RELEASE_REQUIRE_SIGNED=1  等价 --require-signed
//   RELEASE_SKIP_BUILD=1      跳过 build:electron（复用已有 dist/dist-electron）
//   GITHUB_REF_NAME / GITHUB_REF_TYPE  在 CI tag 构建里自动做版本一致性检查
//
// 退出码：0 表示全部通过（RELEASE_OK），非 0 表示有门禁失败（RELEASE_FAIL）。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const VERSION = pkg.version;
const APP_ID = "app.openbuddy.desktop";

const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
const argVal = (flag) => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};

const withE2e = has("--with-e2e") || process.env.RELEASE_WITH_E2E === "1";
const skipBuild = has("--skip-build") || process.env.RELEASE_SKIP_BUILD === "1";
const requireSigned = has("--require-signed") || process.env.RELEASE_REQUIRE_SIGNED === "1";
const doPackage = has("--package") || process.env.RELEASE_PACKAGE === "1";
const wantDmg = doPackage || has("--dmg") || has("--dmg-auto");
const dmgArg = argVal("--dmg");
const tagArg = argVal("--tag") ?? (process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME : undefined);

const results = [];
const failures = [];
const notes = [];

function printHeader() {
  console.log("=== 发布前置校验 (verify-release) ===");
  console.log(`版本 (package.json): ${VERSION}`);
  console.log(`平台: ${process.platform}/${process.arch}`);
  console.log(`模式: ${doPackage ? "打包 + 校验" : skipBuild ? "跳过构建" : "含构建"}${withE2e ? " + 真机走查" : ""}${wantDmg && !doPackage ? " + DMG 校验" : ""}${requireSigned ? "（要求签名/公证）" : ""}`);
  console.log("");
}

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  const mark = ok ? "PASS" : "FAIL";
  console.log(`[${mark}] ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push({ name, detail });
}

// 运行一条 pnpm script 作为门禁；失败即记录并中止后续（与 CI verify 作业一致）。
function gate(name, script, extraEnv = {}) {
  console.log(`\n--- ${name}: pnpm ${script} ---`);
  const res = spawnSync("pnpm", [script], {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, ...extraEnv },
  });
  if (res.status !== 0) {
    record(name, false, `pnpm ${script} 退出码 ${res.status ?? "signal " + res.signal}`);
    return false;
  }
  record(name, true);
  return true;
}

function aborted() {
  console.error("\nRELEASE_FAIL 门禁失败，已中止。");
  for (const f of failures) console.error(`  ✗ ${f.name}${f.detail ? ` — ${f.detail}` : ""}`);
  process.exit(1);
}

// 1) tag 与版本一致性（CI tag 构建必需）。
function checkTag() {
  if (!tagArg) {
    notes.push("未提供 tag（--tag / CI tag），跳过 tag↔版本一致性检查。");
    return;
  }
  const expected = `v${VERSION}`;
  if (tagArg === expected) {
    record("tag 与版本一致", true, `${tagArg} == ${expected}`);
  } else {
    record("tag 与版本一致", false, `${tagArg} != ${expected}（请提升版本或修正 tag）`);
    aborted();
  }
}

// 2) 源码门禁（顺序对齐 release.yml verify 作业）。
function sourceGates() {
  const order = [
    ["类型检查", "typecheck"],
    ["单元测试", "test"],
    ["模块边界", "check:boundaries"],
    ["IPC 合约审计", "audit:ipc"],
    ["UI 令牌", "check:ui-tokens"],
    ["依赖策略", "check:deps"],
    ["文档完整性", "check:docs"],
  ];
  for (const [name, script] of order) {
    if (!gate(name, script)) aborted();
  }
}

// 3) 构建 + 构建后门禁（perf / sbom 依赖 dist）。
function buildGates() {
  if (doPackage) {
    if (process.platform !== "darwin") {
      record("打包 dist:mac", false, "--package 仅支持在 macOS 上执行");
      aborted();
    }
    // dist:mac = build:electron + bundle:upup + electron-builder --mac dmg；已包含构建。
    if (!gate("打包 dist:mac", "dist:mac")) aborted();
  } else if (skipBuild) {
    record("构建 (build:electron)", true, "已跳过（RELEASE_SKIP_BUILD）");
    notes.push("跳过 build:electron：check:perf / gen:sbom 基于既有 dist，可能与源码不一致。");
  } else if (!gate("构建 (build:electron)", "build:electron")) {
    aborted();
  }
  if (!gate("性能预算", "check:perf")) aborted();
  if (!gate("SBOM 生成", "gen:sbom")) aborted();
}

// 4) 可选：完整 Electron 真机走查。
function e2eGate() {
  if (!withE2e) {
    notes.push("未跑真机走查；发布签核建议加 --with-e2e（需图形环境，较慢）。");
    return;
  }
  if (!gate("真机走查 (test:electron-ui)", "test:electron-ui")) aborted();
  const report = join(ROOT, "release/electron-ui-check.json");
  if (existsSync(report)) {
    try {
      const data = JSON.parse(readFileSync(report, "utf8"));
      if (Array.isArray(data.consoleErrors) && data.consoleErrors.length) {
        record("走查 consoleErrors 为空", false, `${data.consoleErrors.length} 条`);
        aborted();
      }
      record("走查 consoleErrors 为空", true, `${Array.isArray(data.checks) ? data.checks.length : "?"} 项`);
    } catch {
      record("走查结果可解析", false, "release/electron-ui-check.json 解析失败");
      aborted();
    }
  }
}

function sha256(file) {
  const buf = readFileSync(file);
  return createHash("sha256").update(buf).digest("hex");
}

function findDmg() {
  if (dmgArg) {
    const p = resolve(process.cwd(), dmgArg);
    return existsSync(p) ? p : null;
  }
  const dir = join(ROOT, "release");
  if (!existsSync(dir)) return null;
  const candidates = readdirSync(dir)
    .filter((f) => f.endsWith(".dmg") && f.includes(`-${VERSION}-`))
    .map((f) => join(dir, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return candidates[0] ?? null;
}

function plistValue(plist, key) {
  const r = spawnSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, plist], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : undefined;
}

// 5) DMG 产物校验：挂载 → 版本/架构/签名 → 卸载。
function dmgGate() {
  if (process.platform !== "darwin") {
    record("DMG 校验", false, "仅支持在 macOS 上执行");
    aborted();
  }
  const dmg = findDmg();
  if (!dmg) {
    record("DMG 产物存在", false, dmgArg ? `找不到 ${dmgArg}` : `release/ 下没有 ${VERSION} 的 DMG（先 pnpm dist:mac）`);
    aborted();
  }
  const sizeMb = statSync(dmg).size / 1024 / 1024;
  record("DMG 产物存在", sizeMb > 40, `${dmg.split("/").pop()} ${sizeMb.toFixed(0)} MB`);
  if (sizeMb <= 40) aborted();
  console.log(`      sha256: ${sha256(dmg)}`);

  const mount = mkdtempSync(join(tmpdir(), "ob-dmg-"));
  let device;
  try {
    const attach = spawnSync("hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", mount, dmg], { encoding: "utf8" });
    if (attach.status !== 0) {
      record("DMG 可挂载", false, (attach.stderr || "").trim().split("\n").pop());
      aborted();
    }
    device = (attach.stdout.match(/^(\/dev\/disk\d+)/m) || [])[1];
    record("DMG 可挂载", true, device ?? "已挂载");

    const apps = readdirSync(mount).filter((f) => f.endsWith(".app"));
    if (!apps.length) {
      record(".app 存在", false, "DMG 内无 .app");
      aborted();
    }
    const appPath = join(mount, apps[0]);
    record(".app 存在", true, apps[0]);

    const info = join(appPath, "Contents/Info.plist");
    const short = plistValue(info, "CFBundleShortVersionString");
    const bundleVersion = plistValue(info, "CFBundleVersion");
    const bundleId = plistValue(info, "CFBundleIdentifier");
    const versionOk = short === VERSION && bundleVersion === VERSION;
    record("Info.plist 版本一致", versionOk, `Short=${short} Bundle=${bundleVersion}（期望 ${VERSION}）`);
    record("Bundle ID 正确", bundleId === APP_ID, bundleId ?? "缺失");

    const bin = join(appPath, `Contents/MacOS/${apps[0].replace(/\.app$/, "")}`);
    const fileOut = spawnSync("file", [bin], { encoding: "utf8" }).stdout || "";
    const arch = /arm64/.test(fileOut) ? "arm64" : /x86_64/.test(fileOut) ? "x64" : "unknown";
    record("可执行文件存在", existsSync(bin), `${arch} ${fileOut.replace(/\s+/g, " ").trim().slice(0, 80)}`);
    record("asar 已打包", existsSync(join(appPath, "Contents/Resources/app.asar")), "Contents/Resources/app.asar");

    // 签名/公证状态（默认仅报告；--require-signed 时作为门禁）。
    const verify = spawnSync("codesign", ["--verify", "--deep", "--strict", appPath], { encoding: "utf8" });
    const dv = spawnSync("codesign", ["-dvvv", appPath], { encoding: "utf8" });
    const dvText = `${dv.stdout || ""}${dv.stderr || ""}`;
    const authorities = [...dvText.matchAll(/Authority=(.+)/g)].map((m) => m[1].trim());
    const isAdhoc = /Signature=adhoc/.test(dvText);
    const signedValid = verify.status === 0 && authorities.length > 0 && !isAdhoc;
    const devId = authorities.some((a) => a.includes("Developer ID Application"));
    // 公证：spctl 通过 = Gatekeeper 接受（已公证签名）。
    const spctl = spawnSync("spctl", ["--assess", "--type", "execute", "--verbose=2", appPath], { encoding: "utf8" });
    const notarized = spctl.status === 0;

    const signatureSummary = signedValid
      ? `已签名${devId ? "（Developer ID）" : ""}${notarized ? " + 已公证" : "（未公证）"}`
      : isAdhoc
        ? "ad-hoc 签名（未公证，需用户绕过 Gatekeeper）"
        : "未签名（需用户绕过 Gatekeeper）";
    console.log(`      签名: ${signatureSummary}`);
    console.log(`      spctl: ${notarized ? "accepted" : "rejected"}${authorities.length ? ` | ${authorities.join(" / ")}` : ""}`);

    if (requireSigned) {
      record("已签名且公证", signedValid && devId && notarized, signatureSummary);
      if (!(signedValid && devId && notarized)) aborted();
    } else {
      record("签名状态已报告", true, signatureSummary);
      if (!(signedValid && devId && notarized)) {
        notes.push(`DMG 未签名/未公证（${signatureSummary}）：可作内部/评审分发；公网分发需配置 CSC 与公证 secrets 后加 --require-signed。`);
      }
    }
  } finally {
    if (device) spawnSync("hdiutil", ["detach", device, "-force"], { encoding: "utf8" });
    rmSync(mount, { recursive: true, force: true });
  }
}

printHeader();
checkTag();
sourceGates();
buildGates();
e2eGate();
if (wantDmg) dmgGate();

console.log("\n=== 结果汇总 ===");
for (const r of results) console.log(`${r.ok ? "✓" : "✗"} ${r.name}${r.detail ? ` — ${r.detail}` : ""}`);
for (const n of notes) console.log(`• ${n}`);

if (failures.length) aborted();
console.log(`\nRELEASE_OK 全部 ${results.length} 项门禁通过（版本 ${VERSION}）。`);
