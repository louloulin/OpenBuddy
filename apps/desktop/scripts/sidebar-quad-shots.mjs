import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';

/**
 * §5.4 #6 WorkBuddy 侧栏四件套实机验收 + 截图。
 *
 *   node apps/desktop/scripts/sidebar-quad-shots.mjs
 *
 * 真机 Electron + 隔离 profile + 假模型：
 *  1) 侧栏出现场景标签页（日常办公 / 代码开发 / 设计创意），点击切换并回首页；
 *  2) 建两个会话；用行内「置顶」按钮置顶其中一个 → 侧栏出现「置顶」分组；
 *  3) 侧栏同时具备「最近」与「空间」分组（含一个真实工作目录节点）；
 *  4) 发送「帮我写周报」命中内置技能 → 技能推荐栏出现；
 *  5) 截图四件套同屏。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'sidebar-quad-'));
const profile = join(temp, 'profile');
const cwd = join(profile, 'pi', 'inbox');
const researchDir = join(profile, 'research-space');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(cwd, { recursive: true });
await mkdir(researchDir, { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
// 预授权研究空间目录（等价于用户用原生对话框选过文件夹），让「空间」分组有真实节点。
await writeFile(join(profile, 'workspace-grants.json'), JSON.stringify([await realpath(researchDir)]), { mode: 0o600 });
await mkdir('release', { recursive: true });

const server = createServer(async (req, res) => {
  for await (const _chunk of req) { /* drain */ }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const chunk = (delta, finish = null) =>
    res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: 'assistant' });
  chunk({ content: '好的。' });
  chunk({}, 'stop');
  res.end('data: [DONE]\n\n');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-sidebar-quad-shots', main: 'bootstrap.cjs' }));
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
  const waitComposer = () => page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });

  await waitComposer();
  await call('agent_init', { cwd });
  await call('providers_save_provider', {
    provider: {
      id: 'quad-fixture',
      providerKind: 'custom',
      label: 'Quad Fixture',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiBackend: 'chat_completions',
      authScheme: 'bearer',
      apiKey: 'ui3-fixture-key',
    },
  });
  await call('providers_save_model', { model: { modelId: 'fixture', providerId: 'quad-fixture', displayName: 'fixture' } });

  // 先落盘会话（含一个工作目录会话，让「空间」分组有真实节点），再重载让侧栏从磁盘拉取完整列表。
  const createSession = async (title, sessionCwd) => {
    const id = await call('agent_new_session', { cwd: sessionCwd, modelId: 'fixture' });
    await call('agent_rename_session', { sessionId: id, title });
    return id;
  };
  await createSession('置顶的投研任务', cwd);
  await createSession('普通任务', cwd);
  const researchId = await createSession('研究空间会话', researchDir);
  // 会话文件在首轮对话时才落盘；先发一条，空间分组才能在重载后从磁盘看到该工作目录。
  await call('agent_send', { sessionId: researchId, text: '整理一下研究资料' }).catch(() => {});
  // engine.all() 有 1.5s 列表缓存；等它过期，重载后才能看到刚落盘的空间会话。
  await new Promise((r) => setTimeout(r, 1800));
  await page.reload();
  await waitComposer();
  const sidebar = page.locator('.sidebar');
  await sidebar.waitFor({ state: 'visible', timeout: 20000 });

  // 1) 场景标签页存在且可切换（限定侧栏，避免与首页场景 tab 冲突）。
  const scenes = page.locator('.sidebar__scenes');
  await scenes.waitFor({ state: 'visible', timeout: 20000 });
  const sceneLabels = await scenes.getByRole('tab').allInnerTexts();
  check('侧栏场景标签页（三场景）', sceneLabels.length === 3 && sceneLabels[0].includes('日常办公'), JSON.stringify(sceneLabels));
  await scenes.getByRole('tab', { name: /代码开发/ }).click();
  const selected = await scenes.getByRole('tab', { name: /代码开发/ }).getAttribute('aria-selected');
  check('点击场景切换并高亮', selected === 'true', String(selected));

  // 2) 打开普通任务并发送消息：命中「周报」关键词 → 技能推荐栏出现。
  await page.locator('.sidebar__conv', { hasText: '普通任务' }).first().click();
  await waitComposer();
  await page.locator('.wb-composer__input').fill('帮我写周报');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.wb-composer__send--stop'), undefined, { timeout: 45000 });
  const rec = page.locator('[aria-label="推荐技能"]');
  let recOk = false, recText = '';
  try {
    await rec.first().waitFor({ state: 'visible', timeout: 15000 });
    recText = (await rec.first().innerText()).replace(/\s+/g, ' ').trim();
    recOk = recText.length > 0;
  } catch {
    console.log('REC_DEBUG', JSON.stringify(await page.evaluate(() => ({
      hasRec: !!document.querySelector('[aria-label="推荐技能"]'),
      dismissed: localStorage.getItem('openbuddy.skillSuggestDismissed'),
      chips: [...document.querySelectorAll('.pd-composer__chip')].map((e) => e.textContent),
    }))));
  }
  check('技能推荐栏命中「周报」关键词后显示', recOk, recText.slice(0, 120));

  // 3) 行内「置顶」按钮置顶会话（真实 UI 路径）→ 「置顶」分组出现。
  const pinnedRow = page.locator('.sidebar__conv', { hasText: '置顶的投研任务' }).first();
  await pinnedRow.hover();
  await pinnedRow.locator('[aria-label="置顶"]').click();
  const pinnedSection = page.locator('.sidebar__pinned-section');
  await pinnedSection.waitFor({ state: 'visible', timeout: 20000 });
  const pinnedText = (await pinnedSection.innerText()).replace(/\s+/g, ' ').trim();
  check('置顶分组出现且含置顶任务', pinnedText.includes('置顶') && pinnedText.includes('置顶的投研任务'), pinnedText.slice(0, 120));
  check('置顶任务不再重复出现在最近列表', await page.locator('.sidebar__conv', { hasText: '置顶的投研任务' }).count() === 1);

  // 4) 最近 + 空间分组（空间含真实工作目录节点）。
  const sidebarText = (await sidebar.innerText()).replace(/\s+/g, ' ');
  check('存在「最近」分组', sidebarText.includes('最近'), sidebarText.slice(0, 160));
  check('存在「空间」分组（含研究空间节点）', sidebarText.includes('空间') && sidebarText.includes(basename(researchDir)), sidebarText.slice(0, 200));

  // 5) 四件套同屏截图。
  await page.screenshot({ path: 'release/sidebar-quad.png' });
  console.log('SHOT sidebar-quad');

  await app.close();
  console.log('SIDEBAR_QUAD_DONE', await realpath('release'));
  console.log('SIDEBAR_QUAD_FAILURES', fail.length, fail.join(' | '));
  if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
  process.exit(fail.length ? 1 : 0);
} catch (error) {
  console.error('SIDEBAR_QUAD_ERROR', error);
  try { await app.close(); } catch { /* ignore */ }
  process.exit(1);
} finally {
  server.closeAllConnections?.();
  await new Promise((r) => server.close(() => r()));
}
