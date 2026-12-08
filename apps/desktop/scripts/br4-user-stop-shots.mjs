import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { connect } from 'node:net';

/**
 * BR-4 用户中断回传实机验收 + 截图。
 *
 *   node apps/desktop/scripts/br4-user-stop-shots.mjs
 *
 * 真机 Electron + 隔离 profile：
 *  1) 用一个「假扩展」经**真实 Unix 套接字 + token 握手**连上桌面宿主（等价于 native messaging 到达）；
 *  2) 假模型让会话真实调用 `ob_browser_use navigate`（本机确认用命令自动放行），拿到标签页租约；
 *  3) 假扩展发 `extension.user_stop`（等价于用户点页面上的「停止」）；
 *  4) 断言：租约释放、执行历史留下 `stop / user-stop`、正在进行的回合被取消；
 *  5) 打开「浏览器活动」截图，时间线能看到这次用户停止。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'br4-'));
const profile = join(temp, 'profile');
// 桌面宿主预授权的工作区是 <userData>/pi/inbox；用它开真实会话，避免触发文件夹选择对话框。
const cwd = join(profile, 'pi', 'inbox');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(cwd, { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });

// ---- 假模型：第一条让模型调用浏览器 navigate；拿到工具结果后挂住，保持回合运行 ----
const requests = [];
const held = new Set();
const server = createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  let data = {};
  try { data = JSON.parse(body); } catch { /* ignore */ }
  requests.push(data);
  const hasToolResult = Array.isArray(data.messages) && data.messages.some((m) => m.role === 'tool');
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const chunk = (delta, finish = null) =>
    res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: 'assistant' });
  if (!hasToolResult) {
    chunk({ tool_calls: [{ index: 0, id: 'call-nav', type: 'function', function: { name: 'ob_browser_use', arguments: JSON.stringify({ command: 'navigate', url: 'https://example.com' }) } }] });
    chunk({}, 'tool_calls');
    res.end('data: [DONE]\n\n');
    return;
  }
  // 保持连接不结束：会话保持 busy，用户停止时才会被取消。
  held.add(res);
  res.on('close', () => held.delete(res));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-br4-shots', main: 'bootstrap.cjs' }));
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

/** 假扩展：按原生消息协议（NDJSON）连上真实宿主，响应宿主的请求。 */
function fakeExtension(socketPath, token) {
  const socket = connect({ path: socketPath });
  const methods = [];
  let buffer = '';
  socket.setEncoding('utf8');
  const respond = (method) => {
    if (method === 'hello') return { extensionVersion: 'test-0.1.0' };
    if (method === 'tabs.create') return { id: 42, url: 'https://example.com', title: '示例页' };
    if (method === 'debugger.attach') return { attached: true };
    if (method === 'overlay.show') return { shown: true };
    if (method === 'overlay.hide') return { hidden: true };
    if (method === 'debugger.detach') return { detached: true };
    if (method === 'tabs.query') return [{ id: 42, url: 'https://example.com', title: '示例页' }];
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
      }
    }
  });
  const send = (envelope) => socket.write(`${JSON.stringify({ protocolVersion: 1, ...envelope })}\n`);
  send({ method: 'host.hello', payload: { token } });
  return {
    methods,
    stop: (tabId) => send({ method: 'extension.user_stop', payload: { tabId, source: 'overlay' } }),
    close: () => socket.destroy(),
  };
}

