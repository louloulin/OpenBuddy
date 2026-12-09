import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * BD-3 电脑舱与浏览器舱同构展示 实机验收 + 截图。
 *
 *   node apps/desktop/scripts/bd3-computer-dock-shots.mjs
 *   OPENBUDDY_REAL_MODEL=1 node apps/desktop/scripts/bd3-computer-dock-shots.mjs
 *
 * 真机 Electron + 隔离 userData + 真实本机 Chrome（受管后端）。
 * 断言：两个右侧舱共用同一套结构（状态胶囊 / 只读舞台 / 执行时间线 / 停止）；
 * 电脑舱不伪造截图，后端不可用时如实给出原因；启用开关真实持久化；
 * 浏览器舱仍显示真实镜像与时间线。不派发任何原生电脑操作（那需要用户当面确认）。
 */
const require = createRequire(import.meta.url);
const mainEntry = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'bd3-'));
const profile = join(temp, 'profile');
const cwd = join(profile, 'pi', 'inbox');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(cwd, { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });

const FIXTURE_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>电脑舱一致性测试页</title></head>
<body><h1>电脑舱一致性测试页</h1><p>右侧两个舱共用同一套结构</p></body></html>`;
const fixture = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(FIXTURE_HTML);
});
await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
const fixtureUrl = `http://127.0.0.1:${fixture.address().port}/`;

const realModel = process.env.OPENBUDDY_REAL_MODEL === '1' || process.env.OPENBUDDY_MAGPIE === '1';
const REAL_MODEL_ID = process.env.OPENBUDDY_MAGPIE_MODEL ?? 'mwx/group/deepseek-v4.1-flash-1017';
const REAL_BASE_URL = process.env.OPENBUDDY_MAGPIE_BASE_URL ?? 'http://127.0.0.1:3425/v1';

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (b && typeof b === 'object' && typeof b.text === 'string' ? b.text : '')).filter(Boolean).join('\n');
  return '';
}
function toolTexts(messages) {
  return (messages ?? []).filter((m) => m?.role === 'tool').map((m) => textOf(m.content)).filter(Boolean);
}
function parseTabId(texts) {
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
    console.error(`BD3_REAL_MODEL_UNAVAILABLE：无法连接 magpie 网关 ${REAL_BASE_URL}，请先启动 magpie.app`);
    process.exit(2);
  }
  const catalog = await probe.json().catch(() => ({}));
  if (!(catalog.data ?? []).some((model) => model?.id === REAL_MODEL_ID)) {
    console.error(`BD3_REAL_MODEL_MISSING：magpie 未列出 ${REAL_MODEL_ID}`);
    process.exit(2);
  }
  console.log('BD3_MODEL', REAL_MODEL_ID);
} else {
  modelServer = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    let data = {};
    try { data = JSON.parse(body); } catch { /* ignore */ }
    const texts = toolTexts(Array.isArray(data.messages) ? data.messages : []);
    const tabId = parseTabId(texts);
    callSeq += 1;
    let action = null;
    if (callSeq === 1) action = { command: 'navigate', url: fixtureUrl };
    else if (callSeq === 2) action = { command: 'snapshot', tabId };
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const chunk = (delta, finish = null) =>
      res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: 'assistant' });
    if (action) {
      chunk({ tool_calls: [{ index: 0, id: `call-${callSeq}`, type: 'function', function: { name: 'ob_browser_use', arguments: JSON.stringify(action) } }] });
      chunk({}, 'tool_calls');
    } else {
      chunk({ content: '页面已读取。' });
      chunk({}, 'stop');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise((r) => modelServer.listen(0, '127.0.0.1', r));
  modelPort = modelServer.address().port;
  console.log('BD3_MODEL fixture');
}

// OPENBUDDY_BD3_UNPACKAGED=1：以开发态启动，让宿主按仓内路径解析随包 agent-desktop，
// 用于验证「已安装组件 → 就绪 / 待授权」这条真实状态链（默认仍按打包态跑）。
const unpackaged = process.env.OPENBUDDY_BD3_UNPACKAGED === '1';
await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-bd3-shots', main: 'bootstrap.cjs' }));
await writeFile(join(harness, 'bootstrap.cjs'), `
const {app}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
${unpackaged ? '' : "Object.defineProperty(app,'isPackaged',{get:()=>true});"}
import(${JSON.stringify(pathToFileURL(mainEntry).href)}).catch(e=>{console.error(e);app.exit(1)});
`);

