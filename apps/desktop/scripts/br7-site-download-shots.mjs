import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { connect } from 'node:net';

/**
 * BR-7 站点授权 + 受控下载落地实机验收 + 截图。
 *
 *   node apps/desktop/scripts/br7-site-download-shots.mjs
 *
 * 真机 Electron + 隔离 profile + 假扩展（真实 Unix 套接字 + token 握手）：
 *  1) 开启站点白名单并授权 example.com，模型真实 navigate 成功拿到租约；
 *  2) 未授权的 blocked.example 被 fail-closed 拒绝（历史里是失败的 navigate）；
 *  3) 受控下载开启后，模拟下载完成事件收到 `{path}` 回复，文件真实落到 browser-downloads；
 *  4) 截图设置页的站点授权 / 受控下载区块。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'br7-'));
const profile = join(temp, 'profile');
const cwd = join(profile, 'pi', 'inbox');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(cwd, { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });

// ---- 假模型：按用户消息决定要导航的站点；拿到工具结果后收尾 ----
const requests = [];
const server = createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  let data = {};
  try { data = JSON.parse(body); } catch { /* ignore */ }
  requests.push(data);
  const messages = Array.isArray(data.messages) ? data.messages : [];
  const hasToolResult = messages.some((m) => m.role === 'tool');
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const chunk = (delta, finish = null) =>
    res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: 'assistant' });
  if (hasToolResult) {
    chunk({ content: '已完成。' });
    chunk({}, 'stop');
    res.end('data: [DONE]\n\n');
    return;
  }
  const text = JSON.stringify(messages);
  const url = text.includes('blocked') ? 'https://blocked.example/' : 'https://example.com/';
  chunk({ tool_calls: [{ index: 0, id: 'call-nav', type: 'function', function: { name: 'ob_browser_use', arguments: JSON.stringify({ command: 'navigate', url }) } }] });
  chunk({}, 'tool_calls');
  res.end('data: [DONE]\n\n');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-br7-shots', main: 'bootstrap.cjs' }));
await writeFile(join(harness, 'bootstrap.cjs'), `
const {app}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
Object.defineProperty(app,'isPackaged',{get:()=>true});
import(${JSON.stringify(pathToFileURL(main).href)}).catch(e=>{console.error(e);app.exit(1)});
`);

const app = await electron.launch({
  executablePath: require('electron'),
  args: [harness],
  env: { ...process.env, OPENBUDDY_SMOKE_TEST: '0', OPENBUDDY_DEFAULT_APPS: 'off' },
  timeout: 30000,
});
const page = await app.firstWindow();
const pageErrors = [];
page.on('pageerror', (e) => { pageErrors.push(String(e)); console.log('PAGEERROR', String(e).slice(0, 200)); });
const call = (command, payload = {}) =>
  page.evaluate(({ command, payload }) => window.openbuddy.invoke(command, payload), { command, payload });

const fail = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
  if (!ok) fail.push(name);
};
const until = async (predicate, timeoutMs = 20000) => {
  const end = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() > end) throw Error('timeout');
    await new Promise((r) => setTimeout(r, 150));
  }
};

/** 假扩展：真实 NDJSON 协议；既能响应宿主请求，也能发起带 id 的请求并等回复。 */
function fakeExtension(socketPath, token) {
  const socket = connect({ path: socketPath });
  const methods = [];
  const pending = new Map();
  let buffer = '';
  let nextId = 1;
  socket.setEncoding('utf8');
  const respond = (method) => {
    if (method === 'hello') return { extensionVersion: 'test-0.1.0' };
    if (method === 'tabs.create') return { id: 42, url: 'https://example.com/', title: '示例页' };
    if (method === 'debugger.attach') return { attached: true };
    if (method === 'overlay.show') return { shown: true };
    if (method === 'overlay.hide') return { hidden: true };
    if (method === 'debugger.detach') return { detached: true };
    if (method === 'tabs.query') return [{ id: 42, url: 'https://example.com/', title: '示例页' }];
    return {};
  };
  socket.on('data', (chunkStr) => {
    buffer += chunkStr;
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf('\n');
      if (!line) continue;
      let envelope;
      try { envelope = JSON.parse(line); } catch { continue; }
      if (envelope.method && envelope.id) {
        methods.push(envelope.method);
        socket.write(`${JSON.stringify({ id: envelope.id, ok: true, protocolVersion: 1, result: respond(envelope.method) })}\n`);
        continue;
      }
      if (envelope.id && pending.has(envelope.id)) {
        const entry = pending.get(envelope.id);
        pending.delete(envelope.id);
        clearTimeout(entry.timer);
        if (envelope.ok === false) entry.reject(new Error(envelope.error?.message ?? 'failed'));
        else entry.resolve(envelope.result ?? envelope);
      }
    }
  });
  const send = (envelope) => socket.write(`${JSON.stringify({ protocolVersion: 1, ...envelope })}\n`);
  send({ method: 'host.hello', payload: { token } });
  return {
    methods,
    request(method, payload, timeoutMs = 8000) {
      return new Promise((resolvePromise, rejectPromise) => {
        const id = `ext-${nextId++}`;
        const timer = setTimeout(() => { pending.delete(id); rejectPromise(new Error(`timeout ${method}`)); }, timeoutMs);
        pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
        send({ id, method, payload });
      });
    },
    close: () => socket.destroy(),
  };
}

async function allowNextPermission(sessionId) {
  await until(async () => {
    const pending = await call('permission_pending', { sessionId });
    const request = pending?.requests?.[0];
    if (!request) return false;
    await call('agent_resolve_permission', { requestId: request.requestId, optionId: 'allow' });
    return true;
  }, 20000);
}

