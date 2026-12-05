/**
 * 有上限的 ZIP 读取（DOCX 预览用）—— 防 ZIP bomb 与路径穿越。
 *
 * OOXML 就是 ZIP。解压前先读中央目录拿到每个部件的声明大小，
 * 超限直接拒绝整个文件；解压时再按条目过滤，避免单个部件把内存吃满。
 */
import { unzipSync } from "fflate";

export interface ZipLimits {
  /** 压缩包本身的最大字节数。 */
  maxBytes: number;
  /** 最大条目数。 */
  maxEntries: number;
  /** 所有条目解压后总大小上限。 */
  maxTotalUncompressed: number;
  /** 单个条目解压后大小上限。 */
  maxEntryUncompressed: number;
  /** 单个条目压缩比上限（解压大小 / 压缩大小）。 */
  maxRatio: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxBytes: 32 * 1024 * 1024,
  maxEntries: 2000,
  maxTotalUncompressed: 64 * 1024 * 1024,
  maxEntryUncompressed: 16 * 1024 * 1024,
  maxRatio: 200,
};

export type ZipGuardCode =
  | "too_large"
  | "too_many_entries"
  | "entry_too_large"
  | "ratio_too_high"
  | "unsafe_name"
  | "bad_zip";

export class ZipGuardError extends Error {
  constructor(readonly code: ZipGuardCode, message: string) {
    super(message);
    this.name = "ZipGuardError";
  }
}

export interface ZipEntryInfo {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  method: number;
  /** 解压后超过单条目上限：跳过这个部件，其余照常解包。 */
  oversized?: boolean;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;

/** 读中央目录：拿到每个部件的名字与声明大小（不解压）。 */
export function inspectZip(bytes: Uint8Array, limits: ZipLimits = DEFAULT_ZIP_LIMITS): ZipEntryInfo[] {
  if (bytes.length > limits.maxBytes) {
    throw new ZipGuardError("too_large", `文件超过 ${Math.round(limits.maxBytes / 1024 / 1024)} MB 上限`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const floor = Math.max(0, bytes.length - 22 - 0xffff);
  for (let i = bytes.length - 22; i >= floor; i--) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipGuardError("bad_zip", "不是有效的 ZIP 文件");
  const total = view.getUint16(eocd + 10, true);
  const dirSize = view.getUint32(eocd + 12, true);
  const dirOffset = view.getUint32(eocd + 16, true);
  if (total === 0xffff || dirSize === 0xffffffff || dirOffset === 0xffffffff) {
    throw new ZipGuardError("too_large", "暂不支持 ZIP64 压缩包");
  }
  if (total > limits.maxEntries) {
    throw new ZipGuardError("too_many_entries", `包内条目过多（${total} > ${limits.maxEntries}）`);
  }
  if (dirOffset + dirSize > bytes.length) throw new ZipGuardError("bad_zip", "ZIP 中央目录损坏");

  const entries: ZipEntryInfo[] = [];
  let offset = dirOffset;
  let totalUncompressed = 0;
  for (let i = 0; i < total; i++) {
    if (offset + 46 > bytes.length) throw new ZipGuardError("bad_zip", "ZIP 中央目录损坏");
    if (view.getUint32(offset, true) !== CENTRAL_SIGNATURE) throw new ZipGuardError("bad_zip", "ZIP 中央目录损坏");
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const nameStart = offset + 46;
    if (nameStart + nameLen > bytes.length) throw new ZipGuardError("bad_zip", "ZIP 条目名损坏");
    const name = new TextDecoder("utf-8").decode(bytes.subarray(nameStart, nameStart + nameLen));
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      throw new ZipGuardError("too_large", "暂不支持 ZIP64 条目");
    }
    if (!isSafeEntryName(name)) throw new ZipGuardError("unsafe_name", `包内路径非法：${name.slice(0, 80)}`);
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > limits.maxTotalUncompressed) {
      throw new ZipGuardError("too_large", "包内解压后体积超限");
    }
    if (compressedSize > 0 && uncompressedSize / compressedSize > limits.maxRatio) {
      throw new ZipGuardError("ratio_too_high", `包内条目压缩比异常：${name.slice(0, 80)}`);
    }
    entries.push({
      name,
      compressedSize,
      uncompressedSize,
      method,
      oversized: uncompressedSize > limits.maxEntryUncompressed,
    });
    offset = nameStart + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** 条目名必须是包内相对路径（防 zip slip / 绝对路径）。 */
export function isSafeEntryName(name: string): boolean {
  if (!name || name.length > 512) return false;
  if (name.startsWith("/") || name.startsWith("\\")) return false;
  if (/^[A-Za-z]:/.test(name)) return false;
  if (/[\u0000-\u001f]/.test(name)) return false;
  return !name.split(/[\\/]/).includes("..");
}

export interface BoundedZip {
  /** 解压后的部件表。 */
  files: Record<string, Uint8Array>;
  /** 因单条目上限被跳过的部件。 */
  skipped: string[];
}

/**
 * 有上限地解压：先按中央目录校验整体规模，再逐条目过滤。
 * 超过单条目上限的部件被跳过（不算失败），其余照常返回。
 */
export function readZipBounded(
  bytes: Uint8Array,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
): BoundedZip {
  const entries = inspectZip(bytes, limits);
  const oversized = new Set(
    entries
      .filter((entry) => entry.oversized)
      .map((entry) => entry.name),
  );
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (file) => !oversized.has(file.name),
    });
  } catch (error) {
    throw new ZipGuardError("bad_zip", `ZIP 解压失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
  return { files, skipped: [...oversized] };
}
