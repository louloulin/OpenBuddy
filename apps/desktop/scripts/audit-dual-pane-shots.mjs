import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';

/**
 * §5.4 #5 Muse 式双栏操作审计实机验收 + 截图。
 *
 *   node apps/desktop/scripts/audit-dual-pane-shots.mjs
 *
 * 真机 Electron + 隔离 profile + 假模型：
 *  1) 假模型请求 `bash` 工具 → 默认「询问」模式产生真实待批权限请求；
 *  2) 安全中心「审计日志」右栏「计划执行」实时出现该待确认操作（3s 轮询）；
 *  3) 用户拒绝后，左栏「已完成」出现 `tool-deny` 记录，右栏清空；
 *  4) 两态各截一张图。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'audit-dual-'));
const profile = join(temp, 'profile');
const cwd = join(profile, 'pi', 'inbox');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(cwd, { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });

const server = createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  let data = {};
  try { data = JSON.parse(body); } catch { /* ignore */ }
  const messages = Array.isArray(data.messages) ? data.messages : [];
  const hasToolResult = messages.some((m) => m.role === 'tool');
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const chunk = (delta, finish = null) =>
    res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: 'assistant' });
  if (hasToolResult) {
    chunk({ content: '已取消该命令。' });
    chunk({}, 'stop');
    res.end('data: [DONE]\n\n');
    return;
  }
  chunk({
    tool_calls: [{
      index: 0,
      id: 'call-bash',
      type: 'function',
      function: { name: 'bash', arguments: JSON.stringify({ command: 'echo openbuddy-audit-dual' }) },
    }],
  });
  chunk({}, 'tool_calls');
  res.end('data: [DONE]\n\n');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-audit-dual-shots', main: 'bootstrap.cjs' }));
await writeFile(join(harness, 'bootstrap.cjs'), `
const {app}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
Object.defineProperty(app,'isPackaged',{get:()=>true});
import(${JSON.stringify(pathToFileURL(main).href)}).catch(e=>{console.error(e);app.exit(1)});
`);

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

const app = await electron.launch({
  executablePath: require('electron'),
  args: [harness],
  env: { ...process.env, OPENBUDDY_SMOKE_TEST: '0', OPENBUDDY_DEFAULT_APPS: 'off' },
  timeout: 30000,
});
const pageErrors = [];
try {
  const page = await app.firstWindow();
  page.on('pageerror', (e) => { pageErrors.push(String(e)); console.log('PAGEERROR', String(e).slice(0, 200)); });
  const call = (command, payload = {}) =>
    page.evaluate(({ command, payload }) => window.openbuddy.invoke(command, payload), { command, payload });

  await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
  await call('agent_init', { cwd });
  await call('providers_save_provider', {
    provider: {
      id: 'dual-fixture',
      providerKind: 'custom',
      label: 'Dual Fixture',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiBackend: 'chat_completions',
      authScheme: 'bearer',
      apiKey: 'ui3-fixture-key',
    },
  });
  await call('providers_save_model', { model: { modelId: 'fixture', providerId: 'dual-fixture', displayName: 'fixture' } });
  await page.getByRole('button', { name: /^选择模型：/ }).click();
  await page.getByRole('searchbox', { name: '搜索模型或提供商' }).fill('Dual Fixture');
  await page.getByRole('group', { name: 'Dual Fixture', exact: true }).getByRole('option').click();

  // 1) 触发一次需要审批的 bash 调用（不立刻处理）。
  await page.locator('.wb-composer__input').fill('运行一个命令');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  let requestId = '';
  await until(async () => {
    const pending = await call('permission_pending', {});
    const request = pending?.requests?.[0];
    if (!request) return false;
    requestId = request.requestId;
    return true;
  }, 30000);
  check('产生真实待批权限请求', !!requestId, requestId);

  // 2) 安全中心审计页：右栏「计划执行」实时出现。
  const settingsWindowPromise = app.waitForEvent('window', { timeout: 20000 });
  await call('window_open_settings', { section: 'security' });
  const settings = await settingsWindowPromise;
  await settings.waitForLoadState('domcontentloaded');
  await settings.getByRole('tab', { name: '审计日志' }).click();
  const planned = settings.getByRole('region', { name: '计划执行' });
  await planned.waitFor({ state: 'visible', timeout: 20000 });
  await until(async () => (await planned.innerText()).includes('bash'), 15000);
  const plannedText = await planned.innerText();
  check('右栏展示待确认的 bash 调用', plannedText.includes('bash') && plannedText.includes('待确认'), plannedText.slice(0, 160));
  await settings.waitForTimeout(400);
  await settings.screenshot({ path: 'release/audit-dual-pending.png' });
  console.log('SHOT audit-dual-pending');

  // 3) 用户拒绝 → 左栏出现 tool-deny，右栏清空。
  await call('agent_resolve_permission', { requestId, optionId: 'deny' });
  await page.waitForFunction(() => !document.querySelector('.wb-composer__send--stop'), undefined, { timeout: 30000 });
  await settings.getByRole('button', { name: '刷新' }).click();

  const completed = settings.getByRole('region', { name: '已完成' });
  await until(async () => (await completed.innerText()).includes('拒绝'), 15000);
  const completedText = await completed.innerText();
  check('左栏出现 tool-deny「拒绝」记录', completedText.includes('拒绝'), completedText.slice(0, 160));
  const listed = await call('security_audit_list', { limit: 50 });
  check('审计日志落了一条 tool-deny', (listed.events ?? []).some((event) => event.action === 'tool-deny'), JSON.stringify((listed.events ?? []).map((e) => e.action)));
  await until(async () => (await planned.innerText()).includes('没有等待确认的操作'), 15000);
  check('拒绝后右栏清空', (await planned.innerText()).includes('没有等待确认的操作'), (await planned.innerText()).slice(0, 120));
  await settings.screenshot({ path: 'release/audit-dual-completed.png' });
  console.log('SHOT audit-dual-completed');

  await app.close();
  console.log('AUDIT_DUAL_SHOTS_DONE', await realpath('release'));
  console.log('AUDIT_DUAL_FAILURES', fail.length, fail.join(' | '));
  if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
  process.exit(fail.length ? 1 : 0);
} catch (error) {
  console.error('AUDIT_DUAL_ERROR', error);
  try { await app.close(); } catch { /* ignore */ }
  process.exit(1);
} finally {
  server.closeAllConnections?.();
  await new Promise((r) => server.close(() => r()));
}
