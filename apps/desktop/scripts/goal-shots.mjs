import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';

/**
 * §5.4 #8 Muse 长期目标（Goal）实机验收 + 截图。
 *
 *   node apps/desktop/scripts/goal-shots.mjs
 *
 * 真机 Electron + 隔离 profile + 假模型：
 *  1) 建会话并发一轮，让「任务概览」入口出现；
 *  2) 概览里「＋ 设定长期目标」→ 输入目标 → 保存；
 *  3) 两条里程碑（回车添加）→ 勾选一条；
 *  4) 顶栏出现「目标 1/2」，进度条 50%；
 *  5) page.reload() 后目标仍在（证明存在会话元数据、非内存态）；
 *  6) 截图 release/goal-progress.png。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'goal-'));
const profile = join(temp, 'profile');
const cwd = join(profile, 'pi', 'inbox');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(cwd, { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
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

await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-goal-shots', main: 'bootstrap.cjs' }));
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
  await call('agent_init', { cwd: await realpath(cwd) });
  await call('providers_save_provider', {
    provider: {
      id: 'goal-fixture',
      providerKind: 'custom',
      label: 'Goal Fixture',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiBackend: 'chat_completions',
      authScheme: 'bearer',
      apiKey: 'goal-fixture-key',
    },
  });
  await call('providers_save_model', { model: { modelId: 'fixture', providerId: 'goal-fixture', displayName: 'fixture' } });

  const sessionId = await call('agent_new_session', { cwd: await realpath(cwd), modelId: 'fixture' });
  await call('agent_rename_session', { sessionId, title: '新能源研究任务' });
  // 发一轮让会话落盘、任务概览入口（hasTurns）出现。
  await page.locator('.wb-composer__input').fill('先帮我梳理研究框架');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.wb-composer__send--stop'), undefined, { timeout: 45000 });

  // 打开任务概览。
  const overviewBtn = page.locator('.task-overview__btn');
  await overviewBtn.waitFor({ state: 'visible', timeout: 20000 });
  await overviewBtn.click();
  const popover = page.locator('.task-overview__popover');
  await popover.waitFor({ state: 'visible', timeout: 20000 });

  // 1) 设定长期目标。
  const emptyGoal = popover.getByRole('button', { name: '＋ 设定长期目标' });
  await emptyGoal.waitFor({ state: 'visible', timeout: 10000 });
  await emptyGoal.click();
  const goalInput = popover.getByPlaceholder(/这个任务要持续推进/);
  await goalInput.fill('完成新能源行业深度研究');
  await goalInput.press('Enter');
  await popover.locator('.task-goal__text').waitFor({ state: 'visible', timeout: 10000 });
  const goalText = (await popover.locator('.task-goal__text').innerText()).trim();
  check('保存目标文本', goalText === '完成新能源行业深度研究', goalText);

  // 2) 添加两条里程碑。
  for (const milestone of ['收集数据', '完成初稿']) {
    const input = popover.getByPlaceholder('添加里程碑（回车）');
    await input.fill(milestone);
    await input.press('Enter');
    await popover.locator('.task-goal__milestone', { hasText: milestone }).waitFor({ state: 'visible', timeout: 10000 });
  }
  const milestoneCount = await popover.locator('.task-goal__milestone').count();
  check('两条里程碑已添加', milestoneCount === 2, String(milestoneCount));

  // 3) 勾选其中一条。
  await popover.getByRole('checkbox', { name: '收集数据' }).click();
  await page.waitForFunction(() => {
    const label = document.querySelector('.task-overview__label');
    return !!label && label.textContent.includes('目标 1/2');
  }, undefined, { timeout: 15000 });
  const buttonLabel = (await overviewBtn.locator('.task-overview__label').innerText()).trim();
  check('顶栏出现「目标 1/2」', buttonLabel.includes('目标 1/2'), buttonLabel);
  const fillWidth = await popover.locator('.plan-panel__progress-fill').first().evaluate((el) => el.style.width);
  check('进度条 50%', fillWidth === '50%', fillWidth);
  const checked = await popover.getByRole('checkbox', { name: '收集数据' }).isChecked();
  check('勾选状态保持', checked === true);

  await page.screenshot({ path: 'release/goal-progress.png' });
  console.log('SHOT goal-progress');

  // 4) 重载：目标存在会话元数据里，刷新后仍在。
  await page.reload();
  await waitComposer();
  // 重载后回到首页；目标挂在「真正承载这轮对话」的任务上（标题为首条消息）。
  const conv = page.locator('.sidebar__conv', { hasText: '先帮我梳理研究框架' }).first();
  await conv.waitFor({ state: 'visible', timeout: 20000 });
  await conv.click();
  await waitComposer();
  await page.waitForFunction(() => {
    const label = document.querySelector('.task-overview__label');
    return !!label && label.textContent.includes('目标 1/2');
  }, undefined, { timeout: 20000 }).catch(async () => {
    console.log('RELOAD_DEBUG', JSON.stringify(await page.evaluate(() => ({
      convs: [...document.querySelectorAll('.sidebar__conv')].map((e) => e.textContent),
      hasOverview: !!document.querySelector('.task-overview'),
      label: document.querySelector('.task-overview__label')?.textContent,
      body: document.body.innerText.slice(0, 400),
    }))));
    throw new Error('reload goal missing');
  });
  const afterReloadLabel = (await page.locator('.task-overview__label').innerText()).trim();
  check('重载后目标仍在（目标 1/2）', afterReloadLabel.includes('目标 1/2'), afterReloadLabel);
  await page.locator('.task-overview__btn').click();
  const reloadedText = (await page.locator('.task-goal__text').innerText()).trim();
  check('重载后目标文本一致', reloadedText === '完成新能源行业深度研究', reloadedText);

  await app.close();
  console.log('GOAL_DONE', await realpath('release'));
  console.log('GOAL_FAILURES', fail.length, fail.join(' | '));
  if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
  process.exit(fail.length ? 1 : 0);
} catch (error) {
  console.error('GOAL_ERROR', error);
  try { await app.close(); } catch { /* ignore */ }
  process.exit(1);
} finally {
  server.closeAllConnections?.();
  await new Promise((r) => server.close(() => r()));
}
