import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

/**
 * 安全审计日志 (G2-5 / 20261206 §5.4 #1)：哈希链 + 按天分段 + 保留策略。
 *
 * 与 WorkBuddy 审计日志同构：
 * - **按天分段**：每天一个 `security/audit/YYYY-MM-DD.jsonl`，便于直接查看 / 归档。
 * - **哈希链**：每行带 `schemaVersion / sequence / prevHash / hash`；`hash = sha256(固定字段数组 + prevHash)`，
 *   任何一行被改写或删除都会让后续 `prevHash` 对不上，`verify()` 能定位到具体文件与行号。
 * - **保留策略**：默认保留 30 天，写入跨天时自动裁剪更早的分段；裁剪前把锚点写进 `checkpoint.json`
 *   （`prunedThroughSequence / prunedThroughHash`），这样裁剪后剩余链仍可验证，且裁剪本身也记一条审计事件。
 * - **旧数据迁移**：旧的单文件 `security/audit.jsonl` 在首次启动时按原顺序补进链里，然后改名留存。
 *
 * 写入仍是追加、绝不联网；任何写盘失败都不阻断主流程（审计不能拖垮对话）。
 */

export type AuditAction =
  | "tool-allow"
  | "tool-deny"
  | "tool-ask"
  | "tool-resolve"
  | "policy-deny"
  | "policy-change"
  | "skill-review"
  | "tool-content-blocked"
  | "tool-content-allowed";

export interface AuditEvent {
  /** ISO 时间戳。 */
  ts: string;
  sessionId?: string;
  tool?: string;
  action: AuditAction;
  /** 被操作的对象：路径 / 命令 / 域名。 */
  target?: string;
  /** 决定原因（可读文本）。 */
  reason?: string;
  /** 谁做的决定：user / policy / system。 */
  actor?: string;
}

export interface AuditRecord extends AuditEvent {
  schemaVersion: number;
  sequence: number;
  prevHash: string;
  hash: string;
}

export interface AuditVerifyIssue {
  file: string;
  line: number;
  reason: "invalid-json" | "schema" | "shape" | "hash-mismatch" | "sequence-gap" | "prev-hash-mismatch";
}

export interface AuditVerifyResult {
  ok: boolean;
  /** 参与校验的记录数。 */
  records: number;
  /** 分段文件绝对路径（按天升序）。 */
  files: string[];
  firstSequence?: number;
  lastSequence?: number;
  lastHash?: string;
  /** 每个分段的 sha256，便于外部归档核对。 */
  fileSha256: Record<string, string>;
  retentionDays: number;
  brokenAt?: AuditVerifyIssue;
  verifiedAt: string;
}

export interface AuditCheckpoint {
  schemaVersion: number;
  retentionDays: number;
  prunedThroughSequence: number;
  prunedThroughHash: string;
  prunedFiles: string[];
  updatedAt: string;
}

export interface AuditPruneResult {
  prunedFiles: string[];
  retentionDays: number;
  checkpoint?: AuditCheckpoint;
}

export interface AuditLogOptions {
  /** 便于测试的时钟注入。 */
  now?: () => Date;
  /** 保留天数；默认 30，<=0 关闭自动裁剪。 */
  retentionDays?: number;
}

