/**
 * Computer Use 的共享契约（20261204-cu）：Pi 内置工具与桌面宿主都只认这一份命令面、
 * 参数规则与目标解析。原生实现是导入的 `native/agent-desktop`，这里不重复它的语义，
 * 只规定 OpenBuddy 允许模型做什么、以及哪些东西由宿主控制。
 */

/** 模型可用的命令。观察类与操作类分开，便于宿主按风险决定授权。 */
export const COMPUTER_USE_OBSERVE_COMMANDS = [
  'snapshot', 'find', 'get', 'is', 'screenshot', 'list-surfaces', 'list-apps', 'list-windows', 'list-displays',
] as const;
export const COMPUTER_USE_ACT_COMMANDS = [
  'click', 'right-click', 'type', 'set-value', 'clear', 'focus', 'select', 'toggle', 'check', 'uncheck',
  'expand', 'collapse', 'scroll', 'scroll-to', 'press',
] as const;
/** 等待与批处理：批处理仍逐项校验，任何一项不合法则整批拒绝。 */
export const COMPUTER_USE_CONTROL_COMMANDS = ['wait', 'batch'] as const;

export const COMPUTER_USE_MODEL_COMMANDS = [
  ...COMPUTER_USE_OBSERVE_COMMANDS,
  ...COMPUTER_USE_ACT_COMMANDS,
  ...COMPUTER_USE_CONTROL_COMMANDS,
] as const;
export type ComputerUseCommand = (typeof COMPUTER_USE_MODEL_COMMANDS)[number];

export interface ComputerUseInput {
  command: string;
  args?: string[];
}

/** 工具结果内容：文本信封与原生返回的图片（base64）。 */
export type ComputerUseContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };
export interface ComputerUseResult {
  content: ComputerUseContent[];
  isError?: boolean;
}

/** 桌面宿主注入给引擎的端口；Web / 网关 / 移动端宿主不提供。 */
export interface ComputerUsePort {
  /** 同步判断能力是否可用；引擎据此决定是否把工具暴露给模型。 */
  isAvailable(): boolean;
  execute(
    input: ComputerUseInput,
    context: { sessionId: string; toolCallId: string; signal?: AbortSignal },
  ): Promise<ComputerUseResult>;
}

/**
 * 电脑操控的执行时间线（20261208 BD-3，与浏览器历史同构）。
 *
 * 每条记录一次模型动作：只记目标应用、成功与否和输入长度，不落输入内容；
 * 截图动作带缩略图，供右侧舱显示「最近一次截图」。按会话过滤，避免串台。
 */
export interface ComputerHistoryStep {
  /** 时间戳（ms）。 */
  at: number;
  sessionId: string;
  command: string;
  /** 本次动作的目标应用（已授权并实际派发时）。 */
  app?: string;
  ok: boolean;
  /** 失败原因（已截断）。 */
  error?: string;
  /** 输入类动作的字符数（只记长度，不落内容）。 */
  textLength?: number;
  /** 截图缩略图（`data:image/png;base64,...`）。 */
  image?: string;
  /** 截图成功但图像过大被省略：界面照实说明，而不是假装没有截图。 */
  imageOmitted?: boolean;
}

const MAX_ARGS = 256;
const MAX_INPUT_BYTES = 1_048_576;
/** 原生运行时对批处理的上限（实测 64 项；超过会在派发前被拒绝）。 */
const MAX_BATCH_ENTRIES = 64;

/** 由宿主接管的参数：会话、身份、输入策略、追踪与调试输出路径。 */
const MANAGED_FLAGS = new Set([
  '--session', '--agent-id', '--headed', '--trace', '--trace-strict', '--screenshot', '--debug', '--out', '--output-path', '--output_path',
]);
/** 不带值的开关；其余 `--flag` 后面的非 `-` 开头参数按它的值处理。 */
const BOOLEAN_FLAGS = new Set([
  '-v', '--verbose', '--help', '-h', '-i', '--interactive-only', '--compact', '--skeleton',
  '--include-bounds', '--force', '--force-electron-a11y',
]);
const modelCommands = new Set<string>(COMPUTER_USE_MODEL_COMMANDS);
/** 批处理条目可用的命令（不允许嵌套批处理，也不允许宿主命令）。 */
const batchCommands = new Set<string>(COMPUTER_USE_MODEL_COMMANDS.filter((command) => command !== 'batch'));