let extension;
try {
  await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });

  // 1) 读发现文件，伪造扩展连上真实宿主。
  const discovery = JSON.parse(await readFile(join(profile, 'browser-extension', 'host.json'), 'utf8'));
  extension = fakeExtension(discovery.socketPath, discovery.token);
  await until(() => extension.methods.includes('hello'));
  const statusConnected = await call('browser_use_status');
  check('假扩展经真实套接字握手后宿主认为已连接', statusConnected.connected === true, JSON.stringify({ connected: statusConnected.connected }));

  // 2) 配置本地假模型。
  await call('providers_save_provider', {
    provider: {
      id: 'br4-fixture',
      providerKind: 'custom',
      label: 'BR4 Fixture',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiBackend: 'chat_completions',
      authScheme: 'bearer',
      apiKey: 'ui3-fixture-key',
    },
  });
  await call('providers_save_model', { model: { modelId: 'fixture', providerId: 'br4-fixture', displayName: 'fixture' } });
  await call('agent_init', { cwd });
  const sessionId = await call('agent_new_session', { cwd, modelId: 'fixture' });
  // agent_send 会等到整个回合结束才返回；模型第二次请求被挂住，所以这里故意不 await。
  void call('agent_send', { sessionId, text: '打开 example.com 看一下' }).catch(() => undefined);

  // 3) 浏览器工具是 alwaysConfirm：等权限请求后自动放行本次。
  await until(async () => {
    const pending = await call('permission_pending', { sessionId });
    const request = pending?.requests?.[0];
    if (!request) return false;
    await call('agent_resolve_permission', { requestId: request.requestId, optionId: 'allow' });
    return true;
  });
  const granted = await call('browser_use_status');
  check('navigate 后拿到标签页租约', granted.leasedTabs === 1, JSON.stringify({ leasedTabs: granted.leasedTabs }));
  check('假扩展真实收到了 tabs.create / debugger.attach / overlay.show', ['tabs.create', 'debugger.attach', 'overlay.show'].every((m) => extension.methods.includes(m)), JSON.stringify(extension.methods));

  // 回合此时应仍在运行（模型第二次请求被挂住）。
  const before = await call('tasks_list');
  check('用户停止前会话仍在运行', (before ?? []).some((task) => (task.id ?? task.sessionId) === sessionId));

  // 4) 用户点「停止」：扩展上报 extension.user_stop。
  extension.stop(42);
  await until(async () => (await call('browser_use_status')).leasedTabs === 0);
  check('用户停止后租约释放', (await call('browser_use_status')).leasedTabs === 0);

  const history = await call('browser_use_history');
  const stopStep = (history ?? []).find((step) => step.command === 'stop' && step.action === 'user-stop');
  check('执行历史留下「用户停止」', !!stopStep && stopStep.tabId === 42, JSON.stringify((history ?? []).map((s) => `${s.command}:${s.action ?? ''}`)));

  // 5) 正在进行的回合并发取消。
  await until(async () => {
    const tasks = await call('tasks_list');
    return !(tasks ?? []).some((task) => (task.id ?? task.sessionId) === sessionId);
  }, 15000);
  check('正在进行的回合并发取消', true);

  // 6) 截图：浏览器活动时间线。
  await page.getByRole('button', { name: '更多' }).first().hover();
  const menu = page.getByRole('menu').first();
  await menu.waitFor({ state: 'visible', timeout: 10000 });
  await menu.getByRole('menuitem', { name: '浏览器活动' }).evaluate((el) => el.click());
  const region = page.getByRole('region', { name: '浏览器活动' });
  await region.waitFor({ state: 'visible', timeout: 20000 });
  await page.waitForTimeout(1200);
  const regionText = await region.innerText();
  check('活动页时间线显示 stop / user-stop', regionText.includes('stop') && regionText.includes('user-stop'), regionText.slice(0, 200));
  check('活动页如实显示扩展已连接', regionText.includes('扩展已连接'), regionText.slice(0, 120));
  await page.screenshot({ path: 'release/br4-user-stop.png' });
  console.log('SHOT br4-user-stop');

  await app.close();
  console.log('BR4_SHOTS_DONE', await realpath('release'));
  console.log('BR4_FAILURES', fail.length, fail.join(' | '));
  if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
  process.exit(fail.length ? 1 : 0);
} finally {
  extension?.close();
  for (const res of held) { try { res.end(); } catch { /* ignore */ } }
  server.closeAllConnections?.();
  await new Promise((r) => server.close(() => r()));
}
