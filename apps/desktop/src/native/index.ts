/**
 * What apps/desktop serves itself rather than the host (20261115-md §5.3 `native`), reported to
 * clients through `host_capabilities`. apps/desktop/test/native-commands.test.ts keeps this list
 * equal to the commands registered by ./{export,clipboard,window,dialog,tray,mobile-access,computer-use,browser}.ts.
 *
 * 20261206 ARCH-4：名单由协议层的命令注册表推导（`origin === "desktop"`），不再单独维护。
 */
import { commandsWithOrigin, type CommandName } from '@openbuddy/protocol/command-registry';

export const NATIVE_COMMANDS: readonly CommandName[] = commandsWithOrigin('desktop');

/** Events sent by apps/desktop itself (window resize, notification click → focus session). */
export const DESKTOP_EVENTS = ['window://resized', 'app://focus-session'] as const;
