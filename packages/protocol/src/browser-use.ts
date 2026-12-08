/**
 * 浏览器操控的共享契约（20261206 BR-1）：模型可见的动作、参数规则与引用格式，
 * 只在这里定义一次；引擎内置工具与桌面宿主共用。
 *
 * 设计约束（对齐 docs/plan/20261206.md §6）：
 * - 模型面只暴露高层动作，不暴露 CDP、native messaging 或标签页内部细节。
 * - 引用是稳定的字符串（`t<tabId>.f<frameId>.r<ref>`），由宿主解析并绑定到某次快照。
 * - 扩展不可用时宿主必须 fail-closed，不得悄悄退回隔离浏览器。
 */

/** 模型可用的动作。观察类与操作类分开，便于宿主按风险决定授权。 */
export const BROWSER_USE_OBSERVE_COMMANDS = ['status', 'tabs', 'snapshot', 'observe', 'screenshot'] as const;
export const BROWSER_USE_ACT_COMMANDS = ['navigate', 'claim', 'act', 'stop'] as const;
export const BROWSER_USE_MODEL_COMMANDS = [
  ...BROWSER_USE_OBSERVE_COMMANDS,
  ...BROWSER_USE_ACT_COMMANDS,
] as const;
export type BrowserUseCommand = (typeof BROWSER_USE_MODEL_COMMANDS)[number];

/**
 * 浏览器后端（20261206 BR-3）：
 * - `extension`：经 Chrome 扩展的 native messaging 驱动用户真实浏览器（登录态可用）。
 * - `managed`：桌面宿主自起的受管 Chrome（独立 user-data-dir、多 profile、CDP）。
 */
export type BrowserBackend = 'extension' | 'managed';

/**
 * 三档后端策略（20261206 BR-5）。默认 `required`，保持扩展不可用时 fail-closed：
 * - `required`：只用扩展；扩展不可用即拒绝，并给出安装指引。
 * - `preferred`：扩展优先；扩展不可用时**仅只读命令**可回退受管 Chrome。
 * - `allow-cdp`：扩展优先；扩展不可用时**全部命令**（含 navigate / act / claim / stop）可回退受管 Chrome。
 *
 * 策略只在宿主机侧生效，不暴露给模型；模型面仍是高层动作。
 */
export type BrowserPolicy = 'required' | 'preferred' | 'allow-cdp';

/** 执行前探测到的后端可用性（由宿主查询，不来自模型输入）。 */
export interface BrowserBackendAvailability {
  extension: boolean;
  managed: boolean;
}

/** 后端解析结果。`backend: null` 表示按策略拒绝执行，`reason` 说明原因。 */
export interface BrowserBackendDecision {
  backend: BrowserBackend | null;
  reason?: string;
}

/** `act` 支持的页面动作，与扩展侧的 kind 一一对应。 */
export const BROWSER_USE_ACTIONS = [
  'click', 'double_click', 'hover', 'fill', 'select', 'press', 'clip', 'drag',
] as const;
export type BrowserUseAction = (typeof BROWSER_USE_ACTIONS)[number];

/** `observe` 支持的通道，与扩展的环形缓冲一致。 */
export const BROWSER_USE_OBSERVE_KINDS = ['console', 'network', 'pageErrors', 'downloads'] as const;
export type BrowserUseObserveKind = (typeof BROWSER_USE_OBSERVE_KINDS)[number];

export interface BrowserUseInput {
  command: string;
  /** 导航目标。仅 `navigate` 使用。 */
  url?: string;
  /** 目标标签页 id。缺省时由宿主取当前受控标签页。 */
  tabId?: number;
  /** 稳定引用（`t1.f0.r3`）。仅 `act` 使用。 */
  ref?: string;
  /** 动作名。仅 `act` 使用。 */
  action?: string;
  /** 动作参数：`fill` 的文本、`press` 的按键、`clip` 的文本、`scroll` 的方向。 */
  value?: string;
  /** 观察通道。仅 `observe` 使用。 */
  kind?: string;
  /** 增量游标：只返回该时间戳之后的条目。 */
  since?: number;
}

