/**
 * 协议命令表（20261206 ARCH-4）：由命令注册表 `command-registry.ts` 推导，不再手工维护。
 *
 * 注册表是唯一登记处：每条命令写明谁实现（宿主 / 桌面原生）与手机端可达范围。
 * 协议命令表 = 注册表的全部键；桌面原生命令表、手机端作用域清单都从同一份元数据推导，
 * 前端 capability store 则用 `CommandName` 做编译期校验。
 */
export {
  COMMAND_REGISTRY,
  commandNames,
  commandsWithOrigin,
  mobileAccessOf,
  type CommandName,
  type CommandOrigin,
  type CommandSpec,
  type MobileAccess,
} from './command-registry.js';

import { commandNames, type CommandName } from './command-registry.js';

/** 全部 IPC 命令（协议命令表）。 */
export const COMMANDS: readonly CommandName[] = commandNames();

export const isCommand = (value: unknown): value is CommandName =>
  typeof value === 'string' && (COMMANDS as readonly string[]).includes(value);
