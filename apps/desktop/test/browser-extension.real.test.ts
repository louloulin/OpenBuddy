// @vitest-environment node
/**
 * BR-8 实机验收（Mac ARM64）：真实 Chrome(ium) + 真实扩展 + native messaging。
 *
 * 默认跳过；用 OPENBUDDY_REAL_CHROME=1 运行。品牌 Chrome 从 137 起移除了
 * `--load-extension`，需用 OPENBUDDY_CHROME_BIN 指向 Chrome for Testing。
 * native host 清单写进临时 Chrome profile 的 NativeMessagingHosts，不碰系统目录。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type BrowserContext } from 'playwright-core';
import { createServer, type Server } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { BrowserExtensionHost } from '../src/native/browser-extension/host-server.js';
import { createBrowserService } from '../src/native/browser-service.js';
import {
  OPENBUDDY_EXTENSION_ID,
  OPENBUDDY_NATIVE_HOST_NAME,
  installNativeHost,
  writeDiscoveryFile,
} from '../src/native/browser-extension/native-host.js';

const enabled = process.env.OPENBUDDY_REAL_CHROME === '1' && process.platform === 'darwin';
const repoRoot = resolve('.');
const extensionDir = join(repoRoot, 'apps/desktop/browser-extension');
const electronPath = join(repoRoot, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
const shimPath = join(repoRoot, 'apps/desktop/resources/browser-extension/openbuddy-native-host.cjs');
/** 品牌 Chrome 从 137 起移除了 --load-extension；实机验收用 Chrome for Testing。 */
const chromeBin = process.env.OPENBUDDY_CHROME_BIN;
/**
 * Chrome 按 user-data-dir 下的 NativeMessagingHosts 查清单；Playwright 用临时 profile，
 * 所以清单也写进临时 profile，不碰系统目录。
 */

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>BR8 实机验收</title></head>
<body><h1>BR8 实机验收</h1>
<label>姓名 <input id="name" aria-label="姓名"></label>
<button id="submit" type="button">提交</button>
<div id="out" role="status" tabindex="0"></div>
<script>
document.getElementById('submit').addEventListener('click', () => {
  const value = document.getElementById('name').value;
  document.getElementById('out').textContent = '结果：' + value;
  console.log('br8 submitted ' + value);
  fetch('/api/ping?value=' + encodeURIComponent(value)).catch(() => {});
});
</script></body></html>`;

describe.skipIf(!enabled)('BR-8 真实 Chrome + 扩展', () => {
  let temp = '';
  let server: Server;
  let base = '';
  let host: BrowserExtensionHost;
  let context: BrowserContext;
  let service: ReturnType<typeof createBrowserService>;
  const MAIN_CONTEXT = { sessionId: 'br8-main', toolCallId: 'br8' };
  let confirmAnswer = true;
  const ctx = () => ({ sessionId: `br8-${++session}`, toolCallId: 'br8' });

  beforeAll(async () => {
    temp = await mkdtemp(join(tmpdir(), 'ob-br8-'));
    server = createServer((request, response) => {
      if (request.url?.startsWith('/api/ping')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"ok":true}');
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('server did not bind');
    base = `http://127.0.0.1:${address.port}`;
  }, 60_000);

  afterAll(async () => {
    await context?.close().catch(() => {});
    await host?.stop().catch(() => {});
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    if (temp) await rm(temp, { recursive: true, force: true }).catch(() => {});
  }, 60_000);

  it('fail-closed：扩展未连接时拒绝动作并给出安装指引', async () => {
    const standalone = createBrowserService({
      host: { connected: false, request: async () => undefined, onConnectionChange: () => () => {} } as never,
      userData: join(temp, 'unused'),
      socketPath: join(temp, 'unused.sock'),
      token: 'unused',
      packaged: false,
      resourcesPath: '',
      appPath: repoRoot,
      electronPath,
      confirm: async () => false,
    });
    const result = await standalone.execute({ command: 'navigate', url: `${base}/` }, MAIN_CONTEXT);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.type === 'text' && result.content[0].text).toContain('浏览器扩展未连接');
    expect(result.content[0]?.type === 'text' && result.content[0].text).toContain('登记本机宿主');
  });

  it('真实扩展：导航 → 快照 → 输入 → 点击 → 再观察 → 截图 → 停止释放', async () => {
    const userData = join(temp, 'profile');
    await mkdir(userData, { recursive: true });
    const socketPath = join(userData, 'browser-extension', 'host.sock');
    const token = 'br8-token';
    writeDiscoveryFile(join(userData, 'browser-extension', 'host.json'), socketPath, token);

    // 登记 native host 到临时 Chrome profile 的 NativeMessagingHosts。
    const chromeProfile = join(temp, 'chrome');
    const manifestFile = join(chromeProfile, 'NativeMessagingHosts', `${OPENBUDDY_NATIVE_HOST_NAME}.json`);
    installNativeHost({
      paths: {
        discoveryFile: join(userData, 'browser-extension', 'host.json'),
        launcherFile: join(userData, 'browser-extension', 'openbuddy-native-host.sh'),
        manifestFile,
      },
      electronPath,
      shimPath,
      extensionIds: [OPENBUDDY_EXTENSION_ID],
    });

    host = new BrowserExtensionHost({ socketPath, token });
    await host.start();
    service = createBrowserService({
      host,
      userData,
      token,
      socketPath,
      packaged: false,
      resourcesPath: '',
      appPath: repoRoot,
      electronPath,
      confirm: async () => confirmAnswer,
    });
    // 清单写进临时 Chrome profile；产品设置页的状态指向默认 profile，这里只校验本次运行用到的清单。
    expect((await readFile(manifestFile, 'utf8')).includes(OPENBUDDY_EXTENSION_ID)).toBe(true);

    context = await chromium.launchPersistentContext(join(temp, 'chrome'), {
      ...(chromeBin ? { executablePath: chromeBin } : {}),
      headless: false,
      args: [
        `--disable-extensions-except=${extensionDir}`,
        `--load-extension=${extensionDir}`,
        '--no-first-run',
        '--no-default-browser-check',
      ],
    });

    // 等扩展的 service worker，并从 URL 里取真实扩展 ID。
    let worker = context.serviceWorkers().find((item) => item.url().includes(OPENBUDDY_EXTENSION_ID));
    for (let i = 0; i < 100 && !worker; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      worker = context.serviceWorkers().find((item) => item.url().includes(OPENBUDDY_EXTENSION_ID));
    }
    expect(worker, 'extension service worker must load').toBeTruthy();
    const extensionId = new URL(worker!.url()).host;
    expect(extensionId).toBe(OPENBUDDY_EXTENSION_ID);

    // 打开 popup 触发 connectNative（与用户点扩展图标等价）。
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    for (let i = 0; i < 150 && !service.status().connected; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    expect(service.status().connected, 'native messaging should connect').toBe(true);
    for (let i = 0; i < 50 && !service.status().extensionVersion; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const manifestVersion = JSON.parse(await readFile(join(extensionDir, 'manifest.json'), 'utf8')).version;
    expect(service.status().extensionVersion).toBe(manifestVersion);

    const navigated = await service.execute({ command: 'navigate', url: `${base}/` }, MAIN_CONTEXT);
    expect(navigated.isError).not.toBe(true);
    const tabId = Number(/标签页 id：(\d+)/.exec(navigated.content[0]?.type === 'text' ? navigated.content[0].text : '')?.[1]);
    expect(Number.isInteger(tabId), 'navigate must report a tab id').toBe(true);

    const snapshot1 = await service.execute({ command: 'snapshot', tabId }, MAIN_CONTEXT);
    const snapshotText = snapshot1.content[0]?.type === 'text' ? snapshot1.content[0].text : '';
    expect(snapshotText).toContain('BR8 实机验收');
    const inputRef = /\[(t\d+\.f\d+\.r\d+)\] textbox "姓名"/.exec(snapshotText)?.[1];
    expect(inputRef, 'snapshot should expose the name input').toBeTruthy();

    const filled = await service.execute({ command: 'act', ref: inputRef, action: 'fill', value: 'OpenBuddy' }, MAIN_CONTEXT);
    expect(filled.isError).not.toBe(true);

    const snapshot2 = await service.execute({ command: 'snapshot', tabId }, MAIN_CONTEXT);
    const buttonRef = /\[(t\d+\.f\d+\.r\d+)\] button "提交"/.exec(snapshot2.content[0]?.type === 'text' ? snapshot2.content[0].text : '')?.[1];
    expect(buttonRef, 'snapshot should expose the submit button').toBeTruthy();

    const clicked = await service.execute({ command: 'act', ref: buttonRef, action: 'click' }, MAIN_CONTEXT);
    expect(clicked.isError).not.toBe(true);

    const snapshot3 = await service.execute({ command: 'snapshot', tabId }, MAIN_CONTEXT);
    expect(snapshot3.content[0]?.type === 'text' && snapshot3.content[0].text).toContain('结果：OpenBuddy');

    const observed = await service.execute({ command: 'observe', kind: 'console', since: 0, tabId }, MAIN_CONTEXT);
    expect(observed.content[0]?.type === 'text' && observed.content[0].text).toContain('br8 submitted OpenBuddy');
    const network = await service.execute({ command: 'observe', kind: 'network', since: 0, tabId }, MAIN_CONTEXT);
    expect(network.content[0]?.type === 'text' && network.content[0].text).toContain('/api/ping');

    const shot = await service.execute({ command: 'screenshot', tabId }, MAIN_CONTEXT);
    const image = shot.content.find((item) => item.type === 'image');
    expect(image && image.type === 'image' && image.data.length > 1000).toBe(true);
    if (image && image.type === 'image') {
      const bytes = Buffer.from(image.data, 'base64');
      expect(bytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      await writeFile(join(repoRoot, 'release/br8-real-screenshot.png'), bytes);
      expect(createHash('sha256').update(bytes).digest('hex')).toHaveLength(64);
    }

    // 停止：租约释放，后续操作必须重新接管。
    const stopped = await service.execute({ command: 'stop', tabId }, MAIN_CONTEXT);
    expect(stopped.isError).not.toBe(true);
    expect(service.status().leasedTabs).toBe(0);
    const afterStop = await service.execute({ command: 'snapshot', tabId }, MAIN_CONTEXT);
    expect(afterStop.isError).toBe(true);
    expect(afterStop.content[0]?.type === 'text' && afterStop.content[0].text).toContain('尚未被本会话接管');
  }, 120_000);

  it('接管已登录标签页：本机确认；拒绝则不接管；跨会话租约隔离', async () => {
    // 用户自己的标签页（带 cookie，模拟登录态）。
    await context.addCookies([{ name: 'session', value: 'signed-in', url: base }]);
    const userPage = await context.newPage();
    await userPage.goto(`${base}/account`);
    await userPage.evaluate(() => { document.title = '已登录的账户'; document.body.insertAdjacentHTML('beforeend', '<button id="logout">退出登录</button>'); });

    const tabs = await service.execute({ command: 'tabs' }, MAIN_CONTEXT);
    const tabsText = tabs.content[0]?.type === 'text' ? tabs.content[0].text : '';
    const userTabId = Number(new RegExp(`#(\\d+) 已登录的账户 — ${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/account`).exec(tabsText)?.[1]);
    expect(Number.isInteger(userTabId), 'tabs should list the user tab').toBe(true);

    // 用户拒绝 → fail-closed。
    confirmAnswer = false;
    const claimContext = { sessionId: 'br8-claim', toolCallId: 'br8' };
    const otherContext = { sessionId: 'br8-other', toolCallId: 'br8' };
    const refused = await service.execute({ command: 'claim', tabId: userTabId }, claimContext);
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.type === 'text' && refused.content[0].text).toContain('用户拒绝了');
    expect((await userPage.evaluate(() => document.cookie)).includes('session=signed-in')).toBe(true);

    // 用户同意 → 接管并读快照。
    confirmAnswer = true;
    const claimed = await service.execute({ command: 'claim', tabId: userTabId }, claimContext);
    expect(claimed.isError).not.toBe(true);
    const snapshot = await service.execute({ command: 'snapshot', tabId: userTabId }, claimContext);
    const text = snapshot.content[0]?.type === 'text' ? snapshot.content[0].text : '';
    expect(text).toContain('已登录的账户');
    expect(text).toContain('退出登录');

    // 另一个会话不能碰这个租约。
    const other = await service.execute({ command: 'snapshot', tabId: userTabId }, otherContext);
    expect(other.isError).toBe(true);
    expect(other.content[0]?.type === 'text' && other.content[0].text).toContain('属于另一个会话');

    await service.execute({ command: 'stop', tabId: userTabId }, claimContext);
    expect(service.status().leasedTabs).toBe(0);
  }, 60_000);
});