/** 工具结果内容：文本信封与原生返回的图片（base64）。 */
export type BrowserUseContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };
export interface BrowserUseResult {
  content: BrowserUseContent[];
  isError?: boolean;
}

/**
 * 一条浏览器执行历史（20261206 UI-2）。
 *
 * 由桌面宿主在每次 `execute` 后追加，供「浏览器活动」时间线回放：
 * - 文本型动作（fill / clip）只记**长度**，不落用户输入内容；
 * - 截图步骤带缩略图（data URL），其余步骤只有元数据；
 * - 错误截断到 200 字，避免把整页异常堆栈塞进界面。
 */
export interface BrowserHistoryStep {
  /** 时间戳（ms）。 */
  at: number;
  sessionId: string;
  command: string;
  /** 本次动作实际执行（或因策略等待）的后端，供时间线标注来源。 */
  backend: BrowserBackend;
  /** `act` 的子动作（click / fill / ...）。 */
  action?: string;
  tabId?: number;
  url?: string;
  title?: string;
  ok: boolean;
  error?: string;
  /** 文本型动作的输入长度（只记长度）。 */
  textLength?: number;
  /** 截图步骤的缩略图（`data:image/png;base64,...`）。 */
  image?: string;
}

/**
 * 浏览器镜像的一帧（20261206 UI-1）。
 *
 * 只对**已被会话接管的标签页**截图，是只读视图：UI 不能借此派发动作。
 * 没有受控标签页 / 扩展未连接时 `available=false` 并给出真实原因。
 */
/** 会话内一个受控标签页的摘要，供右侧舱在多个标签间切换。 */
export interface BrowserMirrorTab {
  tabId: number;
  title?: string;
  url?: string;
}

export interface BrowserMirrorFrame {
  available: boolean;
  reason?: string;
  tabId?: number;
  url?: string;
  title?: string;
  /** `data:image/png;base64,...`；单帧超过上限时不返回图像，只给元数据。 */
  image?: string;
  at?: number;
  /** 当前会话的全部受控标签页（最近接管在前）；不传 sessionId 的全局视图不返回。 */
  tabs?: BrowserMirrorTab[];
}

/** 桌面宿主注入给引擎的端口；Web / 网关 / 移动端宿主不提供。 */
export interface BrowserUsePort {
  /** 同步判断能力是否可用；引擎据此决定是否把工具暴露给模型。 */
  isAvailable(): boolean;
  /** 不可用时的真实原因（含安装 / 启动引导）；可用时返回空串。 */
  unavailableReason?(): string;
  execute(
    input: BrowserUseInput,
    context: { sessionId: string; toolCallId: string; signal?: AbortSignal },
  ): Promise<BrowserUseResult>;
}

const MAX_URL_LENGTH = 4096;
const MAX_VALUE_LENGTH = 8192;
const MAX_REF_LENGTH = 64;
const MAX_SINCE = 4_102_444_800_000;

export class BrowserUseInputError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const commandSet = new Set<string>(BROWSER_USE_MODEL_COMMANDS);
const actionSet = new Set<string>(BROWSER_USE_ACTIONS);
const observeKindSet = new Set<string>(BROWSER_USE_OBSERVE_KINDS);
const readOnlyCommandSet = new Set<string>(BROWSER_USE_OBSERVE_COMMANDS);
const policySet = new Set<string>(['required', 'preferred', 'allow-cdp'] satisfies BrowserPolicy[]);

const ALLOWED_FIELDS = new Set(['command', 'url', 'tabId', 'ref', 'action', 'value', 'kind', 'since']);

/** 引用格式：`t<tabId>.f<frameId>.r<ref>`。 */
const REF_PATTERN = /^t(\d+)\.f(\d+)\.r(\d+)$/;

export interface BrowserUseRef {
  tabId: number;
  frameId: number;
  ref: number;
}