const SCHEMA_VERSION = 1;
const GENESIS_HASH = "0".repeat(64);
const DEFAULT_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 固定字段顺序的 canonical 串：写入与校验共用，避免键序歧义。 */
function hashRecord(record: {
  schemaVersion: number;
  sequence: number;
  ts: string;
  sessionId?: string;
  tool?: string;
  action: string;
  target?: string;
  reason?: string;
  actor?: string;
  prevHash: string;
}): string {
  const canonical = JSON.stringify([
    record.schemaVersion,
    record.sequence,
    record.ts,
    record.sessionId ?? null,
    record.tool ?? null,
    record.action,
    record.target ?? null,
    record.reason ?? null,
    record.actor ?? null,
    record.prevHash,
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

function sha256File(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

export class AuditLog {
  private loaded = false;
  private anchor: { sequence: number; hash: string } = { sequence: 0, hash: GENESIS_HASH };
  private prunedOnDay: string | undefined;
  private pruning = false;
  private readonly days: number;
  private readonly clock?: () => Date;

  constructor(
    /** 分段目录，例如 `<data>/security/audit`。 */
    private readonly dir: string,
    options: AuditLogOptions = {},
  ) {
    this.days = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
    this.clock = options.now;
  }

  private now(): Date {
    return this.clock ? this.clock() : new Date();
  }

  private today(): string {
    return this.now().toISOString().slice(0, 10);
  }

  private segmentPath(day: string): string {
    return join(this.dir, `${day}.jsonl`);
  }

  private checkpointPath(): string {
    return join(this.dir, "checkpoint.json");
  }

  /** 旧单文件路径：`<dir>.jsonl`（dir = .../security/audit → .../security/audit.jsonl）。 */
  private legacyPath(): string {
    return `${this.dir}.jsonl`;
  }

  /** 追加一条事件；写盘失败不影响主流程（安全日志不能拖垮对话）。 */
  append(event: AuditEvent): AuditRecord | undefined {
    try {
      this.ensureLoaded();
      this.maybePrune();
      const sequence = this.anchor.sequence + 1;
      const payload = {
        schemaVersion: SCHEMA_VERSION,
        sequence,
        ts: event.ts,
        sessionId: event.sessionId,
        tool: event.tool,
        action: event.action,
        target: event.target,
        reason: event.reason,
        actor: event.actor,
        prevHash: this.anchor.hash,
      };
      const record: AuditRecord = { ...payload, hash: hashRecord(payload) };
      appendFileSync(this.segmentPath(this.today()), `${JSON.stringify(record)}\n`, "utf8");
      this.anchor = { sequence, hash: record.hash };
      return record;
    } catch {
      /* 审计写盘失败不阻断工具调用 */
      return undefined;
    }
  }

  /** 读最近的若干条（最新在前）；跨天分段一并读取。 */
  read(limit = 200): AuditRecord[] {
    try {
      this.ensureLoaded();
      const files = this.segmentFiles();
      const out: AuditRecord[] = [];
      for (let fileIndex = files.length - 1; fileIndex >= 0 && out.length < limit; fileIndex--) {
        const records = this.readSegment(files[fileIndex]);
        for (let index = records.length - 1; index >= 0 && out.length < limit; index--) out.push(records[index]);
      }
      return out;
    } catch {
      return [];
    }
  }

  /** 校验整条链：hash、sequence 连续性、prevHash 衔接（含裁剪锚点）。 */
  verify(): AuditVerifyResult {
    const files = this.segmentFiles();
    const result: AuditVerifyResult = {
      ok: true,
      records: 0,
      files: files.map((name) => join(this.dir, name)),
      fileSha256: {},
      retentionDays: this.days,
      verifiedAt: this.now().toISOString(),
    };
    const checkpoint = this.readCheckpoint();
    let prevSequence = checkpoint ? checkpoint.prunedThroughSequence : 0;
    let prevHash = checkpoint ? checkpoint.prunedThroughHash : GENESIS_HASH;

    for (const name of files) {
      let raw: Buffer;
      try {
        raw = readFileSync(join(this.dir, name));
      } catch {
        return this.breakAt(result, name, 1, "invalid-json");
      }
      result.fileSha256[name] = sha256File(raw);
      const lines = raw.toString("utf8").split("\n");
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index].trim();
        if (!line) continue;
        let record: AuditRecord;
        try {
          record = JSON.parse(line) as AuditRecord;
        } catch {
          return this.breakAt(result, name, index + 1, "invalid-json");
        }
        if (!record || typeof record !== "object") return this.breakAt(result, name, index + 1, "invalid-json");
        if (record.schemaVersion !== SCHEMA_VERSION) return this.breakAt(result, name, index + 1, "schema");
        if (
          !Number.isInteger(record.sequence) ||
          typeof record.ts !== "string" ||
          typeof record.action !== "string" ||
          typeof record.prevHash !== "string" ||
          typeof record.hash !== "string"
        ) {
          return this.breakAt(result, name, index + 1, "shape");
        }
        const expected = hashRecord(record);
        if (expected !== record.hash) return this.breakAt(result, name, index + 1, "hash-mismatch");
        if (record.sequence !== prevSequence + 1) return this.breakAt(result, name, index + 1, "sequence-gap");
        if (record.prevHash !== prevHash) return this.breakAt(result, name, index + 1, "prev-hash-mismatch");
        prevSequence = record.sequence;
        prevHash = record.hash;
        result.records += 1;
        if (result.firstSequence === undefined) result.firstSequence = record.sequence;
        result.lastSequence = record.sequence;
        result.lastHash = record.hash;
      }
    }
    return result;
  }

  /** 按保留策略裁剪更早的分段；裁剪锚点写入 checkpoint，并记一条审计事件。 */
  prune(retentionDays = this.days): AuditPruneResult {
    if (this.pruning) return { prunedFiles: [], retentionDays };
    this.pruning = true;
    try {
      this.ensureLoaded();
      const days = Math.floor(retentionDays);
      if (!Number.isFinite(days) || days <= 0) return { prunedFiles: [], retentionDays: days > 0 ? days : 0 };
      const cutoff = new Date(this.now().getTime() - days * DAY_MS).toISOString().slice(0, 10);
      const doomed = this.segmentFiles().filter((name) => name.slice(0, 10) < cutoff);
      if (doomed.length === 0) return { prunedFiles: [], retentionDays: days };

      // 裁剪锚点：被删分段里最新的一条记录，保证剩余链还能校验。
      let anchorRecord: AuditRecord | undefined;
      for (let index = doomed.length - 1; index >= 0 && !anchorRecord; index--) {
        const records = this.readSegment(doomed[index]);
        anchorRecord = records[records.length - 1];
      }
      const checkpoint: AuditCheckpoint | undefined = anchorRecord
        ? {
            schemaVersion: SCHEMA_VERSION,
            retentionDays: days,
            prunedThroughSequence: anchorRecord.sequence,
            prunedThroughHash: anchorRecord.hash,
            prunedFiles: doomed.slice(),
            updatedAt: this.now().toISOString(),
          }
        : undefined;

      for (const name of doomed) {
        try {
          rmSync(join(this.dir, name), { force: true });
        } catch {
          /* 删不掉就留着，下次再试 */
        }
      }
      if (checkpoint) {
        try {
          writeFileSync(this.checkpointPath(), `${JSON.stringify(checkpoint, null, 2)}\n`, "utf8");
        } catch {
          /* checkpoint 写失败：剩余链仍可从头校验，只是裁剪后可能出现锚点缺口 */
        }
      }
      this.append({
        ts: this.now().toISOString(),
        action: "policy-change",
        actor: "policy",
        reason: `审计日志按保留策略裁剪：移除 ${doomed.length} 个分段（保留 ${days} 天）`,
      });
      return { prunedFiles: doomed, retentionDays: days, checkpoint };
    } finally {
      this.pruning = false;
    }
  }

  private breakAt(result: AuditVerifyResult, file: string, line: number, reason: AuditVerifyIssue["reason"]): AuditVerifyResult {
    result.ok = false;
    result.brokenAt = { file: join(this.dir, file), line, reason };
    return result;
  }

  private segmentFiles(): string[] {
    try {
      return readdirSync(this.dir)
        .filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
        .sort();
    } catch {
      return [];
    }
  }

  private readSegment(name: string): AuditRecord[] {
    try {
      const lines = readFileSync(join(this.dir, name), "utf8").split("\n");
      const records: AuditRecord[] = [];
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const record = JSON.parse(trimmed) as AuditRecord;
          if (record && Number.isInteger(record.sequence) && typeof record.hash === "string") records.push(record);
        } catch {
          /* 坏行跳过（verify 会单独报出来） */
        }
      }
      return records;
    } catch {
      return [];
    }
  }

  private readCheckpoint(): AuditCheckpoint | undefined {
    try {
      if (!existsSync(this.checkpointPath())) return undefined;
      const parsed = JSON.parse(readFileSync(this.checkpointPath(), "utf8")) as AuditCheckpoint;
      if (
        parsed &&
        Number.isInteger(parsed.prunedThroughSequence) &&
        typeof parsed.prunedThroughHash === "string"
      ) {
        return parsed;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    mkdirSync(this.dir, { recursive: true });
    if (this.segmentFiles().length === 0) this.migrateLegacy();
    const checkpoint = this.readCheckpoint();
    let anchor = checkpoint
      ? { sequence: checkpoint.prunedThroughSequence, hash: checkpoint.prunedThroughHash }
      : { sequence: 0, hash: GENESIS_HASH };
    const last = this.lastSegmentRecord();
    if (last && last.sequence >= anchor.sequence) anchor = { sequence: last.sequence, hash: last.hash };
    this.anchor = anchor;
    this.loaded = true;
  }

  private lastSegmentRecord(): AuditRecord | undefined {
    const files = this.segmentFiles();
    for (let fileIndex = files.length - 1; fileIndex >= 0; fileIndex--) {
      const records = this.readSegment(files[fileIndex]);
      if (records.length > 0) return records[records.length - 1];
    }
    return undefined;
  }

  /** 旧单文件按原顺序补进今天的链，然后改名留存（不删除用户数据）。 */
  private migrateLegacy(): void {
    const legacy = this.legacyPath();
    try {
      if (!existsSync(legacy) || !statSync(legacy).isFile()) return;
      const lines = readFileSync(legacy, "utf8").split("\n");
      let sequence = 0;
      let prevHash = GENESIS_HASH;
      const day = this.today();
      const chunk: string[] = [];
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let event: AuditEvent;
        try {
          event = JSON.parse(trimmed) as AuditEvent;
        } catch {
          continue;
        }
        if (!event || typeof event.ts !== "string" || typeof event.action !== "string") continue;
        sequence += 1;
        const payload = {
          schemaVersion: SCHEMA_VERSION,
          sequence,
          ts: event.ts,
          sessionId: event.sessionId,
          tool: event.tool,
          action: event.action,
          target: event.target,
          reason: event.reason,
          actor: event.actor,
          prevHash,
        };
        const record: AuditRecord = { ...payload, hash: hashRecord(payload) };
        prevHash = record.hash;
        chunk.push(JSON.stringify(record));
      }
      if (chunk.length > 0) appendFileSync(this.segmentPath(day), `${chunk.join("\n")}\n`, "utf8");
      this.anchor = { sequence, hash: prevHash };
      renameSync(legacy, `${legacy}.migrated-${this.now().toISOString().replace(/[:.]/g, "-")}`);
    } catch {
      /* 迁移失败就保持旧文件不动，下次再试 */
    }
  }

  private maybePrune(): void {
    if (this.pruning) return;
    const day = this.today();
    if (this.prunedOnDay === day) return;
    this.prunedOnDay = day;
    this.prune();
  }
}
