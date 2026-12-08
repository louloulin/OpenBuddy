/**
 * 受管后端的观察缓冲（20261207 BR-3）。
 *
 * 与扩展侧 `observeBuffers` 一致：console / network / pageErrors / downloads
 * 四类环形缓冲，各最多 500 条；条目形状 `{ at, level, text, url?, tabId? }`，
 * `observe.read` 用 `since`（严格大于）与可选 `tabId` 过滤。
 */

export const OBSERVE_CAPACITY = 500;

export type ObserveKind = 'console' | 'network' | 'pageErrors' | 'downloads';

export interface ObserveEntry {
  at: number;
  level: string;
  text: string;
  url?: string;
  tabId?: number;
}

export interface ObserveText {
  level: string;
  text: string;
  url?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 把对外的 kind 归一化；未知通道抛错，由上层转成失败结果。 */
export function normalizeObserveKind(kind: string): ObserveKind {
  switch (kind) {
    case 'console':
      return 'console';
    case 'network':
      return 'network';
    case 'pageErrors':
    case 'page_errors':
    case 'errors':
      return 'pageErrors';
    case 'downloads':
    case 'download':
      return 'downloads';
    default:
      throw new Error(`Unsupported observe kind: ${kind}`);
  }
}

function stringifyArgument(argument: unknown): string {
  if (!isRecord(argument)) return '';
  if (Object.prototype.hasOwnProperty.call(argument, 'value')) {
    try {
      const text = JSON.stringify(argument.value);
      return typeof text === 'string' ? text : '';
    } catch {
      return String(argument.value);
    }
  }
  if (typeof argument.description === 'string') return argument.description;
  if (typeof argument.type === 'string') return argument.type;
  return '';
}

/** `Runtime.consoleAPICalled` → 观察条目内容。 */
export function mapConsoleEvent(params: unknown): ObserveText {
  const record = isRecord(params) ? params : {};
  const args = Array.isArray(record.args) ? record.args : [];
  const text = args
    .map(stringifyArgument)
    .filter((part) => part.length > 0)
    .join(' ');
  return {
    level: typeof record.type === 'string' ? record.type : 'log',
    text,
  };
}

/** `Runtime.exceptionThrown` → 观察条目内容。 */
export function mapExceptionEvent(params: unknown): ObserveText {
  const record = isRecord(params) ? params : {};
  const details = isRecord(record.exceptionDetails) ? record.exceptionDetails : {};
  const exception = isRecord(details.exception) ? details.exception : {};
  const text = [details.text, exception.description]
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join(' - ');
  const url = typeof details.url === 'string' ? details.url : undefined;
  return { level: 'exception', text, ...(url === undefined ? {} : { url }) };
}

/** `Network.responseReceived` → 观察条目内容（与扩展一致，只看响应）。 */
export function mapNetworkResponse(params: unknown): ObserveText {
  const record = isRecord(params) ? params : {};
  const response = isRecord(record.response) ? record.response : {};
  const url = typeof response.url === 'string' ? response.url : '';
  const mime = typeof response.mimeType === 'string' && response.mimeType ? response.mimeType : 'unknown';
  const status = typeof response.status === 'number' && response.status > 0 ? String(response.status) : 'response';
  return {
    level: status,
    text: `${url} (${mime})`,
    ...(url ? { url } : {}),
  };
}

export interface DownloadBeginInfo {
  guid: string;
  filename: string;
  url?: string;
  tabId?: number;
}

/** `Browser.downloadWillBegin` → 下载元信息。 */
export function parseDownloadBegin(params: unknown): DownloadBeginInfo | null {
  const record = isRecord(params) ? params : {};
  if (typeof record.guid !== 'string' || !record.guid) return null;
  const url = typeof record.url === 'string' && record.url ? record.url : undefined;
  const filename = typeof record.suggestedFilename === 'string' ? record.suggestedFilename : '';
  return { guid: record.guid, filename, ...(url ? { url } : {}) };
}

/** `Browser.downloadProgress` → 完成/取消时的观察条目；进行中不产生噪音。 */
export function mapDownloadProgress(
  params: unknown,
  info: { filename: string; url?: string; tabId?: number },
  downloadsDir: string,
): ObserveEntry | null {
  const record = isRecord(params) ? params : {};
  const state = typeof record.state === 'string' ? record.state : '';
  const at = Date.now();
  const base = {
    at,
    tabId: info.tabId,
    ...(info.url ? { url: info.url } : {}),
  };
  if (state === 'completed') {
    const filename = info.filename || (typeof record.guid === 'string' ? record.guid : '');
    const path = filename ? `${downloadsDir.replace(/[\\/]+$/, '')}/${filename}` : downloadsDir;
    return { ...base, level: 'completed', text: `下载完成 ${filename || path} → ${path}` };
  }
  if (state === 'canceled') {
    return { ...base, level: 'canceled', text: `下载已取消 ${info.filename}`.trim() };
  }
  return null;
}

/** 四类观察通道的环形缓冲。 */
export class ObserveBuffers {
  private readonly buffers: Record<ObserveKind, ObserveEntry[]>;

  constructor(private readonly capacity = OBSERVE_CAPACITY) {
    const size = Math.max(1, Math.floor(capacity));
    this.capacity = size;
    this.buffers = { console: [], network: [], pageErrors: [], downloads: [] };
  }

  push(kind: ObserveKind, entry: ObserveEntry): void {
    const buffer = this.buffers[kind];
    if (buffer.length >= this.capacity) buffer.shift();
    buffer.push(entry);
  }

  /** `since` 是排他游标；`tabId` 不是整数时不过滤标签页。 */
  read(kind: ObserveKind, since?: number, tabId?: number): ObserveEntry[] {
    const cutoff = typeof since === 'number' && Number.isFinite(since) ? since : Number.MIN_SAFE_INTEGER;
    const wanted = Number(tabId);
    return this.buffers[kind].filter((entry) => {
      if (entry.at <= cutoff) return false;
      if (!Number.isInteger(wanted)) return true;
      return Number(entry.tabId) === wanted;
    });
  }

  clear(): void {
    for (const kind of Object.keys(this.buffers) as ObserveKind[]) this.buffers[kind] = [];
  }
}