/** 解析稳定引用；格式不对一律拒绝，不做猜测。 */
export function parseBrowserRef(value: string): BrowserUseRef | undefined {
  const match = REF_PATTERN.exec(value);
  if (!match) return undefined;
  const tabId = Number(match[1]);
  const frameId = Number(match[2]);
  const ref = Number(match[3]);
  if (!Number.isSafeInteger(tabId) || !Number.isSafeInteger(frameId) || !Number.isSafeInteger(ref)) return undefined;
  return { tabId, frameId, ref };
}

/**
 * 导航目标只允许 http / https。其余协议（file、javascript、data、chrome 等）
 * 在派发前被拒绝，避免扩展把本地文件或脚本注入带进受控会话。
 */
export function assertNavigableUrl(value: string): string {
  if (value.length > MAX_URL_LENGTH) throw new BrowserUseInputError('url exceeds the length limit');
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new BrowserUseInputError('url must be an absolute http or https url');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BrowserUseInputError('Only http and https urls can be opened');
  }
  return parsed.toString();
}

/** 模型侧入参校验：未知字段、未知命令、未知动作、越界数值一律拒绝。 */
export function parseBrowserUseInput(value: unknown): BrowserUseInput {
  if (!isRecord(value) || typeof value.command !== 'string') {
    throw new BrowserUseInputError('browser use requires an object with a command');
  }
  const unknownField = Object.keys(value).find((key) => !ALLOWED_FIELDS.has(key));
  if (unknownField) throw new BrowserUseInputError(`browser use received an unknown field: ${unknownField}`);
  if (!commandSet.has(value.command)) {
    throw new BrowserUseInputError(`Command ${value.command} is not available to the model.`);
  }

  const input: BrowserUseInput = { command: value.command };

  if (value.url !== undefined) {
    if (typeof value.url !== 'string') throw new BrowserUseInputError('url must be a string');
    input.url = assertNavigableUrl(value.url);
  }
  if (value.tabId !== undefined) {
    if (typeof value.tabId !== 'number' || !Number.isSafeInteger(value.tabId) || value.tabId < 0) {
      throw new BrowserUseInputError('tabId must be a non-negative integer');
    }
    input.tabId = value.tabId;
  }
  if (value.ref !== undefined) {
    if (typeof value.ref !== 'string' || value.ref.length > MAX_REF_LENGTH) {
      throw new BrowserUseInputError('ref must be a short reference string');
    }
    if (!parseBrowserRef(value.ref)) throw new BrowserUseInputError('ref must look like t1.f0.r3');
    input.ref = value.ref;
  }
  if (value.action !== undefined) {
    if (typeof value.action !== 'string' || !actionSet.has(value.action)) {
      throw new BrowserUseInputError('action must be one of the supported page actions');
    }
    input.action = value.action;
  }
  if (value.value !== undefined) {
    if (typeof value.value !== 'string') throw new BrowserUseInputError('value must be a string');
    if (value.value.length > MAX_VALUE_LENGTH) throw new BrowserUseInputError('value exceeds the length limit');
    if (value.value.includes('\0')) throw new BrowserUseInputError('value must not contain NUL characters');
    input.value = value.value;
  }
  if (value.kind !== undefined) {
    if (typeof value.kind !== 'string' || !observeKindSet.has(value.kind)) {
      throw new BrowserUseInputError('kind must name a supported observation channel');
    }
    input.kind = value.kind;
  }
  if (value.since !== undefined) {
    if (typeof value.since !== 'number' || !Number.isSafeInteger(value.since) || value.since < 0 || value.since > MAX_SINCE) {
      throw new BrowserUseInputError('since must be a non-negative timestamp in milliseconds');
    }
    input.since = value.since;
  }

  // 每个命令只接受它自己的参数，避免「一个请求里塞两种意图」。
  if (input.command === 'navigate' && input.url === undefined) {
    throw new BrowserUseInputError('navigate requires a url');
  }
  if (input.command === 'act') {
    if (input.ref === undefined) throw new BrowserUseInputError('act requires a ref');
    if (input.action === undefined) throw new BrowserUseInputError('act requires an action');
  }
  if (input.command === 'observe' && input.kind === undefined) {
    throw new BrowserUseInputError('observe requires a kind');
  }
  if (input.command === 'stop' && input.tabId === undefined) {
    throw new BrowserUseInputError('stop requires a tabId');
  }
  if (input.command === 'claim' && input.tabId === undefined) {
    throw new BrowserUseInputError('claim requires a tabId');
  }
  if (input.command === 'screenshot' && input.tabId === undefined) {
    throw new BrowserUseInputError('screenshot requires a tabId');
  }

  return input;
}

