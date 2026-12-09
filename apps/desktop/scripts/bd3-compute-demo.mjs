import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * BD-3 电脑操控演示与验收：真实受管电脑操控 → 右侧「电脑」舱展示截图与时间线。
 *
 *   OPENBUDDY_REAL_MODEL=1 node apps/desktop/scripts/bd3-compute-demo.mjs
 *
 * 说明：演示脚本会在隔离 userData + 独立 Electron profile 里，把仓内 agent-desktop
 * 临时挂到 Electron 的 Resources 下，并**只在本脚本内**自动放行「允许本次」原生确认，
 * 以便无人值守跑通闭环；产品本体仍然每次派发前都会弹本机确认。
 * 目标应用用系统「计算器」，不读取任何隐私内容。
 */
const require = createRequire(import.meta.url);
const mainEntry = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const agentDesktopRoot = resolve('apps/desktop/resources/agent-desktop');
const electronResources = resolve(dirname(require('electron')), '..', 'Resources');
const temp = await mkdtemp(join(tmpdir(), 'bd3-demo-'));
const profile = join(temp, 'profile');
const cwd = join(profile, 'pi', 'inbox');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(cwd, { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });

const realModel = process.env.OPENBUDDY_REAL_MODEL === '1' || process.env.OPENBUDDY_MAGPIE === '1';
const REAL_MODEL_ID = process.env.OPENBUDDY_MAGPIE_MODEL ?? 'auto/deepseek-v4.1-flash';
const REAL_BASE_URL = process.env.OPENBUDDY_MAGPIE_BASE_URL ?? 'http://127.0.0.1:3425/v1';
// 默认目标用 macOS 计算器；启动后按 bundle id 解析真实本地化名称（中文系统是「计算器」，
// 英文系统是 "Calculator"），避免把英文名发给只认本地化名的 AX 接口。
const TARGET_BUNDLE = process.env.OPENBUDDY_BD3_BUNDLE ?? 'com.apple.calculator';
let TARGET_APP = process.env.OPENBUDDY_BD3_APP ?? 'Calculator';
let TARGET_NAME = process.env.OPENBUDDY_BD3_APP_NAME ?? '计算器';

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (b && typeof b === 'object' && typeof b.text === 'string' ? b.text : '')).filter(Boolean).join('\n');
  return '';
}
function toolTexts(messages) {
  return (messages ?? []).filter((m) => m?.role === 'tool').map((m) => textOf(m.content)).filter(Boolean);
}

let callSeq = 0;
let modelServer;
let modelPort;
if (realModel) {
  const probe = await fetch(`${REAL_BASE_URL}/models`).catch(() => null);
  if (!probe?.ok) {
    console.error(`BD3_DEMO_UNAVAILABLE：无法连接 magpie 网关 ${REAL_BASE_URL}，请先启动 magpie.app`);
    process.exit(2);
  }
  const catalog = await probe.json().catch(() => ({}));
  if (!(catalog.data ?? []).some((model) => model?.id === REAL_MODEL_ID)) {
    console.error(`BD3_DEMO_MISSING：magpie 未列出 ${REAL_MODEL_ID}`);
    process.exit(2);
  }
  console.log('BD3_DEMO_MODEL', REAL_MODEL_ID);
} else {
  modelServer = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    let data = {};
    try { data = JSON.parse(body); } catch { /* ignore */ }
    const texts = toolTexts(Array.isArray(data.messages) ? data.messages : []);
    callSeq += 1;
    // 固定演示序列：list-apps（无需系统授权，证明链路可用）→ snapshot → screenshot。
    let action = null;
    if (callSeq === 1) action = { command: 'list-apps', args: [] };
    else if (callSeq === 2) action = { command: 'snapshot', args: ['--app', TARGET_APP, '--compact'] };
    else if (callSeq === 3) action = { command: 'screenshot', args: ['--app', TARGET_APP] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const chunk = (delta, finish = null) =>
      res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: 'assistant' });
    if (action) {
      chunk({ tool_calls: [{ index: 0, id: `call-${callSeq}`, type: 'function', function: { name: 'ob_computer_use', arguments: JSON.stringify(action) } }] });
      chunk({}, 'tool_calls');
    } else {
      chunk({ content: `${TARGET_NAME} 已观察并截图。` });
      chunk({}, 'stop');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise((r) => modelServer.listen(0, '127.0.0.1', r));
  modelPort = modelServer.address().port;
  console.log('BD3_DEMO_MODEL fixture');
}

// 只在本脚本内：临时把随包组件挂到本机 Electron，并自动放行「允许本次」确认。
await rm(join(electronResources, 'agent-desktop'), { recursive: true, force: true }).catch(() => undefined);
await mkdir(join(electronResources, 'agent-desktop'), { recursive: true });
for (const file of ['agent-desktop', 'agent-desktop-macos-helper']) {
  await symlink(join(agentDesktopRoot, file), join(electronResources, 'agent-desktop', file));
}
await symlink(join(agentDesktopRoot, 'licenses'), join(electronResources, 'agent-desktop', 'licenses'));
console.log('BD3_DEMO_AUTO_APPROVE true（仅本脚本；产品本体仍每次确认）');

