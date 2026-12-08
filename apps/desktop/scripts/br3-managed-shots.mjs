import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * BR-3 受管 Chrome 后端 / BR-5 执行后端 实机验收 + 截图。
 *
 *   node apps/desktop/scripts/br3-managed-shots.mjs
 *
 * 真机 Electron + 隔离 userData + 真实 Chrome + 假模型：
 *  1) 扩展未连接、策略 required：假模型调用 ob_browser_use act → 被拒绝并给出安装引导；
 *  2) 设置页（设备连接 → 执行后端）用 UI 新建两个受管 profile，校验各自 user-data-dir 隔离；
 *  3) UI 启动受管 Chrome（无头），真实进程命令行带该 profile 的 --user-data-dir；
 *  4) 策略切到 allow-cdp，假模型 navigate 本地 http fixture → snapshot 出引用 → act 点击 →
 *     再 snapshot 确认 DOM 变化 → screenshot 返回图片；镜像可用；
 *  5) 截图 release/br5-failclosed.png、br5-backends.png、br3-managed-browser.png；
 *  6) UI 停止后 Chrome 进程退出；再启动第二个 profile，命令行使用第二个 user-data-dir，停止后退出。
 *
 * 只读/操作都走真实通道：浏览器动作经引擎内置工具 + 假模型工具调用，设置页走 IPC。
 * 不依赖扩展：本脚本故意不启动 OpenBuddy 扩展，用来验证 fail-closed 与受管回退。
 */

const require = createRequire(import.meta.url);
const mainEntry = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'br3-'));
const profile = join(temp, 'profile');
// 桌面宿主预授权的工作区是 <userData>/pi/inbox；用它开真实会话，避免触发文件夹选择对话框。
const cwd = join(profile, 'pi', 'inbox');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(cwd, { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });

// ---------------------------------------------------------------------------
// 本地 HTTP fixture：一个按钮，点击后把 #status 改成「已点击」，标题也变化。
// ---------------------------------------------------------------------------
const FIXTURE_HTML = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>受管浏览器测试页</title></head>
<body>
  <h1>受管浏览器测试页</h1>
  <button id="go" type="button">点击我</button>
  <p id="status">未点击</p>
  <script>
    document.getElementById('go').addEventListener('click', function () {
      document.getElementById('status').textContent = '已点击';
      document.title = '受管浏览器测试页 - 已点击';
    });
  </script>
</body>
</html>`;
const fixture = createServer((req, res) => {
  if (req.url === '/' || req.url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(FIXTURE_HTML);
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});
await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
const fixtureUrl = `http://127.0.0.1:${fixture.address().port}/`;