/**
 * 按策略与可用性解析本次动作应由哪个后端执行（20261206 BR-3 / BR-5）。
 *
 * 纯函数，不做 I/O；宿主在执行前调用，再按结果派发给扩展或受管 Chrome。
 * 失败一律返回 `backend: null` + `reason`（fail-closed），**不会**悄悄换后端：
 * - `required`：扩展不可用即拒绝（默认）。
 * - `preferred`：只有 `BROWSER_USE_OBSERVE_COMMANDS` 中的只读命令可回退受管；
 *   写动作（navigate / claim / act / stop）在扩展不可用时拒绝。
 * - `allow-cdp`：扩展不可用时全部命令可回退受管。
 *
 * 未知策略值（例如旧版持久化设置）按 `required` 处理，保持 fail-closed。
 */
export function resolveBrowserBackend(
  command: BrowserUseCommand,
  policy: BrowserPolicy = 'required',
  availability: BrowserBackendAvailability,
): BrowserBackendDecision {
  const effectivePolicy: BrowserPolicy = policySet.has(policy) ? policy : 'required';
  const { extension, managed } = availability;

  if (extension) return { backend: 'extension' };

  if (effectivePolicy === 'required') {
    return {
      backend: null,
      reason: 'Browser extension is required but is not connected. Install or enable the OpenBuddy extension.',
    };
  }

  if (effectivePolicy === 'preferred' && !readOnlyCommandSet.has(command)) {
    return {
      backend: null,
      reason: `Browser extension is not connected; the "preferred" policy only falls back to the managed Chrome backend for read-only actions (got "${command}").`,
    };
  }

  if (!managed) {
    return {
      backend: null,
      reason: 'Browser extension is not connected and the managed Chrome backend is unavailable.',
    };
  }

  return {
    backend: 'managed',
    reason: `Browser extension is not connected; fell back to the managed Chrome backend for "${command}".`,
  };
}

/** 工具参数 schema（JSON Schema）。 */
export function browserUseInputSchema(): Record<string, unknown> {
  return {
    type: 'object',
    description:
      'High-level browser actions. The desktop host chooses the backend (browser extension or managed Chrome) from its policy; the model never selects a backend.',
    additionalProperties: false,
    required: ['command'],
    properties: {
      command: { type: 'string', enum: [...BROWSER_USE_MODEL_COMMANDS], description: 'Browser action to run.' },
      url: { type: 'string', maxLength: MAX_URL_LENGTH, description: 'Absolute http/https url, for the navigate command.' },
      tabId: { type: 'integer', minimum: 0, description: 'Target tab id, for snapshot, screenshot and stop.' },
      ref: { type: 'string', pattern: '^t\\d+\\.f\\d+\\.r\\d+$', description: 'Element reference copied from a snapshot, for act.' },
      action: { type: 'string', enum: [...BROWSER_USE_ACTIONS], description: 'Page action, for act.' },
      value: { type: 'string', maxLength: MAX_VALUE_LENGTH, description: 'Action argument, for act. For drag it is the target ref.' },
      kind: { type: 'string', enum: [...BROWSER_USE_OBSERVE_KINDS], description: 'Observation channel, for observe.' },
      since: { type: 'integer', minimum: 0, description: 'Only return observations after this timestamp, for observe.' },
    },
  };
}
