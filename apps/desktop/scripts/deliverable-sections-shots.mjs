import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';

/**
 * §5.4 #3 交付物五段式实机验收 + 截图。
 *
 *   node apps/desktop/scripts/deliverable-sections-shots.mjs
 *
 * 真机 Electron + 隔离 profile：建真实会话 → 往工作目录放一份 Markdown 交付物 →
 * 打开右侧栏「文件」→ 预览默认按「事实 / 假设 / 已执行 / 待批准 / 未解决」分段呈现。
 * 交付物故意缺「未解决」一段，界面必须显式标注「未提供」，而不是悄悄省略。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const temp = await mkdtemp(join(tmpdir(), 'deliverable-'));
const profile = join(temp, 'profile');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(harness, { recursive: true });
await mkdir('release', { recursive: true });

await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-deliverable-shots', main: 'bootstrap.cjs' }));
await writeFile(join(harness, 'bootstrap.cjs'), `
const {app}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
Object.defineProperty(app,'isPackaged',{get:()=>true});
import(${JSON.stringify(pathToFileURL(main).href)}).catch(e=>{console.error(e);app.exit(1)});
`);

const modelServer = createServer(async (req, res) => {
  for await (const _chunk of req) { /* drain */ }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const chunk = (delta, finish = null) =>
    res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'shared-model', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: 'assistant' });
  chunk({ content: '好的，交付物已经放在工作目录里了。' });
  chunk({}, 'stop');
  res.end('data: [DONE]\n\n');
});
await new Promise((r) => modelServer.listen(0, '127.0.0.1', r));
const modelPort = modelServer.address().port;
const fail = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
  if (!ok) fail.push(name);
};

const DELIVERABLE = `# 贵州茅台 2026Q3 交付物

## 事实
- 2026Q3 营收同比 +8.2%，来源：三季报。
- 直销渠道占比 46%。

## 假设
- 假设 2027 年出厂价不变。
- 假设渠道库存继续去化。

## 已执行
- 已拉取近 8 个季度报表并入库。
- 已完成同业毛利率对比。

## 待批准
- 待批准：把估值模型写入知识库。
`;

let app;
const pageErrors = [];
try {
  app = await electron.launch({
    executablePath: require('electron'),
    args: [harness],
    env: {
      ...process.env,
      OPENBUDDY_SMOKE_TEST: '0',
      OPENBUDDY_DEFAULT_APPS: 'off',
    },
    timeout: 30000,
  });
  const page = await app.firstWindow();
  page.on('pageerror', (e) => { pageErrors.push(String(e)); console.log('PAGEERROR', String(e).slice(0, 200)); });
  const call = (command, payload = {}) =>
    page.evaluate(({ command, payload }) => window.openbuddy.invoke(command, payload), { command, payload });

  await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });

  // 建真实会话（走 UI 发送，保证工作台绑定到当前会话）。
  await call('providers_save_provider', {
    provider: {
      id: 'fixture-d',
      providerKind: 'custom',
      label: 'Fixture D',
      baseUrl: `http://127.0.0.1:${modelPort}/v1`,
      apiBackend: 'chat_completions',
      authScheme: 'bearer',
      apiKey: 'local-fixture-only',
    },
  });
  await call('providers_save_model', { model: { providerId: 'fixture-d', modelId: 'shared-model', name: 'Shared fixture', reasoning: true, input: ['text', 'image'], contextWindow: 32000, maxTokens: 1024 } });
  await page.getByRole('button', { name: /^选择模型：/ }).click();
  await page.getByRole('searchbox', { name: '搜索模型或提供商' }).fill('Fixture D');
  await page.getByRole('group', { name: 'Fixture D', exact: true }).getByRole('option').click();
  await page.locator('.wb-composer__input').fill('hello');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.wb-composer__send--stop'), undefined, { timeout: 45000 });

  const init = await call('agent_init');
  const target = join(init.cwd, 'deliverable.md');
  await writeFile(target, DELIVERABLE, 'utf8');

  // 打开右侧栏 → 文件 → deliverable.md。
  const expand = page.getByRole('button', { name: '展开右侧栏' });
  if (await expand.isVisible().catch(() => false)) await expand.click();
  await page.getByRole('tab', { name: '文件' }).click();
  await page.getByText('deliverable.md', { exact: true }).first().click();
  await page.locator('.bench-deliverable').waitFor({ state: 'visible', timeout: 20000 });

  // 1) 默认就是分段视图，五段齐全按顺序展示。
  const region = page.getByRole('region', { name: /交付物分段 4\/5/ });
  check('默认按交付物分段呈现（4/5）', await region.isVisible(), await region.getAttribute('aria-label').catch(() => ''));
  for (const title of ['事实', '假设', '已执行', '待批准', '未解决']) {
    const part = region.getByRole('region', { name: title });
    check(`分段「${title}」存在`, (await part.count()) === 1, title);
  }
  const regionText = await region.innerText();
  check('正文渲染到对应段', regionText.includes('营收同比 +8.2%') && regionText.includes('估值模型'), regionText.slice(0, 160));
  check('缺失段显式标「未提供」', regionText.includes('未提供') && regionText.includes('这一节没有内容。'), regionText.slice(0, 200));
  check('分段覆盖提示可见', (await page.getByText('交付物分段 4/5').isVisible()), '4/5');
  await page.screenshot({ path: 'release/deliverable-sections.png' });
  console.log('SHOT deliverable-sections');

  // 2) 可以切回原文：出现完整 Markdown，不再是分段卡。
  await page.getByRole('tab', { name: '原文' }).click();
  await page.locator('.bench-doc').waitFor({ state: 'visible', timeout: 10000 });
  check('切回原文后显示完整 Markdown', (await page.locator('.bench-deliverable').count()) === 0, 'prose');
  await page.getByRole('tab', { name: '分段视图' }).click();
  await page.locator('.bench-deliverable').waitFor({ state: 'visible', timeout: 10000 });
  check('可再切回分段视图', (await page.locator('.bench-deliverable').count()) === 1, 'sections');

  await app.close();
  console.log('DELIVERABLE_SHOTS_DONE', await realpath('release'));
  console.log('DELIVERABLE_FAILURES', fail.length, fail.join(' | '));
  if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
  process.exit(fail.length ? 1 : 0);
} catch (error) {
  console.error('DELIVERABLE_ERROR', error);
  try { await app?.close(); } catch { /* ignore */ }
  process.exit(1);
} finally {
  modelServer.closeAllConnections?.();
  await new Promise((r) => modelServer.close(() => r()));
}