await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-bd3-demo', main: 'bootstrap.cjs' }));
await writeFile(join(harness, 'bootstrap.cjs'), `
const {app, dialog}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
Object.defineProperty(app,'isPackaged',{get:()=>true});
const original=dialog.showMessageBox.bind(dialog);
dialog.showMessageBox=async (...args)=>{
  const options=args.length>1?args[1]:args[0];
  if (typeof options?.title==='string' && options.title.includes('操控')) return { response: 1, checkboxChecked: false };
  return original(...args);
};
import(${JSON.stringify(pathToFileURL(mainEntry).href)}).catch(e=>{console.error(e);app.exit(1)});
`);

try { execFileSync('open', ['-a', TARGET_NAME === '计算器' ? 'Calculator' : TARGET_APP]); } catch { /* 已运行或不可用 */ }

const app = await electron.launch({
  executablePath: require('electron'),
  args: [harness],
  env: { ...process.env, OPENBUDDY_SMOKE_TEST: '0', OPENBUDDY_DEFAULT_APPS: 'off' },
  timeout: 30000,
});
const page = await app.firstWindow();
const mainProc = app.process();
const dumpMain = (chunk) => {
  const line = String(chunk).trim();
  if (line && /computer|computer-use|tool|error/i.test(line)) console.log('MAIN', line.slice(0, 400));
};
mainProc?.stdout?.on('data', dumpMain);
mainProc?.stderr?.on('data', dumpMain);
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

