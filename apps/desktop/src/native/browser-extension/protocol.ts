import { createHash } from 'node:crypto';

/**
 * 桌面端与 Chrome 扩展之间的桥协议（20261206 BR-4）。
 *
 * 三段链路：Chrome 扩展 ←(native messaging)→ native host 垫片 ←(本机套接字)→ 桌面主进程。
 * 垫片只做字节搬运：Chrome 侧用 4 字节小端长度前缀（native messaging 规定），
 * 主进程侧用 NDJSON（一行一条 JSON），便于抓包排查。两侧的信封结构完全一致。
 */

export const BROWSER_BRIDGE_PROTOCOL_VERSION = 1;

/** 扩展与主进程之间流通的信封。 */
export interface BridgeEnvelope {
  id?: string;
  method?: string;
  protocolVersion?: number;
  payload?: Record<string, unknown>;
  ok?: boolean;
  result?: unknown;
  error?: { message?: string } | string;
  /** 分块传输的大对象描述（截图 / PDF）。 */
  blobId?: string;
  totalSize?: number;
  sha256?: string;
  mime?: string;
}

const MAX_LINE_BYTES = 1024 * 1024;

/** 一条 NDJSON 消息的编码。 */
export function encodeLine(envelope: BridgeEnvelope): string {
  return `${JSON.stringify(envelope)}\n`;
}

/**
 * 按行切分增量缓冲。返回解析出的信封与剩余缓冲；
 * 非法 JSON 不抛异常，而是作为错误信封交给上层记录，避免一条坏消息打断整条连接。
 */
export function decodeLines(buffer: string): { envelopes: BridgeEnvelope[]; rest: string } {
  const envelopes: BridgeEnvelope[] = [];
  let rest = buffer;
  let index = rest.indexOf('\n');
  while (index >= 0) {
    const line = rest.slice(0, index).trim();
    rest = rest.slice(index + 1);
    if (line.length > 0) {
      if (line.length > MAX_LINE_BYTES) {
        envelopes.push({ ok: false, error: { message: 'bridge message exceeds the size limit' } });
      } else {
        try {
          const parsed: unknown = JSON.parse(line);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) envelopes.push(parsed as BridgeEnvelope);
          else envelopes.push({ ok: false, error: { message: 'bridge message must be a JSON object' } });
        } catch {
          envelopes.push({ ok: false, error: { message: 'bridge message is not valid JSON' } });
        }
      }
    }
    index = rest.indexOf('\n');
  }
  return { envelopes, rest };
}

/** 错误信封的统一形状。 */
export function errorEnvelope(message: string): BridgeEnvelope {
  return { ok: false, error: { message } };
}

/** 待重组的大对象。 */
export interface PendingBlob {
  blobId: string;
  mime?: string;
  totalSize: number;
  sha256: string;
  chunks: Buffer[];
  received: number;
}

/**
 * 大对象重组器：扩展侧的截图与 PDF 会超过单条消息上限，走
 * `blob.begin` → `blob.chunk` → `blob.end` 三段。整块 sha256 必须匹配才算成功。
 */
export class BlobAssembler {
  private readonly pending = new Map<string, PendingBlob>();

  begin(payload: Record<string, unknown>): void {
    const blobId = typeof payload.blobId === 'string' ? payload.blobId : undefined;
    const sha256 = typeof payload.sha256 === 'string' ? payload.sha256 : undefined;
    const totalSize = typeof payload.totalSize === 'number' ? payload.totalSize : undefined;
    if (!blobId || !sha256 || totalSize === undefined) return;
    if (totalSize > 512 * 1024 * 1024) return;
    this.pending.set(blobId, { blobId, mime: typeof payload.mime === 'string' ? payload.mime : undefined, totalSize, sha256, chunks: [], received: 0 });
  }

  chunk(payload: Record<string, unknown>): void {
    const blobId = typeof payload.blobId === 'string' ? payload.blobId : undefined;
    const base64 = typeof payload.base64 === 'string' ? payload.base64 : undefined;
    if (!blobId || !base64) return;
    const blob = this.pending.get(blobId);
    if (!blob) return;
    const buffer = Buffer.from(base64, 'base64');
    blob.chunks.push(buffer);
    blob.received += buffer.byteLength;
  }

  /** 结束并校验；返回重组后的字节，校验失败返回 undefined。 */
  end(payload: Record<string, unknown>): { blobId: string; bytes: Buffer; mime?: string } | undefined {
    const blobId = typeof payload.blobId === 'string' ? payload.blobId : undefined;
    if (!blobId) return undefined;
    const blob = this.pending.get(blobId);
    if (!blob) return undefined;
    this.pending.delete(blobId);
    const bytes = Buffer.concat(blob.chunks);
    if (bytes.byteLength !== blob.totalSize) return undefined;
    if (createHash('sha256').update(bytes).digest('hex') !== blob.sha256) return undefined;
    return { blobId, bytes, mime: blob.mime };
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}
