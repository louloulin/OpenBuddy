import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type {
  KnowledgeVaultImportResult,
  KnowledgeVaultOrigin,
  KnowledgeVaultSource,
  KnowledgeVaultSourceDetail,
  KnowledgeVaultVersion,
} from "@openbuddy/protocol/knowledge-vault";
import { writeAtomic } from "../persistence/snapshots.js";
import type { Settings } from "../settings/settings.js";

/**
 * 资料舱（20261206 KB-4）：原始资料与笔记隔离。
 *
 * - 真相源：`knowledge/vault/<id>/v<n>.txt`（原始资料快照，按版本落盘）。
 * - 元数据：`knowledge/vault/<id>/source.json`（版本历史、内容哈希、来源）。
 * - 原始资料**永不写进 `notes/`**；AI 只能基于它产待审提案（`proposals.ts`）。
 * - 版本去重按内容哈希：内容没变就复用最新版本，刷新不会制造空版本。
 */

const MAX_CONTENT_BYTES = 2 * 1024 * 1024;
const MAX_VERSIONS = 200;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

interface SourceRecord {
  version: 1;
  id: string;
  title: string;
  origin: KnowledgeVaultOrigin;
  createdAt: string;
  updatedAt: string;
  versions: KnowledgeVaultVersion[];
}

export interface VaultImportInput {
  /** 资料标题（缺省用文件名 / 「未命名资料」）。 */
  title?: string;
  content: string;
  /** 来源；缺省视为文本粘贴。 */
  origin?: KnowledgeVaultOrigin;
  /** 版本备注（刷新时记原因）。 */
  note?: string;
  /** 追加到已存在的资料（刷新 / 文本修订）。 */
  sourceId?: string;
  now?: Date;
}

export class KnowledgeVault {
  readonly root: string;

  constructor(settings: Settings) {
    this.root = join(settings.dir, "knowledge", "vault");
  }

  /** 资料 id 是否合法（同时挡住路径穿越）。 */
  static isValidId(id: string): boolean {
    return ID_RE.test(id) && !id.includes("..");
  }

  private sourceDir(id: string): string {
    if (!KnowledgeVault.isValidId(id)) throw Error("knowledge_vault_invalid_id: 资料 id 非法");
    return join(this.root, id);
  }

  private recordPath(id: string): string {
    return join(this.sourceDir(id), "source.json");
  }

  private versionPath(id: string, version: number): string {
    return join(this.sourceDir(id), `v${version}.txt`);
  }

  private ensureDir(dir: string): void {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  private readRecord(id: string): SourceRecord | null {
    const path = this.recordPath(id);
    if (!existsSync(path)) return null;
    try {
      const raw = JSON.parse(readFileSync(path, "utf8")) as SourceRecord;
      if (!raw || raw.version !== 1 || raw.id !== id || !Array.isArray(raw.versions)) return null;
      return raw;
    } catch {
      return null;
    }
  }

  private writeRecord(record: SourceRecord): void {
    this.ensureDir(this.sourceDir(record.id));
    writeAtomic(this.recordPath(record.id), JSON.stringify(record, null, 2));
  }

  /** 最新版本文本（不存在返回 null）。 */
  readContent(id: string, version?: number): string | null {
    const record = this.readRecord(id);
    if (!record) return null;
    const target = version ?? record.versions[record.versions.length - 1]?.version;
    if (!target) return null;
    if (!record.versions.some((v) => v.version === target)) return null;
    const path = this.versionPath(id, target);
    if (!existsSync(path)) return null;
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  }

  /** 某份资料的对外视图（不含版本明细）。 */
  private summary(record: SourceRecord): KnowledgeVaultSource {
    const latest = record.versions[record.versions.length - 1];
    return {
      id: record.id,
      title: record.title,
      origin: { ...record.origin },
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      latestVersion: latest?.version ?? 0,
      versionCount: record.versions.length,
      hash: latest?.hash ?? "",
      bytes: latest?.bytes ?? 0,
      untrusted: true,
    };
  }

  /**
   * 导入 / 刷新一份资料。
   *
   * - 不传 `sourceId`：按来源 + 内容算稳定 id（同一文件重复导入落到同一份资料）。
   * - 传 `sourceId`：追加版本（刷新）。
   * - 内容哈希与最新版一致：不产生新版本，返回 `created: false`。
   */
  import(input: VaultImportInput): KnowledgeVaultImportResult {
    const content = String(input.content ?? "");
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > MAX_CONTENT_BYTES) throw Error("knowledge_vault_too_large: 资料超过 2 MB");
    const origin: KnowledgeVaultOrigin = input.origin ?? { kind: "text" };
    const title = (input.title ?? "").trim() || (origin.ref ? basename(origin.ref) : "") || "未命名资料";
    const now = input.now ?? new Date();
    const hash = createHash("sha256").update(content).digest("hex").slice(0, 16);

    let record: SourceRecord | null = null;
    if (input.sourceId) {
      record = this.readRecord(input.sourceId);
      if (!record) throw Error("knowledge_vault_not_found: 资料不存在");
    } else {
      // 文件按路径认身份（同一文件再导入 = 新版本）；文本按标题 + 内容认身份。
      const identity = origin.kind === "file" && origin.ref ? `file:${origin.ref}` : `text:${title}:${content}`;
      const id = `src-${createHash("sha256").update(identity).digest("hex").slice(0, 12)}`;
      record = this.readRecord(id);
      if (!record) {
        record = {
          version: 1,
          id,
          title,
          origin,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
          versions: [],
        };
      }
    }

    const latest = record.versions[record.versions.length - 1];
    if (latest && latest.hash === hash) {
      this.writeRecord(record);
      return { source: this.summary(record), created: false, version: latest.version };
    }
    if (record.versions.length >= MAX_VERSIONS) throw Error("knowledge_vault_too_many_versions: 版本过多");

    const version = (latest?.version ?? 0) + 1;
    this.ensureDir(this.sourceDir(record.id));
    writeAtomic(this.versionPath(record.id, version), content);
    record.title = title;
    record.origin = origin;
    record.updatedAt = now.toISOString();
    record.versions.push({
      version,
      createdAt: now.toISOString(),
      hash,
      bytes,
      note: input.note,
    });
    this.writeRecord(record);
    return { source: this.summary(record), created: true, version };
  }