export class ComputerUseInputError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 参数数组里每个 `--flag` 的下标，以及每个位置参数的下标（跳过开关与开关的值）。 */
function scanArgs(args: readonly string[]): { flags: number[]; positionals: number[] } {
  const flags: number[] = [];
  const positionals: number[] = [];
  let literal = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (!literal && arg === '--') { literal = true; continue; }
    if (literal || !arg.startsWith('-')) { positionals.push(index); continue; }
    flags.push(index);
    if (!BOOLEAN_FLAGS.has(arg.split('=', 1)[0]!) && !arg.includes('=') && args[index + 1] !== undefined && !args[index + 1]!.startsWith('-')) index++;
  }
  return { flags, positionals };
}

/** 快照引用形如 `@s8f3k2p9:e8`，是定位符而不是用户输入的内容。 */
const QUALIFIED_REF = /^@[^\s:]+:e\d+$/;

/**
 * 输入类动作要写入界面的可见文本长度（20261208 BD-3）。
 *
 * 只数位置参数、跳过 `--app` 这类开关的值与快照引用，避免把应用名或 ref 误算进
 * 「输入 N 字」；只返回长度，不暴露输入内容。非输入类命令返回 `undefined`。
 */
export function computerUseTextLength(command: string, args: readonly string[]): number | undefined {
  if (command !== 'type' && command !== 'set-value') return undefined;
  const { positionals } = scanArgs(args);
  return positionals
    .map((index) => args[index] ?? '')
    .filter((value) => value.length > 0 && !QUALIFIED_REF.test(value))
    .join('').length;
}

function rejectManagedFlags(args: readonly string[], flags: readonly number[]): void {
  for (const index of flags) {
    if (MANAGED_FLAGS.has(args[index]!.split('=', 1)[0]!)) {
      throw new ComputerUseInputError('Session, identity, input policy, tracing and output paths are managed by OpenBuddy.');
    }
  }
}

function validateBatch(entries: unknown): void {
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > MAX_BATCH_ENTRIES) {
    throw new ComputerUseInputError(`batch must be a JSON array of 1 to ${MAX_BATCH_ENTRIES} command objects`);
  }
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.command !== 'string' || !batchCommands.has(entry.command)) {
      throw new ComputerUseInputError('Every batch entry must name a supported command other than batch');
    }
    if (entry.session !== undefined && entry.session !== null) throw new ComputerUseInputError('Batch entries cannot set a session');
    if (entry.args !== undefined && entry.args !== null && !isRecord(entry.args)) throw new ComputerUseInputError('Batch entry args must be an object');
    const args = (entry.args ?? {}) as Record<string, unknown>;
    for (const key of ['session', 'agent_id', 'headed', 'trace', 'trace_strict', 'debug', 'screenshot', 'out', 'output_path']) {
      if (key in args) throw new ComputerUseInputError(`Batch entry args cannot set ${key}`);
    }
  }
}

/**
 * 原生批处理只认 `ref_id`。模型面允许写更短的 `ref`，这里统一改成原生字段，
 * 既保持与单条命令一致的写法，也避免整批在原生校验处被拒。
 */
function normalizeBatchEntries(entries: unknown[]): unknown[] {
  return entries.map((entry) => {
    if (!isRecord(entry) || !isRecord(entry.args) || !('ref' in entry.args)) return entry;
    const args = { ...entry.args };
    if ('ref_id' in args) throw new ComputerUseInputError('Batch entry args cannot set both ref and ref_id');
    if (typeof args.ref !== 'string') throw new ComputerUseInputError('Batch entry ref must be a string');
    args.ref_id = args.ref;
    delete args.ref;
    return { ...entry, args };
  });
}

