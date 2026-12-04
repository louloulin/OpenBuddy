// Adapted from lumos src/utils/computerUse/agentDesktopArguments.ts (lumos Community Source License 1.0, Copyright (c) 2026 lumos).
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { ComputerUseInput } from '@openbuddy/protocol/computer-use';
import { ComputerUseInputError } from '@openbuddy/protocol/computer-use';

/**
 * 把模型给的参数变成宿主可控的 argv（20261204-cu）：会话、截图与调试输出路径都由宿主分配，
 * 模型不能指定。参数形状已在协议层校验，这里只做归属与路径替换。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function batchPosition(args: readonly string[]): number {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--') return index + 1 < args.length ? index + 1 : -1;
    if (arg === '--timeout-ms') { index++; continue; }
    if (!arg.startsWith('-')) return index;
  }
  return -1;
}

export async function prepareAgentDesktopArguments(
  input: ComputerUseInput,
  sessionId: string,
  artifactRoot: string,
): Promise<string[]> {
  const args = [...(input.args ?? [])];
  const artifact = async (extension: string) => {
    await mkdir(artifactRoot, { recursive: true, mode: 0o700 });
    return path.join(artifactRoot, `${randomUUID()}.${extension}`);
  };
  if (input.command === 'screenshot') args.push(await artifact('png'));
  if (input.command === 'batch') {
    const index = batchPosition(args);
    let entries: unknown;
    try { entries = JSON.parse(index === -1 ? '' : args[index]!); } catch { throw new ComputerUseInputError('batch requires a JSON array of native command objects'); }
    if (!Array.isArray(entries)) throw new ComputerUseInputError('batch requires a JSON array of native command objects');
    for (const entry of entries) {
      if (!isRecord(entry) || typeof entry.command !== 'string') throw new ComputerUseInputError('Every batch entry must be a command object');
      if (entry.session !== undefined && entry.session !== null && entry.session !== sessionId) {
        throw new ComputerUseInputError('Batch entries cannot switch the host-owned desktop session');
      }
      entry.session = sessionId;
      const nativeArgs = entry.args === undefined || entry.args === null ? {} : entry.args;
      if (!isRecord(nativeArgs)) throw new ComputerUseInputError('Batch args must be native argument objects');
      if (['session', 'agent_id', 'headed', 'trace', 'debug', 'out'].some((key) => key in nativeArgs)) {
        throw new ComputerUseInputError('Batch args cannot override host session, agent, input policy or output ownership');
      }
      if (entry.command === 'screenshot') nativeArgs.output_path = await artifact('png');
      entry.args = nativeArgs;
    }
    if (index === -1) args.push(JSON.stringify(entries));
    else args[index] = JSON.stringify(entries);
  }
  return args;
}