  /** 资料列表（最近更新在前）。 */
  list(): KnowledgeVaultSource[] {
    if (!existsSync(this.root)) return [];
    const out: KnowledgeVaultSource[] = [];
    for (const name of readdirSync(this.root)) {
      if (!KnowledgeVault.isValidId(name)) continue;
      const record = this.readRecord(name);
      if (!record) continue;
      out.push(this.summary(record));
    }
    return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  }

  /** 资料详情（含版本历史）。非法 id / 不存在都返回 null。 */
  get(id: string): KnowledgeVaultSourceDetail | null {
    if (!KnowledgeVault.isValidId(id)) return null;
    const record = this.readRecord(id);
    if (!record) return null;
    return { ...this.summary(record), versions: record.versions.map((v) => ({ ...v })) };
  }

  /** 版本 diff：默认比较最新两版。 */
  diff(id: string, from?: number, to?: number): string {
    const record = this.readRecord(id);
    if (!record) throw Error("knowledge_vault_not_found: 资料不存在");
    const latest = record.versions[record.versions.length - 1]?.version ?? 0;
    const target = to ?? latest;
    const base = from ?? Math.max(1, target - 1);
    if (!record.versions.some((v) => v.version === base) || !record.versions.some((v) => v.version === target)) {
      throw Error("knowledge_vault_version_not_found: 版本不存在");
    }
    const oldText = this.readContent(id, base) ?? "";
    const newText = this.readContent(id, target) ?? "";
    return unifiedDiff(oldText, newText, `v${base}`, `v${target}`);
  }

  /** 删除一份资料（含所有版本）。 */
  remove(id: string): boolean {
    const dir = this.sourceDir(id);
    if (!existsSync(dir)) return false;
    rmSync(dir, { recursive: true, force: true });
    return true;
  }

  /** 统计：来源数 + 版本总数。 */
  stats(): { sources: number; versions: number } {
    const sources = this.list();
    return { sources: sources.length, versions: sources.reduce((sum, s) => sum + s.versionCount, 0) };
  }

  /** 内容完全相同的资料分组（去重提示用）。 */
  duplicateGroups(): Array<{ hash: string; ids: string[] }> {
    const byHash = new Map<string, string[]>();
    for (const source of this.list()) {
      if (!source.hash) continue;
      (byHash.get(source.hash) ?? byHash.set(source.hash, []).get(source.hash)!).push(source.id);
    }
    return [...byHash.entries()]
      .filter(([, ids]) => ids.length > 1)
      .map(([hash, ids]) => ({ hash, ids }));
  }

  /** 文件是否存在且是文件（宿主导入文件前自查）。 */
  static isFile(path: string): boolean {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  }
}

/**
 * 极简统一 diff：去掉公共前后缀，只展示变化区间（带 2 行上下文）。
 *
 * 不做完整 LCS——资料动辄上千行，逐行 LCS 的二次复杂度不值得；
 * 去前缀 / 后缀后把变化块整体标成 `-` / `+`，足够看清「这次刷新改了什么」。
 */
export function unifiedDiff(oldText: string, newText: string, fromLabel = "old", toLabel = "new"): string {
  const a = oldText.replace(/\r\n/g, "\n").split("\n");
  const b = newText.replace(/\r\n/g, "\n").split("\n");
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const context = 2;
  const start = Math.max(0, prefix - context);
  const aEnd = Math.min(a.length, a.length - suffix + context);
  const bEnd = Math.min(b.length, b.length - suffix + context);
  if (prefix === a.length && prefix === b.length) return "";
  const lines = [`--- ${fromLabel}`, `+++ ${toLabel}`, `@@ -${start + 1},${aEnd - start} +${start + 1},${bEnd - start} @@`];
  lines.push(...a.slice(start, prefix).map((line) => ` ${line}`));
  lines.push(...a.slice(prefix, a.length - suffix).map((line) => `-${line}`));
  lines.push(...b.slice(prefix, b.length - suffix).map((line) => `+${line}`));
  lines.push(...b.slice(b.length - suffix, bEnd).map((line) => ` ${line}`));
  return lines.join("\n");
}