async function runNavigate(prompt) {
  const sessionId = await call('agent_new_session', { cwd, modelId: 'fixture' });
  const sending = call('agent_send', { sessionId, text: prompt });
  await allowNextPermission(sessionId);
  await sending;
  return sessionId;
}

let extension;
try {
  await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });

  const discovery = JSON.parse(await readFile(join(profile, 'browser-extension', 'host.json'), 'utf8'));
  extension = fakeExtension(discovery.socketPath, discovery.token);
  await until(() => extension.methods.includes('hello'));

  await call('providers_save_provider', {
    provider: {
      id: 'br7-fixture',
      providerKind: 'custom',
      label: 'BR7 Fixture',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiBackend: 'chat_completions',
      authScheme: 'bearer',
      apiKey: 'ui3-fixture-key',
    },
  });
  await call('providers_save_model', { model: { modelId: 'fixture', providerId: 'br7-fixture', displayName: 'fixture' } });
  await call('agent_init', { cwd });

  // 1) 开启站点白名单并授权 example.com。
  const restrict = await call('browser_use_set_site_restriction', { enabled: true });
  check('开启站点限制', restrict.restrict === true, JSON.stringify(restrict));
  const granted = await call('browser_use_site_grant', { origin: 'example.com' });
  check('授权 example.com（归一成 origin）', granted.sites.includes('https://example.com'), JSON.stringify(granted.sites));

  // 2) 已授权站点：真实 navigate 成功。
  await runNavigate('打开 example.com 看一下');
  const afterGranted = await call('browser_use_status');
  check('已授权站点可导航并拿到租约', afterGranted.leasedTabs === 1, JSON.stringify({ leasedTabs: afterGranted.leasedTabs }));

  // 3) 未授权站点：fail-closed。
  await runNavigate('打开 blocked.example 看一下');
  const history = await call('browser_use_history');
  const blockedStep = (history ?? []).find((step) => step.command === 'navigate' && !step.ok);
  check('未授权站点被 fail-closed 拒绝', !!blockedStep && /browser_site_not_authorized/.test(blockedStep.error ?? ''), JSON.stringify((history ?? []).map((s) => `${s.command}:${s.ok ? 'ok' : 'err'}`)));

  // 4) 受控下载：开启归目录，模拟下载完成，拿回复并核对文件落地。
  const policy = await call('browser_use_set_download_policy', { managed: true });
  check('开启受控下载归目录', policy.downloadsManaged === true, JSON.stringify(policy));
  const downloadFile = join(temp, 'manual-report.csv');
  await writeFile(downloadFile, 'ticker,score\n600519,9\n');
  const reply = await extension.request('extension.download_completed', {
    filename: downloadFile,
    url: 'https://example.com/manual-report.csv',
    tabId: 42,
  });
  const landed = reply?.path ?? '';
  check('下载完成事件收到 {path} 回复', typeof landed === 'string' && landed.includes('browser-downloads'), JSON.stringify(reply));
  check('文件真实落到 OpenBuddy 下载目录', !!landed && existsSync(landed) && landed.includes('manual-report.csv'), landed);
  check('原位置文件已移走', !existsSync(downloadFile), downloadFile);
  const withDownload = await call('browser_use_history');
  const downloadStep = (withDownload ?? []).find((step) => step.command === 'download');
  check('活动历史留下下载落痕', !!downloadStep && downloadStep.action === 'managed', JSON.stringify(downloadStep));

  // 5) 设置页截图：站点授权 + 受控下载。
  const settingsWindowPromise = app.waitForEvent('window', { timeout: 20000 });
  await call('window_open_settings', { section: 'device-connections' });
  const settings = await settingsWindowPromise;
  await settings.waitForLoadState('domcontentloaded');
  await settings.getByText('站点授权').waitFor({ state: 'visible', timeout: 25000 });
  await settings.getByText('站点授权').scrollIntoViewIfNeeded();
  await settings.waitForTimeout(600);
  await settings.screenshot({ path: 'release/br7-site-authorization.png' });
  console.log('SHOT br7-site-authorization');
  const settingsText = await settings.locator('body').innerText();
  check('设置页显示站点授权与允许的网站', settingsText.includes('站点授权') && settingsText.includes('https://example.com'), settingsText.slice(0, 200));
  check('设置页显示受控下载开关', settingsText.includes('受控下载'), settingsText.slice(0, 200));

  // 6) 浏览器活动截图（navigate + 下载落痕）。
  await page.getByRole('button', { name: '更多' }).first().hover();
  const menu = page.getByRole('menu').first();
  await menu.waitFor({ state: 'visible', timeout: 10000 });
  await menu.getByRole('menuitem', { name: '浏览器活动' }).evaluate((el) => el.click());
  const region = page.getByRole('region', { name: '浏览器活动' });
  await region.waitFor({ state: 'visible', timeout: 20000 });
  await page.waitForTimeout(1000);
  const regionText = await region.innerText();
  check('活动页显示下载落痕与已授权导航', regionText.includes('download') && regionText.includes('navigate'), regionText.slice(0, 200));
  await page.screenshot({ path: 'release/br7-browser-guard.png' });
  console.log('SHOT br7-browser-guard');

  await app.close();
  console.log('BR7_SHOTS_DONE', await realpath('release'));
  console.log('BR7_FAILURES', fail.length, fail.join(' | '));
  if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
  process.exit(fail.length ? 1 : 0);
} finally {
  extension?.close();
  server.closeAllConnections?.();
  await new Promise((r) => server.close(() => r()));
}