/** 模型侧入参校验：未知字段、未知命令、宿主参数、NUL、超长参数与输出路径一律拒绝。 */
export function parseComputerUseInput(value: unknown): ComputerUseInput {
  if (!isRecord(value) || typeof value.command !== 'string') {
    throw new ComputerUseInputError('computer use requires an object with command and optional args');
  }
  if (Object.keys(value).some((key) => key !== 'command' && key !== 'args')) {
    throw new ComputerUseInputError('computer use received an unknown field');
  }
  if (!modelCommands.has(value.command)) {
    throw new ComputerUseInputError(`Command ${value.command} is not available to the model.`);
  }
  if (value.args !== undefined && (!Array.isArray(value.args) || value.args.some((arg) => typeof arg !== 'string'))) {
    throw new ComputerUseInputError('args must be an array of strings');
  }
  const args = (value.args ?? []) as string[];
  if (args.some((arg) => arg.includes('\0'))) throw new ComputerUseInputError('args must not contain NUL characters');
  if (args.length > MAX_ARGS || Buffer.byteLength(JSON.stringify(args)) > MAX_INPUT_BYTES) {
    throw new ComputerUseInputError('Desktop arguments exceed the request limit');
  }
  const { flags, positionals } = scanArgs(args);
  rejectManagedFlags(args, flags);
  if (value.command === 'screenshot' && positionals.length > 0) {
    throw new ComputerUseInputError('The screenshot output path is managed by OpenBuddy.');
  }
  if (value.command === 'batch') {
    const index = positionals[0];
    let entries: unknown;
    try { entries = JSON.parse(index === undefined ? '' : args[index]!); } catch { throw new ComputerUseInputError('batch requires a JSON array of native command objects'); }
    validateBatch(entries);
    args[index!] = JSON.stringify(normalizeBatchEntries(entries as unknown[]));
  }
  return { command: value.command, ...(value.args !== undefined ? { args } : {}) };
}

export interface ComputerUseTarget {
  /** 目标应用名（`--app`）。 */
  app?: string;
  /** 目标窗口 id（`--window-id`）。 */
  windowId?: string;
  /** 完整的限定 ref（`@<snapshot_id>:eN`）；裸 ref 会作为 `invalidRef` 返回，由宿主拒绝。 */
  ref?: string;
  invalidRef?: string;
}

function optionValue(args: readonly string[], flag: string): string | undefined {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--') break;
    if (arg === flag) return args[index + 1];
    if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1);
  }
  return undefined;
}

/** 一次调用声明的目标。批处理返回批处理自身的 `--app`（条目目标在宿主逐项核对）。 */
export function computerUseTarget(input: ComputerUseInput): ComputerUseTarget {
  const args = input.args ?? [];
  const target: ComputerUseTarget = {};
  const app = optionValue(args, '--app');
  const windowId = optionValue(args, '--window-id');
  if (app !== undefined) target.app = app;
  if (windowId !== undefined) target.windowId = windowId;
  const first = scanArgs(args).positionals[0];
  const candidate = first === undefined ? undefined : args[first]!;
  if (input.command !== 'batch' && candidate !== undefined && !candidate.startsWith('-')) {
    if (/^@[A-Za-z0-9_-]+:e\d+$/.test(candidate)) target.ref = candidate;
    else if (COMPUTER_USE_ACT_COMMANDS.includes(input.command as (typeof COMPUTER_USE_ACT_COMMANDS)[number]) && !['press', 'wait'].includes(input.command)) target.invalidRef = candidate;
  }
  return target;
}

/** 批处理条目各自的目标；条目用原生参数名（`app` / `window_id` / `ref_id`）。 */
export function computerUseBatchTargets(input: ComputerUseInput): Array<{ command: string; target: ComputerUseTarget }> {
  const args = input.args ?? [];
  const index = scanArgs(args).positionals[0];
  const entries = JSON.parse(index === undefined ? '[]' : args[index]!) as Array<Record<string, unknown>>;
  return entries.map((entry) => {
    const entryArgs = (entry.args ?? {}) as Record<string, unknown>;
    const target: ComputerUseTarget = {};
    if (typeof entryArgs.app === 'string') target.app = entryArgs.app;
    if (typeof entryArgs.window_id === 'string') target.windowId = entryArgs.window_id;
    const candidate = typeof entryArgs.ref_id === 'string' ? entryArgs.ref_id : typeof entryArgs.ref === 'string' ? entryArgs.ref : undefined;
    if (candidate !== undefined) {
      if (/^@[A-Za-z0-9_-]+:e\d+$/.test(candidate)) target.ref = candidate;
      else target.invalidRef = candidate;
    }
    return { command: String(entry.command), target };
  });
}

/** 工具参数 schema（JSON Schema）：一个命令 + 参数数组，不接受其它字段。 */
export function computerUseInputSchema(): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['command'],
    properties: {
      command: { type: 'string', enum: [...COMPUTER_USE_MODEL_COMMANDS], description: 'Native desktop command to run.' },
      args: {
        type: 'array',
        maxItems: MAX_ARGS,
        items: { type: 'string' },
        description: 'CLI arguments as an argv array (never a shell string), for example ["--app", "TextEdit", "-i"].',
      },
    },
  };
}
