#!/usr/bin/env node
/**
 * 把已构建好的安装包同步到 GitCode Release（国内下载/更新镜像）。
 *
 * 真实机制（2026-12-02 对 catorai/Openbuddy 实测）：
 *   1. 按 tag 查 Release（GET /repos/{owner}/{repo}/releases/tags/{tag}），不存在则创建
 *      （POST /releases，release_status=latest|pre；响应没有 id，后续一律用 tag 定位）；
 *   2. 每个文件先 GET /releases/{tag}/upload_url?file_name=<name> 拿华为 OBS 预签名地址，
 *      再按其返回的 url + headers 用 curl PUT（用 fetch 会因 header 规范化 401）；
 *      同名文件再 PUT 即覆盖（203），资产不重复；
 *   3. 读取 Release 的 assets，取 type=attach 的 `browser_download_url`
 *      （形如 https://gitcode.com/{repo}/releases/download/{tag}/{file}，匿名可下），
 *      据此生成**指向 GitCode 直链**的 latest.json 并上传（桌面 dmg/exe 才有）。
 *
 * 前提：GitCode 仓库需已有该 tag（CI 在 mirror 前用同一 token `git push` tag）。
 * 端点可用 GITCODE_API_BASE 覆盖；PUT 用 curl（runner 自带）。
 */
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildManifest, collectInstallers } from "./generate-update-manifest.mjs";

const API = (process.env.GITCODE_API_BASE || "https://api.gitcode.com/api/v5").replace(/\/+$/, "");
const REPO = process.env.GITCODE_REPO || "catorai/Openbuddy";
const TOKEN = process.env.GITCODE_TOKEN || "";
const VERSION =
  process.env.GITCODE_VERSION ||
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const CHANNEL = process.env.GITCODE_CHANNEL === "beta" ? "beta" : "stable";
const PRERELEASE = process.env.GITCODE_PRERELEASE === "true" || CHANNEL === "beta";
const NOTES = process.env.GITCODE_NOTES || "";
const TARGET = process.env.GITCODE_TARGET || "";
const TAG =
  process.env.GITCODE_TAG ||
  (process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME : `v${VERSION}`);
const NAME = process.env.GITCODE_NAME || TAG;

// latest.json is regenerated from the GitCode asset URLs, so it is never uploaded verbatim.
const ASSET_EXTS = new Set(["dmg", "exe", "sha256", "apk", "aab", "ipa"]);

const argv = process.argv.slice(2);
const dirArg = argv.indexOf("--dir");
const dir = resolve(dirArg >= 0 ? argv[dirArg + 1] : "installers");

const log = (msg) => console.log(`[gitcode] ${msg}`);
const fail = (msg) => {
  console.error(`[gitcode] FAIL ${msg}`);
  process.exit(2);
};

if (!TOKEN) {
  log("GITCODE_TOKEN 未配置，跳过 GitCode 镜像。");
  process.exit(0);
}

const auth = { authorization: `Bearer ${TOKEN}`, accept: "application/json" };

async function getJson(path) {
  const res = await fetch(`${API}${path}`, { headers: auth });
  if (!res.ok) return { ok: false, status: res.status, text: await res.text().catch(() => "") };
  return { ok: true, body: await res.json().catch(() => null) };
}

/** Create the Release if it does not exist yet (GitCode returns no id; we address it by tag). */
async function ensureRelease() {
  const found = await getJson(`/repos/${REPO}/releases/tags/${encodeURIComponent(TAG)}`);
  if (found.ok) {
    log(`复用已有 Release ${TAG}`);
    return found.body;
  }
  log(`创建 Release ${TAG}`);
  const res = await fetch(`${API}/repos/${REPO}/releases`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({
      tag_name: TAG,
      name: NAME,
      body: NOTES || `OpenBuddy ${VERSION}`,
      release_status: PRERELEASE ? "pre" : "latest",
      ...(TARGET ? { target_commitish: TARGET } : {}),
    }),
  });
  if (!res.ok) fail(`创建 Release 失败：${res.status} ${await res.text().catch(() => "")}`);
  return res.json().catch(() => null);
}

/** Upload one file: ask GitCode for an OBS presigned URL, then PUT via curl (fetch normalizes headers → 401). */
async function uploadFile(filePath, fileName) {
  const upRes = await fetch(
    `${API}/repos/${REPO}/releases/${encodeURIComponent(TAG)}/upload_url?file_name=${encodeURIComponent(fileName)}&access_token=${encodeURIComponent(TOKEN)}`,
    { headers: auth },
  );
  if (!upRes.ok) fail(`获取上传地址失败 (${fileName})：${upRes.status} ${await upRes.text().catch(() => "")}`);
  const upload = await upRes.json().catch(() => null);
  if (!upload?.url) fail(`上传地址响应缺少 url (${fileName})`);

  const args = ["-sS", "-o", "/dev/null", "-w", "%{http_code}", "-X", "PUT"];
  for (const [key, value] of Object.entries(upload.headers || {})) args.push("-H", `${key}: ${value}`);
  args.push("--data-binary", `@${filePath}`, upload.url);
  const put = spawnSync("curl", args, { encoding: "utf8" });
  const code = (put.stdout || "").trim();
  if (put.status !== 0 || !/^(200|201|203)$/.test(code)) {
    fail(`上传 ${fileName} 失败：curl=${put.status} http=${code || "?"} ${put.stderr || ""}`);
  }
  log(`已上传 ${fileName} (${code})`);
}

async function main() {
  await ensureRelease();

  const files = readdirSync(dir).filter((name) => {
    const ext = name.split(".").pop()?.toLowerCase();
    return ext && ASSET_EXTS.has(ext) && statSync(join(dir, name)).isFile();
  });
  if (!files.length) fail(`目录里没有可上传的资产：${dir}`);
  for (const file of files) await uploadFile(join(dir, file), file);

  const after = await getJson(`/repos/${REPO}/releases/tags/${encodeURIComponent(TAG)}`);
  const attachUrl = new Map(
    (after.ok ? after.body?.assets || [] : [])
      .filter((a) => a.type === "attach" || (a.type === undefined && a.name))
      .map((a) => [a.name, a.browser_download_url]),
  );

  const installers = await collectInstallers(dir);
  if (!installers.length) {
    log("没有桌面安装包，跳过 latest.json（移动端只同步附件）。");
    return;
  }
  const mapped = installers.map((asset) => ({
    ...asset,
    // Prefer the real attachment URL; fall back to the documented stable pattern.
    url: attachUrl.get(asset.fileName) || `https://gitcode.com/${REPO}/releases/download/${TAG}/${asset.fileName}`,
  }));
  const manifest = buildManifest({
    version: VERSION,
    channel: CHANNEL,
    repo: REPO,
    tag: TAG,
    notes: NOTES,
    assets: mapped,
  });
  const outPath = join(dir, "latest.json");
  writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`);
  log(`生成 GitCode 版 latest.json（${Object.keys(manifest.downloads).join(", ")}）`);
  await uploadFile(outPath, "latest.json");
  log("完成。");
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
