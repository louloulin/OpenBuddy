// @vitest-environment node
/**
 * BD-4 实机验收：受管 Chrome 的子 frame（OOPIF）事件采集。
 *
 * 默认跳过；`OPENBUDDY_REAL_CHROME=1` 启用。启动真实本机 Chrome（隔离 profile），
 * 打开一个包含跨源 iframe（127.0.0.1 vs localhost 视为不同站）的页面，iframe 内
 * 打 console 并请求同源接口；断言这些事件按主标签页进入观察缓冲。
 *
 * 不依赖扩展、不依赖模型：直接驱动受管宿主（`createManagedBrowserHost`）。
 * 已知边界：同源子 frame 由主 session 采集，不需要独立 session；这里专门测 OOPIF。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchManagedChrome, findChrome, type ManagedChrome } from '../src/native/browser-managed/chrome.js';
import { createCdpClient, type CdpClient } from '../src/native/browser-managed/cdp.js';
import { createManagedBrowserHost, type ManagedBrowserHost } from '../src/native/browser-managed-backend.js';

const enabled = process.env.OPENBUDDY_REAL_CHROME === '1' && process.platform === 'darwin';

describe.skipIf(!enabled)('BD-4 子 frame 事件采集（真实 Chrome）', () => {
  let temp = '';
  let chrome: ManagedChrome | undefined;
  let cdp: CdpClient | undefined;
  let host: ManagedBrowserHost | undefined;
  let server: Server;
  let iframeBase = '';
  let mainBase = '';

  beforeAll(async () => {
    temp = await mkdtemp(join(tmpdir(), 'ob-bd4-'));
    // 主页面在 127.0.0.1，iframe 用 localhost：site 不同 → Chrome 走 OOPIF。
    server = createServer((request, response) => {
      if (request.url?.startsWith('/frame')) {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(`<!doctype html><html><body><h2>子 frame</h2>
<script>
console.log('bd4-subframe-console');
fetch('/frame-api?from=sub').catch(() => {});
</script></body></html>`);
        return;
      }
      if (request.url?.startsWith('/frame-api')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"ok":true}');
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><head><title>BD-4 主页面</title></head><body>
<h1>BD-4</h1><iframe src="${iframeBase}/frame" width="320" height="200"></iframe>
<script>console.log('bd4-main-console');</script></body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('server did not bind');
    mainBase = `http://127.0.0.1:${address.port}`;
    iframeBase = `http://localhost:${address.port}`;

    const chromePath = process.env.OPENBUDDY_CHROME_PATH ?? findChrome();
    if (!chromePath) throw new Error('chrome_not_found');
    chrome = await launchManagedChrome({ chromePath, profileDir: join(temp, 'profile'), headless: true });
    cdp = createCdpClient({ url: chrome.wsUrl });
    host = createManagedBrowserHost({ cdp, userData: temp });
    await host.ready();
  }, 60_000);

  afterAll(async () => {
    host?.dispose();
    cdp?.close();
    await chrome?.stop().catch(() => undefined);
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    if (temp) await rm(temp, { recursive: true, force: true });
  });

  it('OOPIF 内的 console 与 network 按主标签页归位', async () => {
    const tabs = (await host!.request('tabs.query')) as Array<{ id: number; url: string }>;
    // 受管 Chrome 启动时有一个 about:blank 标签页；复用第一个即可。
    const tab = tabs[0]!;
    await host!.request('tabs.update', { tabId: tab.id, update: { url: mainBase } });

    const waitFor = async (kind: string, needle: string, timeoutMs = 15_000) => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const entries = (await host!.request('observe.read', { kind, tabId: tab.id })) as Array<{ text: string }>;
        if (entries.some((entry) => entry.text.includes(needle))) return entries;
        if (Date.now() > deadline) throw new Error(`timeout waiting for ${kind}:${needle}; got ${JSON.stringify(entries.slice(-5))}`);
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    };

    await waitFor('console', 'bd4-main-console');
    const consoleEntries = await waitFor('console', 'bd4-subframe-console');
    expect(consoleEntries.some((entry) => entry.text.includes('bd4-subframe-console'))).toBe(true);

    const networkEntries = await waitFor('network', '/frame-api');
    expect(networkEntries.some((entry) => entry.text.includes('/frame-api'))).toBe(true);
  }, 60_000);
});
