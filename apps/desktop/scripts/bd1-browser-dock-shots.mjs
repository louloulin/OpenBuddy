import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * BD-1 右侧浏览器舱 实机验收 + 截图（对标 Codex / Lumos / hope-agent）。
 *
 *   node apps/desktop/scripts/bd1-browser-dock-shots.mjs
 *
 * 真机 Electron + 隔离 userData + 真实本机 Chrome（受管后端）+ 假模型：
 *  1) 策略 allow-cdp，启动受管 Chrome；假模型 navigate → snapshot 建立会话租约；
 *  2) 对话顶栏出现「浏览器」按钮，点击打开右侧工作台的「浏览器」标签；
 *  3) 舱内显示真实受控标签页镜像、只读地址、执行时间线（按会话过滤）；
 *  4) 未连接扩展时状态为「受控中」，不显示假的「已连接」；
 *  5) 截图 release/bd1-browser-dock.png。
 *
 * 不启动 OpenBuddy 扩展：验证受管后端与右侧舱的组合，不依赖手动加载扩展。
 */
const require = createRequire(import.meta.url);
const mainEntry = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'bd1-'));
const profile = join(temp, 'profile');
const cwd = join(profile, 'pi', 'inbox');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(cwd, { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });

const FIXTURE_HTML = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>右侧浏览器舱测试页</title></head>
<body>
  <h1>右侧浏览器舱</h1>
  <p id="status">受管 Chrome 的真实页面</p>
  <button id="go" type="button">开始研究</button>
</body>
</html>`;
const SECOND_HTML = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>第二个研究页面</title></head>
<body>
  <h1>第二个研究页面</h1>
  <p>同一会话的第二个受控标签页</p>
</body>
</html>`;
const fixture = createServer((req, res) => {
  if (req.url === '/' || req.url === '/index.html' || req.url === '/second') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.url === '/second' ? SECOND_HTML : FIXTURE_HTML);
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});
await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
const fixtureUrl = `http://127.0.0.1:${fixture.address().port}/`;

/**
 * 真实模型模式：OPENBUDDY_REAL_MODEL=1 / OPENBUDDY_MAGPIE=1 时改用本机 magpie 网关的
 * DeepSeek（默认 auto/deepseek-v4.1-flash），不再起假模型。其余断言不变。
 */
const realModel = process.env.OPENBUDDY_REAL_MODEL === '1' || process.env.OPENBUDDY_MAGPIE === '1';
const REAL_MODEL_ID = process.env.OPENBUDDY_MAGPIE_MODEL ?? 'mwx/group/deepseek-v4.1-flash-1017';
const REAL_BASE_URL = process.env.OPENBUDDY_MAGPIE_BASE_URL ?? 'http://127.0.0.1:3425/v1';

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((block) => (block && typeof block === 'object' && typeof block.text === 'string' ? block.text : '')).filter(Boolean).join('\n');
  }
  return '';
}
function toolTexts(messages) {
  return (messages ?? []).filter((m) => m?.role === 'tool').map((m) => textOf(m.content)).filter(Boolean);
}
function parseTabId(texts) {
  // 取最后一个：同会话可能有多个标签页，最新打开的才是当前要操作的那个。
  let found;
  for (const text of texts) {
    const match = /标签页 id：(\d+)/.exec(text);
    if (match) found = Number(match[1]);
  }
  return found;
}

