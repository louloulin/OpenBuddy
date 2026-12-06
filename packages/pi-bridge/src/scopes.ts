/**
 * Which IPC commands a phone may reach, and how each maps onto the gateway's
 * device scopes (20261115-mobile.md §3.1).
 *
 * The desktop holds the full command surface; the phone is a remote viewer and
 * driver of sessions. Window management, native dialogs, the clipboard and
 * file-writing commands are desktop-only and are refused here before they ever
 * reach a handler — the same screen the FeatureRegistry hides on the web side.
 *
 * 20261206 ARCH-4：拒绝 / 只读 / 审批三张清单由协议层的命令注册表推导
 * （每条命令的 `mobile` 字段），不再在这里另抄一份；改一条命令只改注册表一处。
 */
import { COMMAND_REGISTRY, mobileAccessOf, type CommandName } from '@openbuddy/protocol/command-registry';

export type Scope = 'sessions:read' | 'sessions:write' | 'approve'

const names = Object.keys(COMMAND_REGISTRY) as CommandName[];

/** Commands excluded from the mobile surface. Everything else in COMMANDS is allowed. */
const DENIED_COMMANDS = new Set<string>(names.filter((command) => mobileAccessOf(command) === 'denied'));

/**
 * The scope a command needs. Read-shaped commands only need `sessions:read`;
 * anything that drives a session or mutates state needs `sessions:write`;
 * resolving a permission prompt needs `approve`. Default is write: an unknown
 * command fails closed rather than silently read-only.
 */
const READ_COMMANDS = new Set<string>(names.filter((command) => mobileAccessOf(command) === 'read'));

export const APPROVE_COMMANDS = new Set<string>(names.filter((command) => mobileAccessOf(command) === 'approve'));

export function isAllowedCommand(command: string): boolean {
  return !DENIED_COMMANDS.has(command)
}

/** Reads only need sessions:read; writes need sessions:write; a bare token with neither passes nothing. */
export function scopeForCommand(command: string): Scope {
  if (APPROVE_COMMANDS.has(command)) return 'approve'
  if (READ_COMMANDS.has(command)) return 'sessions:read'
  return 'sessions:write'
}

/** The `host_capabilities` answer a mobile host reports (20261115-mobile.md §3.1). */
export function mobileCapabilities(allowedCommands: readonly string[], allowedEvents: readonly string[]): {
  platform: string
  commands: string[]
  events: string[]
} {
  return {
    platform: 'mobile-host',
    commands: [...allowedCommands],
    events: [...allowedEvents],
  }
}
