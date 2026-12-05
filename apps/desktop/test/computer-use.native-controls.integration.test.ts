// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ComputerUseInput } from '@openbuddy/protocol/computer-use';
import { createAgentDesktopBridge } from '../src/native/agent-desktop/agentDesktopBridge.js';
import { resolveAgentDesktopBinary } from '../src/native/agent-desktop/agentDesktopBinary.js';
import { createComputerUse } from '../src/native/computer-use-service.js';

const binary = resolveAgentDesktopBinary({ projectRoot: resolve('.') });
const enabled = process.env.OPENBUDDY_VERIFY_NATIVE_UI === '1' && process.platform === 'darwin';

it.skipIf(!enabled)('在独立的 macOS 窗口验证复选框和下拉选项', async () => {
  expect(binary, '需要本机 agent-desktop 构建').not.toBeNull();
  const root = mkdtempSync(join(tmpdir(), 'openbuddy-cu-controls-'));
  const app = 'OpenBuddy CU Controls';
  const state = { enabled: true, grants: [app.toLowerCase()] };
  const bridge = createAgentDesktopBridge({ stateRoot: join(root, 'state'), resolveBinary: () => binary });
  const computerUse = createComputerUse({
    bridge,
    store: { read: () => state, write: (next) => Object.assign(state, next) },
    confirm: async () => true,
    resolveBinary: () => binary,
  });
  let call = 0;
  const run = async (input: ComputerUseInput) => {
    const result = await computerUse.execute(input, { sessionId: 'controls', toolCallId: `call-${++call}` });
    const envelope = JSON.parse((result.content[0] as { text: string }).text);
    expect(envelope.ok, JSON.stringify(envelope.error)).toBe(true);
    return envelope.data;
  };
  let fixture: ReturnType<typeof spawn> | undefined;
  try {
    const permissions = await bridge.status();
    expect(permissions.available, JSON.stringify(permissions.detail)).toBe(true);
    const contents = join(root, `${app}.app`, 'Contents');
    const executable = join(contents, 'MacOS', app);
    mkdirSync(join(contents, 'MacOS'), { recursive: true });
    writeFileSync(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.openbuddy.cu-controls-test</string>
<key>CFBundleName</key><string>${app}</string>
<key>CFBundleExecutable</key><string>${app}</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>`);
    const source = join(root, 'main.m');
    writeFileSync(source, `#import <AppKit/AppKit.h>
int main(void) {
  @autoreleasepool {
    NSApplication *app = [NSApplication sharedApplication];
    [app setActivationPolicy:NSApplicationActivationPolicyRegular];
    [app finishLaunching];
    NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 320, 150)
      styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable backing:NSBackingStoreBuffered defer:NO];
    window.title = @"Control fixture";
    NSButton *checkbox = [NSButton checkboxWithTitle:@"Sample checkbox" target:nil action:nil];
    checkbox.frame = NSMakeRect(20, 85, 220, 24);
    NSPopUpButton *dropdown = [[NSPopUpButton alloc] initWithFrame:NSMakeRect(20, 40, 180, 25) pullsDown:NO];
    [dropdown addItemsWithTitles:@[@"Alpha", @"Beta"]];
    [window.contentView addSubview:checkbox];
    [window.contentView addSubview:dropdown];
    [window center];
    [window makeKeyAndOrderFront:nil];
    [app run];
  }
  return 0;
}
`);
    execFileSync('xcrun', ['clang', '-framework', 'AppKit', source, '-o', executable], { timeout: 45_000 });
    fixture = spawn(executable, { stdio: 'ignore' });
    const windowId = await vi.waitFor(async () => {
      const windows = await run({ command: 'list-windows', args: ['--app', app] });
      expect(windows).toHaveLength(1);
      return windows[0].id as string;
    }, { timeout: 10_000, interval: 200 });
    const target = ['--app', app, '--window-id', windowId];
    const findRef = async (role: string): Promise<string> => {
      const data = await run({ command: 'find', args: [...target, '--role', role, '--first'] });
      return data.match.ref_id;
    };
    const checkbox = await findRef('checkbox');
    for (const [command, checked] of [['check', true], ['uncheck', false], ['toggle', true]] as const) {
      await run({ command, args: [checkbox] });
      expect((await run({ command: 'is', args: [checkbox, '--property', 'checked'] })).result).toBe(checked);
    }
    const dropdown = await findRef('combobox');
    expect((await run({ command: 'get', args: [dropdown, '--property', 'value'] })).value).toBe('Alpha');
    await run({ command: 'select', args: [dropdown, 'Beta'] });
    expect((await run({ command: 'get', args: [dropdown, '--property', 'value'] })).value).toBe('Beta');
  } finally {
    try {
      await computerUse.dispose();
    } finally {
      fixture?.kill();
      rmSync(root, { recursive: true, force: true });
    }
  }
}, 90_000);