let callSeq = 0;
let modelServer;
let modelPort;
if (realModel) {
  const probe = await fetch(`${REAL_BASE_URL}/models`).catch(() => null);
  if (!probe?.ok) {
    console.error(`BD1_REAL_MODEL_UNAVAILABLE：无法连接 magpie 网关 ${REAL_BASE_URL}，请先启动 magpie.app`);
    process.exit(2);
  }
  const catalog = await probe.json().catch(() => ({}));
  if (!(catalog.data ?? []).some((model) => model?.id === REAL_MODEL_ID)) {
    console.error(`BD1_REAL_MODEL_MISSING：magpie 未列出 ${REAL_MODEL_ID}`);
    process.exit(2);
  }
  console.log('BD1_MODEL', REAL_MODEL_ID);
} else {
  modelServer = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    let data = {};
    try { data = JSON.parse(body); } catch { /* ignore */ }
    const messages = Array.isArray(data.messages) ? data.messages : [];
    const texts = toolTexts(messages);
    const tabId = parseTabId(texts);
    callSeq += 1;
    // 两页状态机：打开 A → 快照 A → 打开 B → 快照 B → 回答（验证同会话多标签切换）。
    const secondUrl = new URL('/second', fixtureUrl).href;
    let action = null;
    if (callSeq === 1) action = { command: 'navigate', url: fixtureUrl };
    else if (callSeq === 2) action = { command: 'snapshot', tabId };
    else if (callSeq === 3) action = { command: 'navigate', url: secondUrl };
    else if (callSeq === 4) action = { command: 'snapshot', tabId };

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const chunk = (delta, finish = null) =>
      res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: 'assistant' });
    if (action) {
      chunk({
        tool_calls: [{
          index: 0,
          id: `call-${callSeq}`,
          type: 'function',
          function: { name: 'ob_browser_use', arguments: JSON.stringify(action) },
        }],
      });
      chunk({}, 'tool_calls');
    } else {
      chunk({ content: '页面已读取。' });
      chunk({}, 'stop');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise((r) => modelServer.listen(0, '127.0.0.1', r));
  modelPort = modelServer.address().port;
  console.log('BD1_MODEL fixture');
}

await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-bd1-shots', main: 'bootstrap.cjs' }));
await writeFile(join(harness, 'bootstrap.cjs'), `
const {app}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
Object.defineProperty(app,'isPackaged',{get:()=>true});
import(${JSON.stringify(pathToFileURL(mainEntry).href)}).catch(e=>{console.error(e);app.exit(1)});
`);

const app = await electron.launch({
  executablePath: require('electron'),
  args: [harness],
  env: { ...process.env, OPENBUDDY_SMOKE_TEST: '0', OPENBUDDY_DEFAULT_APPS: 'off' },
  timeout: 30000,
});
const page = await app.firstWindow();
const pageErrors = [];
page.on('pageerror', (error) => {
  pageErrors.push(String(error));
  console.log('PAGEERROR', String(error).slice(0, 200));
});
const call = (command, payload = {}) =>
  page.evaluate(({ command, payload }) => window.openbuddy.invoke(command, payload), { command, payload });

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
  if (!ok) failures.push(name);
};
const until = async (predicate, timeoutMs = 20000, label = 'condition') => {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > end) throw new Error(`timeout: ${label}`);
    await new Promise((r) => setTimeout(r, 150));
  }
};

async function withPermissionAutoAllow(sessionId, run) {
  const resolved = new Set();
  const timer = setInterval(async () => {
    try {
      const pending = await call('permission_pending', { sessionId });
      for (const request of pending?.requests ?? []) {
        if (!request?.requestId || resolved.has(request.requestId)) continue;
        resolved.add(request.requestId);
        await call('agent_resolve_permission', { requestId: request.requestId, optionId: 'allow' }).catch(() => undefined);
      }
    } catch { /* 回合结束时权限表可能已经清空 */ }
  }, 150);
  try { return await run(); } finally { clearInterval(timer); }
}