const app = await electron.launch({
  executablePath: require('electron'),
  args: [harness],
  env: {
    ...process.env,
    OPENBUDDY_SMOKE_TEST: '0',
    OPENBUDDY_DEFAULT_APPS: 'off',
    ...(unpackaged ? { OPENBUDDY_AGENT_DESKTOP_PATH: resolve('apps/desktop/resources/agent-desktop/agent-desktop') } : {}),
  },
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

const STRUCTURE = ['.dock__bar', '.dock__pill', '.dock__stage', '.dock__timeline', '.dock__stop'];
async function structureOf(region) {
  const out = {};
  for (const selector of STRUCTURE) out[selector] = await region.locator(selector).count();
  return out;
}

let sessionId;
try {
  await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
  await call('agent_init', { cwd: await realpath(cwd) });

  // 电脑操控：真实开关持久化（先于会话，避免 reloadSessions 打断当前任务）。
  const before = await call('computer_use_status');
  check('电脑操控状态命令可用', typeof before?.enabled === 'boolean', JSON.stringify(before).slice(0, 120));
  if (!before.enabled) await call('computer_use_set_enabled', { enabled: true });
  const afterEnable = await call('computer_use_status');
  check('电脑操控开关真实持久化', afterEnable.enabled === true, String(afterEnable.enabled));
  console.log('BD3_COMPUTER_AVAILABLE', JSON.stringify({ available: afterEnable.available, reason: afterEnable.reason ?? null, grants: afterEnable.grants?.length ?? 0 }));

  const providerId = realModel ? 'bd3-magpie' : 'bd3-fixture';
  const modelId = realModel ? REAL_MODEL_ID : 'fixture';
  await call('providers_save_provider', {
    provider: {
      id: providerId,
      providerKind: realModel ? 'magpie' : 'custom',
      label: realModel ? 'Magpie（真实模型）' : 'BD3 Fixture',
      baseUrl: realModel ? REAL_BASE_URL : `http://127.0.0.1:${modelPort}/v1`,
      apiBackend: 'chat_completions',
      authScheme: 'bearer',
      ...(realModel ? {} : { apiKey: 'bd3-fixture-key' }),
    },
  });
  await call('providers_save_model', { model: { modelId, providerId, displayName: realModel ? 'DeepSeek V4.1 Flash' : 'fixture' } });
  const defaults = (await call('agents_defaults_get')) ?? {};
  await call('agents_defaults_save', { defaults: { ...defaults, defaultModel: modelId, defaultProviderId: providerId } });

  await call('browser_use_set_policy', { policy: 'allow-cdp' });
  const profileInfo = await call('browser_use_profiles_create', { name: '电脑舱一致性' });
  await call('browser_use_managed_launch', { profileId: profileInfo.id, headless: true });
  await until(async () => (await call('browser_use_backends')).status.managed.running === true, 30000, 'managed-running');

  const prompt = realModel
    ? `请调用 ob_browser_use 打开 ${fixtureUrl} 并 snapshot 读取页面元素，然后用一句话告诉我页面标题。必须真实调用工具。`
    : '打开测试页并读取页面元素';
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

  // 自动放行浏览器工具的本机确认（电脑操控不派发，不会弹窗）。
  const resolved = new Set();
  const timer = setInterval(async () => {
    try {
      const pending = await call('permission_pending', { sessionId });
      for (const request of pending?.requests ?? []) {
        if (!request?.requestId || resolved.has(request.requestId)) continue;
        resolved.add(request.requestId);
        await call('agent_resolve_permission', { requestId: request.requestId, optionId: 'allow' }).catch(() => undefined);
      }
    } catch { /* ignore */ }
  }, 150);
  try {
    await page.waitForFunction(() => !document.querySelector('.wb-composer__send--stop'), undefined, { timeout: realModel ? 180000 : 90000 });
  } finally {
    clearInterval(timer);
  }

  // 打开电脑舱。
  const computerBtn = page.getByRole('button', { name: '电脑操控', exact: true }).first();
  await computerBtn.waitFor({ state: 'visible', timeout: 20000 });
  await computerBtn.click();
  const computerDock = page.getByRole('region', { name: '电脑', exact: true });
  await computerDock.waitFor({ state: 'visible', timeout: 20000 });
  check('工作台打开「电脑」标签', (await page.getByRole('tab', { name: '电脑' }).getAttribute('aria-selected')) === 'true');
  check('电脑按钮高亮仅当停在电脑标签', (await computerBtn.getAttribute('aria-pressed')) === 'true');
  await until(async () => (await computerDock.innerText()).includes('操作时间线'), 20000, 'computer-dock-ready');

  const computerStatus = await call('computer_use_status');
  const computerText = await computerDock.innerText();
  const expectedPill = computerStatus.enabled === false
    ? '已停用'
    : computerStatus.screenRecordingDenied
      ? '需要屏幕录制权限'
      : computerStatus.busy
        ? '运行中'
        : computerStatus.available && (computerStatus.grants?.length ?? 0) === 0
          ? '待授权应用'
          : computerStatus.available
            ? '就绪'
            : '不可用';
  check('电脑舱状态胶囊与宿主一致', computerText.includes(expectedPill), `${expectedPill} :: ${computerText.slice(0, 80)}`);
  check('电脑舱不伪造截图', (await computerDock.locator('img').count()) === 0);
  const computerHistory = await call('computer_use_history', { sessionId });
  check('电脑舱时间线与宿主会话一致', Array.isArray(computerHistory) && computerHistory.every((s) => s.sessionId === sessionId), `${Array.isArray(computerHistory) ? computerHistory.length : 'n/a'} 条`);
  const otherComputer = await call('computer_use_history', { sessionId: 'not-this-session' });
  check('电脑历史按会话隔离', Array.isArray(otherComputer) && otherComputer.length === 0, JSON.stringify(otherComputer));
  const computerStructure = await structureOf(computerDock);
  check('电脑舱具备完整同构结构', STRUCTURE.every((selector) => computerStructure[selector] === 1), JSON.stringify(computerStructure));

  // 打开浏览器舱，验证与电脑舱同构且仍有真实镜像。
  const browserBtn = page.getByRole('button', { name: '浏览器', exact: true }).first();
  await browserBtn.click();
  const browserDock = page.getByRole('region', { name: '浏览器', exact: true });
  await browserDock.waitFor({ state: 'visible', timeout: 20000 });
  await browserDock.locator('.dock__shot').waitFor({ state: 'visible', timeout: 30000 });
  const browserStructure = await structureOf(browserDock);
  check('两舱结构完全一致', STRUCTURE.every((selector) => browserStructure[selector] === 1), JSON.stringify(browserStructure));
  check('浏览器舱仍显示真实镜像', (await browserDock.locator('.dock__shot').count()) === 1);
  const browserText = await browserDock.innerText();
  check('浏览器舱时间线含 navigate / snapshot', browserText.includes('navigate') && browserText.includes('snapshot'), browserText.slice(0, 120));
  await page.screenshot({ path: realModel ? 'release/bd3-browser-dock-real.png' : 'release/bd3-browser-dock.png' });

  // 回到电脑舱截图（展示同构 + 诚实空态）。
  await page.getByRole('tab', { name: '电脑' }).click();
  await computerDock.waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(400);
  const shot = realModel ? 'release/bd3-computer-dock-real.png' : 'release/bd3-computer-dock.png';
  await page.screenshot({ path: shot });
  console.log('SHOT', shot);
} catch (error) {
  failures.push(`error: ${error instanceof Error ? error.message : String(error)}`);
  console.error('BD3_ERROR', error);
} finally {
  try { await call('browser_use_managed_stop', {}); } catch { /* ignore */ }
  await app.close().catch(() => undefined);
  fixture.close();
  modelServer?.close();
}

console.log('BD3_SHOTS_DONE');
console.log('BD3_FAILURES', failures.length, failures.join(' | '));
if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
process.exit(failures.length ? 1 : 0);
