import type { createSettings } from "@openbuddy/services/settings/settings";
import type { PiEngine } from "@openbuddy/engine/pi-engine";
import type { PluginService } from "@openbuddy/services/plugins/service";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { Emit, HostShell, SafeStorage } from "@openbuddy/kernel";
import type { ComputerUsePort } from "@openbuddy/protocol/computer-use";
import type { BrowserUsePort } from "@openbuddy/protocol/browser-use";
export interface EngineOptions {
  userDataDir: string;
  emit: Emit;
  safeStorage: SafeStorage;
  /** Host shell port; its optional `trash` is handed to the engine (desktop: Electron `shell.trashItem`). */
  shell: HostShell;
  /**
   * Network port for host-originated HTTP (desktop: Electron `net.fetch`, which follows the
   * system proxy). Defaults to the runtime's global fetch (tests / gateway). The Pi package
   * market uses this so a proxied desktop can reach npm (S15).
   */
  fetchImpl?: typeof fetch;
  /** Trusted host-provided extensions; never accepted in renderer IPC. */
  extensionFactories?: ExtensionFactory[];
  /** 电脑操控 (20261204-cu)：桌面宿主注入的原生端口；其它宿主不提供。 */
  computerUse?: ComputerUsePort;
  /** 浏览器操控 (20261206 BR-2)：桌面宿主注入的扩展桥端口；其它宿主不提供。 */
  browserUse?: BrowserUsePort;
  /** App version for the update check (desktop: `app.getVersion()`). */
  appVersion?: string;
  /**
   * Directory holding the bundled WorkBuddy skill pack (`packages/services/builtin-skills`).
   * When set, the skills are copied to `<plugins>/builtin/` and registered as a builtin plugin.
   */
  builtinSkillsRoot?: string;
  /** Release manifest URL; when unset the host reads this project's GitHub Releases (stable/beta). */
  updateFeed?: string;
  /**
   * The embedding app, for `host_capabilities`: its kind and the commands/events it serves
   * itself (desktop: native dialogs, windows, clipboard, export; window/focus events).
   */
  platform?: { kind: string; commands?: readonly string[]; events?: readonly string[] };
  /**
   * 自动化 (W4): how often the scheduler checks due tasks (ms). 0 disables the timer — tests and
   * headless runs drive `automation_tick` instead.
   */
  automationTickMs?: number;
}
export type Handler = (
  payload: Record<string, unknown>,
) => unknown | Promise<unknown>;
type Settings = ReturnType<typeof createSettings>;
/**
 * What every command handler closes over (20261115-md R4). Built once by
 * `createEngineHandlers` after the engine has initialized; modules only read it.
 */
export interface HostContext {
  options: EngineOptions;
  settings: Settings;
  /** Redacting event sink handed to the engine. */
  emit: Emit;
  engine: PiEngine;
  /** Read-modify-write of the persisted config. */
  update: (fn: (c: ReturnType<Settings["config"]["read"]>) => void) => void;
  /** Names of the commands the assembled host serves (read lazily, after assembly). */
  servedCommands: () => readonly string[];
  /** 统一插件注册表 (20261130-buddy B1)；首次调用时创建，运行时扩展与 `plugins` 模块共用同一实例。 */
  plugins: () => PluginService;
}
/** One group of commands from the §5.3 module table. */
export interface HostModule {
  id: string;
  commands: Record<string, Handler>;
}
export type HostModuleFactory = (ctx: HostContext) => HostModule;