let sessionId;
try {
  await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
  await call('agent_init', { cwd: await realpath(cwd) });
  const providerId = realModel ? 'bd1-magpie' : 'bd1-fixture';
  const modelId = realModel ? REAL_MODEL_ID : 'fixture';
  await call('providers_save_provider', {
    provider: {
      id: providerId,
      providerKind: realModel ? 'magpie' : 'custom',
      label: realModel ? 'Magpie（真实模型）' : 'BD1 Fixture',
      baseUrl: realModel ? REAL_BASE_URL : `http://127.0.0.1:${modelPort}/v1`,
      apiBackend: 'chat_completions',
      authScheme: 'bearer',
      ...(realModel ? {} : { apiKey: 'bd1-fixture-key' }),
    },
  });
  await call('providers_save_model', { model: { modelId, providerId, displayName: realModel ? 'DeepSeek V4.1 Flash' : 'fixture' } });
  const defaults = (await call('agents_defaults_get')) ?? {};
  await call('agents_defaults_save', { defaults: { ...defaults, defaultModel: modelId, defaultProviderId: providerId } });

  // 受管 Chrome：allow-cdp + 新 profile + 无头启动。
  await call('browser_use_set_policy', { policy: 'allow-cdp' });
  const profileInfo = await call('browser_use_profiles_create', { name: '右侧舱' });
  await call('browser_use_managed_launch', { profileId: profileInfo.id, headless: true });
  await until(async () => (await call('browser_use_backends')).status.managed.running === true, 30000, 'managed-running');
  check('受管 Chrome 已启动', (await call('browser_use_backends')).status.managed.running === true);

  // 从首页发送，走真实 UI 建立会话（侧栏与 ChatView 都会出现）。
  // 先填内容：空输入时发送键本来就禁用，不能作为「模型已就绪」的判断。
  const secondUrl = new URL('/second', fixtureUrl).href;
  const prompt = realModel
    ? `请用浏览器工具完成：1) navigate 打开 ${fixtureUrl} 并 snapshot 读取页面元素；2) 再 navigate 打开 ${secondUrl} 并 snapshot；3) 用一句话告诉我两个页面的标题。必须真实调用 ob_browser_use 两次 navigate，不要只描述步骤。`
    : '打开两个测试页并读取页面元素';
  await page.locator('.wb-composer__input').fill(prompt);
  await page.waitForFunction(() => {
    const send = document.querySelector('.wb-composer__send');
    return !!send && !send.disabled;
  }, undefined, { timeout: 30000 });
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.locator('.chatview').waitFor({ state: 'visible', timeout: 30000 });

  const sessions = await call('agent_list_sessions', { cwd: await realpath(cwd) });
  sessionId = Array.isArray(sessions) && sessions.length ? sessions[0].sessionId : undefined;
  check('会话已建立', !!sessionId, String(sessionId));

  // 等模型回合跑完（navigate + snapshot），期间自动放行权限卡。真实模型给更长的期限。
  await withPermissionAutoAllow(sessionId, async () => {
    await page.waitForFunction(() => !document.querySelector('.wb-composer__send--stop'), undefined, {
      timeout: realModel ? 180000 : 90000,
    });
  });

  const steps = await call('browser_use_history', { sessionId });
  check('宿主历史包含 navigate', steps.some((step) => step.command === 'navigate'), steps.map((s) => s.command).join(','));
  check('宿主历史包含 snapshot', steps.some((step) => step.command === 'snapshot'), steps.map((s) => s.command).join(','));
  check('历史只属于当前会话', steps.every((step) => step.sessionId === sessionId), JSON.stringify([...new Set(steps.map((s) => s.sessionId))]));
  const other = await call('browser_use_history', { sessionId: 'not-this-session' });
  check('按其它会话查询返回空（不串台）', Array.isArray(other) && other.length === 0, JSON.stringify(other));

  const mirror = await call('browser_use_mirror', { sessionId });
  check('镜像命令返回真实截图', mirror.available === true && String(mirror.image ?? '').startsWith('data:image/png;base64,'), mirror.available ? `${String(mirror.image).length} chars` : String(mirror.reason));
  check('镜像地址是本地 fixture', mirror.url === fixtureUrl || mirror.url === secondUrl, String(mirror.url));
  const mirrorTabs = Array.isArray(mirror.tabs) ? mirror.tabs : [];
  check('镜像按会话返回受控标签页列表', Array.isArray(mirror.tabs), JSON.stringify(mirror.tabs));
  if (realModel) {
    if (mirrorTabs.length < 2) console.log('REAL_MODEL_SINGLE_TAB', JSON.stringify(mirrorTabs));
  } else {
    check('同会话两个受控标签页', mirrorTabs.length === 2, JSON.stringify(mirrorTabs.map((tab) => tab.tabId)));
  }

  // 对标 Codex / Lumos：模型第一次用浏览器工具时，右侧舱应自动出现，无需用户先点按钮。
  const dock = page.getByRole('region', { name: '浏览器' });
  const autoOpened = await dock.waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false);
  check('模型使用浏览器后右侧舱自动打开', autoOpened);

  // 顶栏「浏览器」按钮仍可显式打开 / 聚焦。
  const browserBtn = page.getByRole('button', { name: '浏览器', exact: true }).first();
  await browserBtn.waitFor({ state: 'visible', timeout: 20000 });
  await browserBtn.click();
  await dock.waitFor({ state: 'visible', timeout: 20000 });
  check('右侧工作台打开浏览器标签', (await page.getByRole('tab', { name: '浏览器' }).getAttribute('aria-selected')) === 'true');
  await page.waitForTimeout(1200);
  if (!(await dock.locator('.dock__shot').count())) console.log('DOCK_DEBUG', (await dock.innerText()).slice(0, 500));
  await dock.locator('.dock__shot').waitFor({ state: 'visible', timeout: 30000 });
  check('舱内显示真实镜像', (await dock.locator('.dock__shot').count()) === 1);
  const address = await dock.getByRole('textbox', { name: '当前受控标签页地址' }).inputValue();
  check('地址只读且为本地 fixture', address === fixtureUrl || address === secondUrl, address);
  // 选中本会话的另一个标签页：镜像必须切到对应页面，而不是一直停在最新那个。
  if (mirrorTabs.length >= 2) {
    const tabButtons = dock.locator('.dock__tab');
    check('舱内显示受控标签切换', (await tabButtons.count()) === mirrorTabs.length, `${await tabButtons.count()}`);
    // tabs 最近接管在前：nth(0) 是第二个页面，最后一个是最早的页面。
    await tabButtons.nth(mirrorTabs.length - 1).click();
    await page.waitForFunction((url) => {
      const input = document.querySelector('.dock__address-input');
      return !!input && input.value === url;
    }, fixtureUrl, { timeout: 15000 });
    check('点击标签切换镜像', (await dock.getByRole('textbox', { name: '当前受控标签页地址' }).inputValue()) === fixtureUrl);
    await tabButtons.nth(0).click();
    await page.waitForFunction((url) => {
      const input = document.querySelector('.dock__address-input');
      return !!input && input.value === url;
    }, secondUrl, { timeout: 15000 });
  }
  const dockText = await dock.innerText();
  check('状态为受控中（不谎报扩展已连接）', dockText.includes('受控中') && !dockText.includes('扩展已连接'), dockText.slice(0, 80));
  check('时间线显示 navigate / snapshot', dockText.includes('navigate') && dockText.includes('snapshot'), dockText.slice(0, 160));
  await page.waitForTimeout(400);
  const shot = realModel ? 'release/bd1-browser-dock-real.png' : 'release/bd1-browser-dock.png';
  await page.screenshot({ path: shot });
  console.log('SHOT', shot);
} catch (error) {
  failures.push(`error: ${error instanceof Error ? error.message : String(error)}`);
  console.error('BD1_ERROR', error);
} finally {
  try { await call('browser_use_managed_stop', {}); } catch { /* ignore */ }
  await app.close().catch(() => undefined);
  fixture.close();
  modelServer?.close();
}

console.log('BD1_SHOTS_DONE');
console.log('BD1_FAILURES', failures.length, failures.join(' | '));
if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
process.exit(failures.length ? 1 : 0);