let sessionId;
try {
  await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
  await call('agent_init', { cwd: await realpath(cwd) });

  // 按 bundle id 解析本地化应用名：AX 接口只认系统显示名，英文 "Calculator" 在中文系统上匹配不到。
  const installed = await call('computer_use_list_apps').catch(() => []);
  const resolvedTarget = Array.isArray(installed)
    ? installed.find((app) => app?.bundleId === TARGET_BUNDLE && app?.running) ?? installed.find((app) => app?.bundleId === TARGET_BUNDLE)
    : undefined;
  if (resolvedTarget?.name) {
    TARGET_APP = resolvedTarget.name;
    TARGET_NAME = resolvedTarget.name;
  }
  console.log('BD3_DEMO_TARGET', `${TARGET_APP} (${TARGET_BUNDLE})`);

  const initial = await call('computer_use_status');
  check('电脑后端可用（随包组件已解析）', initial.available === true, JSON.stringify(initial).slice(0, 160));
  if (!initial.enabled) await call('computer_use_set_enabled', { enabled: true });
  await call('computer_use_set_grant', { app: TARGET_APP, granted: true });
  const ready = await call('computer_use_status');
  check('目标应用已授权', (ready.grants ?? []).some((g) => g.toLowerCase() === TARGET_APP.toLowerCase()), JSON.stringify(ready.grants));

  const providerId = realModel ? 'bd3-demo-magpie' : 'bd3-demo-fixture';
  const modelId = realModel ? REAL_MODEL_ID : 'fixture';
  await call('providers_save_provider', {
    provider: {
      id: providerId,
      providerKind: realModel ? 'magpie' : 'custom',
      label: realModel ? 'Magpie（真实模型）' : 'BD3 Demo',
      baseUrl: realModel ? REAL_BASE_URL : `http://127.0.0.1:${modelPort}/v1`,
      apiBackend: 'chat_completions',
      authScheme: 'bearer',
      ...(realModel ? {} : { apiKey: 'bd3-demo-key' }),
    },
  });
  await call('providers_save_model', { model: { modelId, providerId, displayName: realModel ? 'DeepSeek V4.1 Flash' : 'fixture' } });
  const defaults = (await call('agents_defaults_get')) ?? {};
  await call('agents_defaults_save', { defaults: { ...defaults, defaultModel: modelId, defaultProviderId: providerId } });

  const prompt = realModel
    ? `请调用 ob_computer_use 三次：1) {"command":"list-apps"}（不需要系统授权，列出运行中的应用）；2) {"command":"snapshot","args":["--app","${TARGET_APP}","--compact"]}（读取 ${TARGET_NAME} 的无障碍树）；3) {"command":"screenshot","args":["--app","${TARGET_APP}"]}（截取 ${TARGET_NAME}）。调用后用一句话总结你看到什么、哪一步失败。必须真实调用工具，不要只描述。`
    : `观察并截图 ${TARGET_NAME}`;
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
  if (sessionId) {
    const tools = await call('agent_session_tools', { sessionId }).catch(() => []);
    check('会话已注册 ob_computer_use', Array.isArray(tools) && tools.includes('ob_computer_use'), Array.isArray(tools) ? `${tools.length} 个工具` : 'n/a');
  }

  // 工具级确认（alwaysConfirm）由权限接口放行；原生确认由本脚本的 dialog 补丁放行。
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

  const steps = await call('computer_use_history', { sessionId });
  if (!Array.isArray(steps) || steps.length === 0) {
    const transcript = await page.locator('.chatview').innerText().catch(() => '');
    console.log('BD3_DEMO_TRANSCRIPT', transcript.slice(-600).replace(/\n+/g, ' | '));
    const rawErr = page.getByText('查看原始错误').first();
    if (await rawErr.count()) {
      await rawErr.click().catch(() => undefined);
      await page.waitForTimeout(500);
      const detail = await page.locator('body').innerText().catch(() => '');
      console.log('BD3_DEMO_RAWERR', detail.slice(-1400).replace(/\n+/g, ' | '));
      const block = await page.getByText('本轮执行出错').first().locator('xpath=ancestor::*[3]').first().innerHTML().catch(() => '');
      console.log('BD3_DEMO_ERRBLOCK', block.slice(0, 1600));
      const copy = page.getByRole('button', { name: '复制' }).last();
      if (await copy.count()) {
        await copy.click().catch(() => undefined);
        await page.waitForTimeout(300);
        try { console.log('BD3_DEMO_ERRTEXT', execFileSync('pbpaste', { encoding: 'utf8' }).slice(0, 1200)); } catch { /* ignore */ }
      }
    }
  }
  check('电脑历史记录了真实动作', Array.isArray(steps) && steps.length >= 1, `${Array.isArray(steps) ? steps.length : 'n/a'} 条`);
  check('历史只属于当前会话', (steps ?? []).every((s) => s.sessionId === sessionId), JSON.stringify([...new Set((steps ?? []).map((s) => s.sessionId))]));
  const commands = (steps ?? []).map((s) => s.command);
  const expectedCommand = realModel ? 'list-apps' : 'snapshot';
  check(`包含 ${expectedCommand}`, commands.includes(expectedCommand), commands.join(','));
  check('至少一步真实成功（链路可用）', (steps ?? []).some((s) => s.ok), `${(steps ?? []).filter((s) => s.ok).length} 成功 / ${(steps ?? []).length} 步`);
  check('snapshot 真实成功（无障碍树可读）', (steps ?? []).some((s) => s.command === 'snapshot' && s.ok), commands.join(','));
  const shotStep = (steps ?? []).find((s) => s.command === 'screenshot');
  check('截图步骤要么带图像、要么明确省略、要么有真实失败原因', !!shotStep && (!!shotStep.image || shotStep.imageOmitted === true || (shotStep.ok === false && !!shotStep.error)), shotStep ? `ok=${shotStep.ok} image=${!!shotStep.image} omitted=${shotStep.imageOmitted === true} error=${shotStep.error ?? ''}` : 'missing');

  // 打开电脑舱并核对展示。舱可能已被自动打开并在轮询间隙：等它真正拉到时间线再断言。
  const computerBtn = page.getByRole('button', { name: '电脑操控', exact: true }).first();
  await computerBtn.click();
  const dock = page.getByRole('region', { name: '电脑', exact: true });
  await dock.waitFor({ state: 'visible', timeout: 20000 });
  await until(async () => (await dock.innerText()).includes('操作时间线'), 20000, 'dock-ready');
  const stepRows = dock.locator('.dock__step');
  await until(async () => (await stepRows.count()) > 0, 20000, 'dock-timeline');
  const dockText = await dock.innerText();
  check(`电脑舱时间线显示 ${expectedCommand}`, dockText.includes(expectedCommand), dockText.slice(0, 200));
  check('电脑舱时间线显示宿主记录的全部步骤', (await stepRows.count()) === (steps ?? []).length, `${await stepRows.count()} 行 / ${(steps ?? []).length} 步`);
  if (!realModel) check('电脑舱时间线显示已成功的 list-apps', dockText.includes('list-apps'), dockText.slice(0, 200));
  const omitted = dockText.includes('截图已省略') || dockText.includes('未附带图像');
  check('电脑舱显示最近一次截图、省略说明或真实失败标记', (await dock.locator('.dock__shot').count()) === 1 || omitted || dockText.includes('失败'), `${await dock.locator('.dock__shot').count()} 张`);
  const address = dockText.includes('最近一次截图 ·');
  check('截图标注目标应用与只读', realModel || address || omitted || dockText.includes('失败'), dockText.slice(0, 120));
  await page.waitForTimeout(400);
  const shot = realModel ? 'release/bd3-compute-demo-real.png' : 'release/bd3-compute-demo.png';
  await page.screenshot({ path: shot });
  console.log('SHOT', shot);
} catch (error) {
  failures.push(`error: ${error instanceof Error ? error.message : String(error)}`);
  console.error('BD3_DEMO_ERROR', error);
} finally {
  // 原生会话可能让窗口迟迟不退出：给关闭设上限，保证脚本能收尾并清理临时挂载。
  await Promise.race([app.close().catch(() => undefined), new Promise((r) => setTimeout(r, 5000))]);
  modelServer?.close();
  await rm(join(electronResources, 'agent-desktop'), { recursive: true, force: true }).catch(() => undefined);
}

console.log('BD3_DEMO_DONE');
console.log('BD3_DEMO_FAILURES', failures.length, failures.join(' | '));
if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
process.exit(failures.length ? 1 : 0);
