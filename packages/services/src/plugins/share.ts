import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { writeZip, type ZipEntry } from "../skills/zip.js";
import type { PluginManifest } from "./manifest.js";
import { scanPlugin, type ScanFinding } from "./scan.js";

/**
 * 插件分享 (20261130-buddy B4-2)：导出 zip = 插件文件 + `openbuddy-share.json`
 * （sha256 文件清单 + 清单摘要 + ed25519 签名 + 公钥）。签名密钥是本机的 ed25519 私钥，
 * 存在 `<plugins>/keys/share-ed25519.pem`（目录 0700、文件 0600），首次导出时生成。
 * 分享前必须通过门禁扫描：任何 `block` 级发现都拒绝导出并返回原因。
 */
export const SHARE_MANIFEST = "openbuddy-share.json";

export interface ShareManifest {
  format: "openbuddy-plugin-share";
  version: 1;
  plugin: { id: string; name: string; version: string };
  algorithm: "sha256";
  files: Record<string, string>;
  /** sha256 over the canonical `path:hash\n` list (清单摘要). */
  digest: string;
  signature: { algorithm: "ed25519"; publicKey: string; value: string };
  createdAt: number;
}

export type ShareResult =
  | { ok: true; zip: Buffer; manifest: ShareManifest; findings: ScanFinding[] }
  | { ok: false; reasons: string[]; findings: ScanFinding[] };

const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

/** Canonical digest over sorted `path:sha256` lines. */
export function shareDigest(files: Record<string, string>): string {
  return sha256(Object.keys(files).sort().map((rel) => `${rel}:${files[rel]}\n`).join(""));
}

/** Load (or create on first use) the local ed25519 signing key. */
export function shareKey(keysDir: string): { privateKey: KeyObject; publicKey: string } {
  const path = join(keysDir, "share-ed25519.pem");
  if (!existsSync(path)) {
    mkdirSync(keysDir, { recursive: true, mode: 0o700 });
    const { privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(path, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  }
  try {
    chmodSync(path, 0o600);
  } catch {
    // best effort (Windows)
  }
  const privateKey = createPrivateKey(readFileSync(path));
  const publicKey = createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64");
  return { privateKey, publicKey };
}

function filesOf(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out.push(relative(root, path).split("\\").join("/"));
    }
  };
  walk(root);
  return out.filter((rel) => rel !== SHARE_MANIFEST).sort();
}

/** Build a signed share zip of the plugin at `root`, or the reasons it can't be shared. */
export function buildShare(root: string, manifest: PluginManifest, keysDir: string, now = Date.now()): ShareResult {
  const findings = scanPlugin(root);
  const blocked = findings.filter((finding) => finding.severity === "block");
  if (blocked.length)
    return { ok: false, findings, reasons: blocked.map((f) => `${f.file}:${f.line} ${f.rule}`) };
  const rels = filesOf(root);
  const files: Record<string, string> = {};
  for (const rel of rels) files[rel] = sha256(readFileSync(join(root, rel)));
  const digest = shareDigest(files);
  const key = shareKey(keysDir);
  const share: ShareManifest = {
    format: "openbuddy-plugin-share",
    version: 1,
    plugin: { id: manifest.id, name: manifest.name, version: manifest.version },
    algorithm: "sha256",
    files,
    digest,
    signature: { algorithm: "ed25519", publicKey: key.publicKey, value: sign(null, Buffer.from(digest), key.privateKey).toString("base64") },
    createdAt: now,
  };
  const entries: ZipEntry[] = rels.map((rel) => ({ name: `${manifest.id}/${rel}`, bytes: readFileSync(join(root, rel)) }));
  entries.push({ name: `${manifest.id}/${SHARE_MANIFEST}`, bytes: Buffer.from(`${JSON.stringify(share, null, 2)}\n`) });
  return { ok: true, zip: writeZip(entries), manifest: share, findings };
}

/** Check a share manifest against extracted files (`rel → bytes`, relative to the plugin root). */
export function verifyShare(share: ShareManifest, files: Map<string, Buffer>): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (share.format !== "openbuddy-plugin-share" || share.algorithm !== "sha256" || share.signature?.algorithm !== "ed25519")
    return { ok: false, reasons: ["分享清单格式不受支持"] };
  if (shareDigest(share.files) !== share.digest) reasons.push("清单摘要不一致");
  try {
    const key = createPublicKey({ key: Buffer.from(share.signature.publicKey, "base64"), format: "der", type: "spki" });
    if (!verify(null, Buffer.from(share.digest), key, Buffer.from(share.signature.value, "base64"))) reasons.push("签名无效");
  } catch {
    reasons.push("签名无效");
  }
  for (const [rel, hash] of Object.entries(share.files)) {
    const bytes = files.get(rel);
    if (!bytes) reasons.push(`缺少文件：${rel}`);
    else if (sha256(bytes) !== hash) reasons.push(`文件被改动：${rel}`);
  }
  for (const rel of files.keys()) if (rel !== SHARE_MANIFEST && !(rel in share.files)) reasons.push(`多出未签名的文件：${rel}`);
  return { ok: reasons.length === 0, reasons };
}

/** Write bytes to `path`, creating parents. */
export function writeShareFile(path: string, bytes: Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}