// ---------------------------------------------------------------------------
// 假模型：根据对话里已有的 tool 结果决定下一次工具调用。
// required 模式：第一次就 act（扩展未连接 → 应被拒绝并给出安装引导）。
// managed 模式：navigate → snapshot → act(click) → snapshot(验证) → screenshot。
// ---------------------------------------------------------------------------
let mode = 'idle';
const requests = [];
let callSeq = 0;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((block) => (block && typeof block === 'object' && typeof block.text === 'string' ? block.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function toolTexts(messages) {
  return (messages ?? []).filter((m) => m?.role === 'tool').map((m) => textOf(m.content)).filter(Boolean);
}

function toolHasImage(messages) {
  for (const message of messages ?? []) {
    const content = message?.content;
    if (!Array.isArray(content)) {
      if (typeof content === 'string' && (content.includes('image_url') || content.includes('data:image/png;base64,'))) return true;
      continue;
    }
    for (const block of content) {
      if (!block) continue;
      if (block.type === 'image' || block.type === 'image_url' || block.type === 'input_image') return true;
      const text = typeof block.text === 'string' ? block.text : '';
      if (text.includes('image_url') || text.includes('data:image/png;base64,')) return true;
    }
  }
  return false;
}

function parseTabId(texts) {
  for (const text of texts) {
    const match = /标签页 id：(\d+)/.exec(text);
    if (match) return Number(match[1]);
  }
  return undefined;
}

function parseButtonRef(texts) {
  for (const text of texts) {
    const match = /\[(t\d+\.f\d+\.r\d+)\]\s+button\s+"点击我"/.exec(text);
    if (match) return match[1];
  }
  return undefined;
}

const modelServer = createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  let data = {};
  try { data = JSON.parse(body); } catch { /* ignore */ }
  requests.push({ mode, data });

  const messages = Array.isArray(data.messages) ? data.messages : [];
  const texts = toolTexts(messages);
  const last = texts.at(-1) ?? '';
  let action = null;

  if (mode === 'required') {
    // 扩展未连接时，act 不应真的到达浏览器；工具层应直接给出安装引导。
    if (texts.length === 0) action = { command: 'act', ref: 't1.f0.r1', action: 'click' };
  } else if (mode === 'managed') {
    // 用「已完成事实」推进，而不是看最后一条文本：act 后旧 ref 仍在历史里，
    // 之前按 last+ref 判断会导致反复点击、永远走不到验证与截图。
    const tabId = parseTabId(texts);
    const ref = parseButtonRef(texts);
    const acted = texts.some((text) => text.includes('click 执行完成'));
    const verified = texts.some((text) => text.includes('已点击'));
    if (tabId === undefined) action = { command: 'navigate', url: fixtureUrl };
    else if (!ref) action = { command: 'snapshot', tabId };
    else if (!acted) action = { command: 'act', ref, action: 'click' };
    else if (!verified) action = { command: 'snapshot', tabId };
    else if (!toolHasImage(messages)) action = { command: 'screenshot', tabId };
    else action = null;
    // 截图在部分 chat_completions 转换后不再以 image 块回灌模型，用「已拿到 5 条工具结果」
    // 作为确定性收尾：navigate/snapshot/act/snapshot/screenshot 各一条。
    if (texts.length >= 5) action = null;
    void last;
  }

  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const chunk = (delta, finish = null) =>
    res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: 'assistant' });
  if (action) {
    callSeq += 1;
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
    chunk({ content: '已完成。' });
    chunk({}, 'stop');
  }
  res.end('data: [DONE]\n\n');
});
await new Promise((r) => modelServer.listen(0, '127.0.0.1', r));
const modelPort = modelServer.address().port;

// ---------------------------------------------------------------------------
// Electron 启动（隔离 userData，假模型 provider + 真实模型入口隔离）
// ---------------------------------------------------------------------------
await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-br3-shots', main: 'bootstrap.cjs' }));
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

function chromeProcesses(dir) {
  try {
    const output = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
    return output
      .split('\n')
      .filter((line) => line.includes(`--user-data-dir=${dir}`))
      .map((line) => line.trim());
  } catch {
    return [];
  }
}

// 自动放行 alwaysConfirm 的权限卡（每个浏览器工具调用都会弹一次）。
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
    } catch {
      // 回合结束时权限表可能已经清空。
    }
  }, 150);
  try {
    return await run();
  } finally {
    clearInterval(timer);
  }
}

async function runModelTurn(sessionId, prompt) {
  await withPermissionAutoAllow(sessionId, () =>
    Promise.race([
      call('agent_send', { sessionId, text: prompt }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('agent_send timeout (120s)')), 120_000)),
    ]),
  );
}

async function openSettings(sectionLabel) {
  const before = new Set(app.windows());
  await page.getByRole('button', { name: '设置', exact: true }).first().click();
  let settingsPage = null;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    settingsPage = app.windows().find((w) => !before.has(w) && w.url().includes('#/settings'));
    if (settingsPage) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!settingsPage) {
    // 遮罩回退：设置在主窗口内。
    settingsPage = page;
  }
  await settingsPage.locator('.settings-modal').first().waitFor({ timeout: 20000 });
  if (sectionLabel) {
    await settingsPage.locator('.settings-modal nav').getByText(sectionLabel, { exact: true }).first().click();
  }
  const group = settingsPage.locator('section.setting-group-wrap').filter({ hasText: '执行后端' }).first();
  await group.waitFor({ timeout: 20000 });
  return { settingsPage, group, separate: settingsPage !== page };
}

