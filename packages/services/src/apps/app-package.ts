import { execFile } from "node:child_process";
import { lstat, mkdir, readdir, readFile, rm, symlink, copyFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

/**
 * OpenBuddy 标准应用包 (20261130-upup-dynamic)。
 *
 * 一个 `.obapp`（gzip tar）就是一个**已经装好依赖**的 Pi 包目录：
 *
 *   package.json            # name/version + pi.app + pi.extensions/skills/...
 *   node_modules/           # 生产依赖（打包机 npm install --omit=dev 的结果）
 *   .openbuddy-app.json     # 包标记：格式版本、id、version、commit、links
 *
 * 归档里**不放符号链接**（Windows 解压 tar 链接需要开发者模式），由 `links` 记录，
 * 安装时重建（win32 用 junction）。用户机器上只做「解压 → 校验 → 登记本地 Pi 包」，
 * 不跑 git / npm。
 */
export const APP_PACKAGE_MARKER = ".openbuddy-app.json";
export const APP_PACKAGE_FORMAT = 1;
export const APP_PACKAGE_EXTENSIONS = [".obapp", ".tgz", ".tar.gz"];

export interface AppPackageLink {
  /** 链接自身，相对包根，`/` 分隔。 */
  path: string;
  /** 链接目标，相对链接所在目录。 */
  target: string;
}

export interface AppPackageMarker {
  format: number;
  id: string;
  version?: string;
  commit?: string;
  packedAt?: string;
  links: AppPackageLink[];
}

const run = promisify(execFile);
/** 条目数上限：UpUp 约 3 万个文件，留足余量，防止恶意包撑爆磁盘 inode。 */
const MAX_ENTRIES = 200_000;

/** 读包标记；没有或坏掉时返回 undefined。 */
export function readAppPackageMarker(root: string): AppPackageMarker | undefined {
  const path = join(root, APP_PACKAGE_MARKER);
  if (!existsSync(path)) return undefined;
  try {
    return parseMarker(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return undefined;
  }
}

function parseMarker(raw: unknown): AppPackageMarker | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== "string" || !record.id.trim()) return undefined;
  const links = Array.isArray(record.links)
    ? record.links.filter(
        (link): link is AppPackageLink =>
          !!link && typeof (link as AppPackageLink).path === "string" && typeof (link as AppPackageLink).target === "string",
      )
    : [];
  return {
    format: typeof record.format === "number" ? record.format : 0,
    id: record.id.trim(),
    ...(typeof record.version === "string" ? { version: record.version } : {}),
    ...(typeof record.commit === "string" ? { commit: record.commit } : {}),
    ...(typeof record.packedAt === "string" ? { packedAt: record.packedAt } : {}),
    links,
  };
}

/** 归档条目是否安全：相对路径、无 `..`、无盘符/UNC。 */
export function isSafeEntry(name: string): boolean {
  const clean = name.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!clean || clean === ".") return true;
  if (clean.startsWith("/") || /^[a-zA-Z]:/.test(clean)) return false;
  return !clean.split("/").some((part) => part === "..");
}

/** `inside(root, p)`：p 解析后仍在 root 内。 */
const inside = (root: string, path: string) => {
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/** 系统自带 tar（macOS/Linux 的 bsdtar/GNU tar，Windows 10+ 的 System32\tar.exe）。 */
const tarBin = () => (process.platform === "win32" && process.env.SystemRoot ? join(process.env.SystemRoot, "System32", "tar.exe") : "tar");

async function listEntries(file: string): Promise<string[]> {
  const { stdout } = await run(tarBin(), ["-tzf", file], { maxBuffer: 512 * 1024 * 1024 });
  return stdout.split(/\r?\n/).filter(Boolean);
}

/** 解压后逐项检查：归档里出现链接、设备文件等一律拒绝（链接只能由 marker 重建）。 */
async function assertPlainTree(root: string): Promise<void> {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(path);
      else if (!entry.isFile()) throw new Error(`invalid_app_package: 应用包里不允许链接或特殊文件：${relative(root, path)}`);
    }
  }
}

/**
 * 解压应用包到 `dest`（必须不存在或为空）。返回包标记；不重建链接——链接要等目录
 * 搬到最终位置后再建（win32 junction 是绝对路径，搬目录会失效）。
 */
export async function extractAppPackage(file: string, dest: string): Promise<AppPackageMarker> {
  const entries = await listEntries(file).catch((error: unknown) => {
    throw new Error(`invalid_app_package: 不是有效的应用包（gzip tar）：${error instanceof Error ? error.message : String(error)}`);
  });
  if (!entries.length) throw new Error("invalid_app_package: 应用包是空的");
  if (entries.length > MAX_ENTRIES) throw new Error(`invalid_app_package: 应用包条目过多（${entries.length}）`);
  const bad = entries.find((name) => !isSafeEntry(name));
  if (bad) throw new Error(`invalid_app_package: 不安全的路径：${bad}`);
  await mkdir(dest, { recursive: true });
  await run(tarBin(), ["-xzf", file, "-C", dest], { maxBuffer: 64 * 1024 * 1024 });
  await assertPlainTree(dest);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(join(dest, APP_PACKAGE_MARKER), "utf8"));
  } catch {
    throw new Error(`invalid_app_package: 缺少 ${APP_PACKAGE_MARKER}，不是 OpenBuddy 应用包`);
  }
  const marker = parseMarker(raw);
  if (!marker) throw new Error(`invalid_app_package: ${APP_PACKAGE_MARKER} 缺少 id`);
  if (marker.format > APP_PACKAGE_FORMAT) throw new Error(`invalid_app_package: 应用包格式 ${marker.format} 需要更新版本的 OpenBuddy`);
  return marker;
}

/**
 * 按 marker 重建链接。链接本身和目标都必须在包根内；目标不存在时跳过（npm 的悬空链接）。
 * win32：目录用 junction（不需要开发者模式），文件直接复制。
 */
export async function restoreAppPackageLinks(root: string, links: AppPackageLink[], platform = process.platform): Promise<number> {
  let made = 0;
  for (const link of links) {
    if (!isSafeEntry(link.path) || isAbsolute(link.target)) throw new Error(`invalid_app_package: 不安全的链接：${link.path}`);
    const at = join(root, ...link.path.split("/"));
    const target = resolve(dirname(at), ...link.target.split("/"));
    if (!inside(root, at) || !inside(root, target)) throw new Error(`invalid_app_package: 链接越界：${link.path} → ${link.target}`);
    const stat = await lstat(target).catch(() => null);
    if (!stat) continue;
    await mkdir(dirname(at), { recursive: true });
    await rm(at, { recursive: true, force: true });
    if (platform === "win32") {
      if (stat.isDirectory()) await symlink(target, at, "junction");
      else await copyFile(target, at);
    } else {
      await symlink(link.target.split("/").join(sep), at, stat.isDirectory() ? "dir" : "file");
    }
    made += 1;
  }
  return made;
}

export const isAppPackageFile = (path: string) => APP_PACKAGE_EXTENSIONS.some((ext) => path.toLowerCase().endsWith(ext));

/** 目录名里的版本段：去掉不能做文件名的字符。 */
export const packageDirName = (marker: Pick<AppPackageMarker, "version" | "commit">, fallback: string) =>
  `${marker.version ?? "0"}-${(marker.commit ?? fallback).slice(0, 8)}`.replace(/[^\w.-]+/g, "_");

/** 应用 id 做目录名（`@scope/name` → `scope__name`）。 */
export const appDirName = (id: string) => id.replace(/^@/, "").replace(/[^\w.-]+/g, "__");