async function closeSettings(windowInfo) {
  if (windowInfo.separate) {
    await windowInfo.settingsPage.close().catch(() => undefined);
    return;
  }
  await page.keyboard.press('Escape').catch(() => undefined);
}

/** 打开主窗口的「浏览器活动」面板。 */
async function openBrowserActivity() {
  await page.getByRole('button', { name: '更多' }).first().hover();
  const menu = page.getByRole('menu').first();
  await menu.waitFor({ state: 'visible', timeout: 10000 });
  await menu.getByRole('menuitem', { name: '浏览器活动' }).evaluate((el) => el.click());
  const region = page.getByRole('region', { name: '浏览器活动' });
  await region.waitFor({ state: 'visible', timeout: 20000 });
  return region;
}

let settings;
try {
  await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });

  // ---- 0) 假模型 provider ----
  await call('providers_save_provider', {
    provider: {
      id: 'br3-fixture',
      providerKind: 'custom',
      label: 'BR3 Fixture',
      baseUrl: `http://127.0.0.1:${modelPort}/v1`,
      apiBackend: 'chat_completions',
      authScheme: 'bearer',
      apiKey: 'br3-fixture-key',
    },
  });
  await call('providers_save_model', { model: { modelId: 'fixture', providerId: 'br3-fixture', displayName: 'fixture' } });
  await call('agent_init', { cwd });

  // ---- 1) required + 扩展未连接：act 被拒绝并给出安装引导 ----
  const requiredSession = await call('agent_new_session', { cwd, modelId: 'fixture' });
  const beforeRequired = requests.length;
  mode = 'required';
  await runModelTurn(requiredSession, '请点击页面上的第一个元素');
  const requiredTexts = requests
    .slice(beforeRequired)
    .flatMap(({ data }) => toolTexts(Array.isArray(data.messages) ? data.messages : []));
  const requiredRejected = requiredTexts.some((text) => text.includes('需要 Chrome 扩展') && text.includes('安装'));
  check('required 策略下扩展未连接时 act 被拒绝并给出安装引导', requiredRejected, requiredTexts.map((t) => t.slice(0, 60)).join(' | '));
  check('required 拒绝时没有创建受控标签页', (await call('browser_use_status')).leasedTabs === 0);

  // ---- 2) 设置页：创建两个受管 profile + 校验目录隔离 ----
  settings = await openSettings('设备连接');
  const { settingsPage, group } = settings;
  await group.getByLabel('档案名称').fill('工作');
  await group.getByRole('button', { name: '新建', exact: true }).click();
  await until(async () => (await call('browser_use_profiles_list')).length === 1, 15000, 'profile-1');
  await group.getByLabel('档案名称').fill('备用');
  await group.getByRole('button', { name: '新建', exact: true }).click();
  await until(async () => (await call('browser_use_profiles_list')).length === 2, 15000, 'profile-2');
  const profiles = await call('browser_use_profiles_list');
  const work = profiles.find((item) => item.label === '工作');
  const spare = profiles.find((item) => item.label === '备用');
  check('设置页创建了两个受管 profile', !!work && !!spare, JSON.stringify(profiles.map((p) => p.label)));

  const registryRaw = JSON.parse(await readFile(join(profile, 'browser-profiles.json'), 'utf8'));
  const registry = Array.isArray(registryRaw) ? registryRaw : registryRaw.profiles ?? [];
  const workDir = join(profile, 'browser-profiles', work.id);
  const spareDir = join(profile, 'browser-profiles', spare.id);
  check('两个 profile 的 user-data-dir 不同（隔离）', workDir !== spareDir && registry.length === 2, JSON.stringify({ workDir, spareDir }));
  check('注册表与目录按 id 一一对应', registry.some((p) => p.id === work.id) && registry.some((p) => p.id === spare.id));
  const dirStat = await import('node:fs/promises').then((fs) => fs.stat(workDir));
  check('profile 目录存在且仅本用户可访问（0700）', dirStat.isDirectory() && (dirStat.mode & 0o777) === 0o700, `mode=${(dirStat.mode & 0o777).toString(8)}`);

  // fail-closed 截图：默认 required、扩展未连接、受管未启动。
  await group.locator('.device-connections__policy.is-active').getByText('必需', { exact: false }).waitFor({ timeout: 10000 }).catch(() => undefined);
  await group.screenshot({ path: 'release/br5-failclosed.png' });
  console.log('SHOT br5-failclosed');

  // ---- 3) UI 选择「工作」并启动受管 Chrome（无头）----
  await group.getByLabel('受管 Chrome 档案').selectOption({ label: '工作' });
  await group.locator('.device-connections__checkbox input[type="checkbox"]').check();
  await group.getByRole('button', { name: '启动', exact: true }).click();
  await until(async () => (await call('browser_use_backends')).status.managed.running === true, 30000, 'managed-running');
  const launched = await call('browser_use_backends');
  check('受管 Chrome 启动后状态为运行中', launched.status.managed.running === true, JSON.stringify(launched.status.managed));
  check('运行的 profile 是设置页选中的「工作」', launched.status.managed.profileId === work.id, `${launched.status.managed.profileId} vs ${work.id}`);
  const workProcs = chromeProcesses(workDir);
  check('真实 Chrome 进程命令行使用「工作」的 user-data-dir', workProcs.length > 0, workProcs[0]?.slice(0, 160) ?? 'none');

  // ---- 4) 策略切到 allow-cdp（设置页 radio）----
  await group.getByRole('radio', { name: /^允许 CDP/ }).click();
  await until(async () => (await call('browser_use_backends')).policy === 'allow-cdp', 10000, 'policy-allow-cdp');
  check('设置页切换策略为 allow-cdp 并持久化', (await call('browser_use_backends')).policy === 'allow-cdp');

  // br5-backends 截图：allow-cdp + 受管运行中 + 两个 profile。
  await group.getByText('运行中', { exact: true }).first().waitFor({ timeout: 10000 }).catch(() => undefined);
  await group.screenshot({ path: 'release/br5-backends.png' });
  console.log('SHOT br5-backends');

  // ---- 5) allow-cdp：假模型走受管后端完成 navigate/snapshot/act/screenshot ----
  console.log('STEP 关闭设置页');
  await closeSettings(settings);
  settings = undefined;
  console.log('STEP 新建设置会话');
  const managedSession = await call('agent_new_session', { cwd, modelId: 'fixture' });
  console.log('STEP 会话就绪', managedSession);
  const beforeManaged = requests.length;
  mode = 'managed';
  console.log('STEP allow-cdp 模型回合开始');
  await runModelTurn(managedSession, '打开本地测试页，读取元素，点击按钮，再确认结果');
  console.log('STEP allow-cdp 模型回合结束', `requests=${requests.length - beforeManaged}`);
  const managedTexts = requests
    .slice(beforeManaged)
    .flatMap(({ data }) => toolTexts(Array.isArray(data.messages) ? data.messages : []));
  const sawNavigate = managedTexts.some((text) => text.includes('标签页 id：'));
  const sawSnapshot = managedTexts.some((text) => /\[t\d+\.f\d+\.r\d+\]\s+button\s+"点击我"/.test(text));
  const sawAct = managedTexts.some((text) => /click 执行完成/.test(text));
  const sawChanged = managedTexts.some((text) => text.includes('已点击'));
  check('allow-cdp：navigate 到本地 http fixture 得到标签页', sawNavigate, managedTexts[0]?.slice(0, 80));
  check('allow-cdp：snapshot 给出可点击引用', sawSnapshot);
  check('allow-cdp：act click 执行成功', sawAct);
  check('allow-cdp：点击后再次 snapshot 看到 DOM 变化（已点击）', sawChanged);

  const history = await call('browser_use_history');
  const managedSteps = (history ?? []).filter((step) => step.backend === 'managed');
  const stepNames = managedSteps.map((step) => `${step.command}:${step.action ?? ''}`);
  check('执行历史按 managed 后端记录 navigate/snapshot/act/screenshot',
    ['navigate', 'snapshot', 'act', 'screenshot'].every((command) => managedSteps.some((step) => step.command === command)),
    stepNames.join(','));
  check('act 历史带 action=click 且成功', managedSteps.some((step) => step.command === 'act' && step.action === 'click' && step.ok));
  check('screenshot 历史带真实图片', managedSteps.some((step) => step.command === 'screenshot' && typeof step.image === 'string' && step.image.startsWith('data:image/png')));

  const mirror = await call('browser_use_mirror');
  check('受管标签页镜像可用并返回 PNG data URL', mirror?.available === true && String(mirror?.image ?? '').startsWith('data:image/png'), mirror?.reason ?? mirror?.image?.slice(0, 30));

  // ---- 6) br3 截图：浏览器活动（实时镜像 + managed 时间线）----
  const activity = await openBrowserActivity();
  await activity.locator('img[alt="实时镜像"]').waitFor({ state: 'visible', timeout: 20000 });
  const activityText = await activity.innerText();
  check('活动页时间线出现受管步骤', activityText.includes('navigate') && activityText.includes('snapshot') && activityText.includes('act') && activityText.includes('screenshot'), activityText.slice(0, 160));
  await page.screenshot({ path: 'release/br3-managed-browser.png', fullPage: false });
  console.log('SHOT br3-managed-browser');

  // ---- 7) 停止：设置页点「停止」，Chrome 进程退出 ----
  settings = await openSettings('设备连接');
  await settings.group.getByRole('button', { name: '停止', exact: true }).click();
  await until(async () => (await call('browser_use_backends')).status.managed.running === false, 30000, 'managed-stopped');
  await until(() => chromeProcesses(workDir).length === 0, 8000, 'chrome-exited').catch(() => undefined);
  check('停止后受管 Chrome 状态为未运行', (await call('browser_use_backends')).status.managed.running === false);
  check('停止后「工作」profile 的 Chrome 进程退出', chromeProcesses(workDir).length === 0);

  // ---- 8) 第二个 profile 隔离：启动「备用」，命令行用第二个 user-data-dir，停止后退出 ----
  settings = settings ?? (await openSettings('设备连接'));
  await settings.group.getByLabel('受管 Chrome 档案').selectOption({ label: '备用' });
  await settings.group.getByRole('button', { name: '启动', exact: true }).click();
  await until(async () => (await call('browser_use_backends')).status.managed.running === true, 30000, 'spare-running');
  const spareLaunched = await call('browser_use_backends');
  check('第二个 profile 启动后运行的 profile 是「备用」', spareLaunched.status.managed.profileId === spare.id, `${spareLaunched.status.managed.profileId} vs ${spare.id}`);
  const spareProcs = chromeProcesses(spareDir);
  check('真实 Chrome 进程命令行使用「备用」的 user-data-dir', spareProcs.length > 0, spareProcs[0]?.slice(0, 160) ?? 'none');
  check('两次启动使用的 user-data-dir 不同', workProcs.length > 0 && spareProcs.length > 0 && workProcs[0] !== spareProcs[0]);
  await settings.group.getByRole('button', { name: '停止', exact: true }).click();
  await until(async () => (await call('browser_use_backends')).status.managed.running === false, 30000, 'spare-stopped');
  await until(() => chromeProcesses(spareDir).length === 0, 8000, 'spare-exit').catch(() => undefined);
  check('停止后「备用」profile 的 Chrome 进程退出', chromeProcesses(spareDir).length === 0);

  await closeSettings(settings);
  settings = undefined;

  await app.close();
  console.log('BR3_SHOTS_DONE', await realpath('release'));
  console.log('BR3_FAILURES', failures.length, failures.join(' | '));
  if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
  process.exit(failures.length ? 1 : 0);
} finally {
  if (settings) await closeSettings(settings).catch(() => undefined);
  try { await call('browser_use_managed_stop').catch(() => undefined); } catch { /* app may be gone */ }
  await app.close().catch(() => undefined);
  fixture.closeAllConnections?.();
  await new Promise((r) => fixture.close(() => r()));
  modelServer.closeAllConnections?.();
  await new Promise((r) => modelServer.close(() => r()));
}
