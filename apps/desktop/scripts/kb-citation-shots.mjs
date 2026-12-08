import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

/**
 * 知识检索「引用回溯」实机验收 + 截图。
 *
 *   node apps/desktop/scripts/kb-citation-shots.mjs
 *
 * 真机 Electron + 隔离 profile + 真实 .md 库：
 *  1) 打开知识库工作区，检索「渠道库存」列出命中（含命中小节）；
 *  2) 点击命中 → 打开对应笔记，并滚动定位到命中标题、短暂高亮；
 *  3) 纯编辑视图下点击命中 → 自动切回分栏并完成同样的定位高亮；
 *  4) 截图搜索面板与命中高亮。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'kb-cite-'));
const profile = join(temp, 'profile');
const vault = join(temp, '我的研究库');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(join(vault, '研报', '贵州茅台'), { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });

await writeFile(join(vault, '渠道纪要.md'), `# 渠道纪要

## 库存

渠道库存降至 **1.5 个月**，批价企稳。见 [[研报/贵州茅台/2025年报]]。
`, 'utf8');
await writeFile(join(vault, '研报', '贵州茅台', '2025年报.md'), `---
ticker: 600519.SH
---

# 贵州茅台 2025 年报

## 业绩

营收同比 +12%，毛利率 91%。

## 渠道

经销商库存 1.5 个月，动销转正。参见 [[渠道纪要]]。
`, 'utf8');

await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-kb-citation-shots', main: 'bootstrap.cjs' }));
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

  await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
  await call('knowledge_library_set_root', { path: vault });

  const openKnowledge = async () => {
    await page.getByRole('button', { name: '更多' }).first().hover();
    const menu = page.getByRole('menu').first();
    await menu.waitFor({ state: 'visible', timeout: 10000 });
    await page.getByRole('menuitem', { name: '本地知识库', exact: true }).evaluate((el) => el.click());
  };
  await openKnowledge();
  await page.locator('.kbw__toolbar').waitFor({ state: 'visible', timeout: 20000 });

  // 1) 检索 → 命中列表带「命中小节」。
  const search = page.getByRole('searchbox', { name: '搜索库内笔记' });
  await search.fill('渠道库存');
  await page.locator('.kbw__search-hit').first().waitFor({ state: 'visible', timeout: 15000 });
  const hitCount = await page.locator('.kbw__search-hit').count();
  check('检索列出命中', hitCount > 0, String(hitCount));
  const headingChips = await page.locator('.kbw__search-hit-heading').allInnerTexts();
  check('命中行显示命中小节', headingChips.some((t) => t.trim().length > 0), JSON.stringify(headingChips));
  await page.screenshot({ path: 'release/kb-citation-search.png' });
  console.log('SHOT kb-citation-search');

  // 2) 点击「2025年报」的命中 → 打开笔记并高亮「渠道」小节。
  const hitButton = page.locator('.kbw__search-hit', { hasText: '贵州茅台 2025 年报' }).first();
  await hitButton.click();
  await page.waitForFunction(() => {
    const path = document.querySelector('.kbw__docbar-path')?.textContent ?? '';
    const flash = document.querySelector('.kbw__preview [data-heading].kbw__hit-flash');
    return path.includes('2025年报') && !!flash;
  }, undefined, { timeout: 15000 });
  // 等高亮过渡到位再截图（否则截到 transition 起始帧）。
  await page.waitForTimeout(350);
  await page.screenshot({ path: 'release/kb-citation.png' });
  console.log('SHOT kb-citation');
  const docbarPath = await page.locator('.kbw__docbar-path').innerText();
  check('命中打开对应笔记', docbarPath.includes('2025年报'), docbarPath);
  const flashedHeading = await page.locator('.kbw__preview [data-heading].kbw__hit-flash').first().getAttribute('data-heading');
  check('定位并高亮命中小节', flashedHeading === '渠道', String(flashedHeading));
  const searchClosed = await page.locator('.kbw__search-hit').count();
  check('点击后收起搜索面板', searchClosed === 0, String(searchClosed));

  // 3) 大纲点击 → 预览滚动并高亮对应标题（同一套定位高亮）。
  await page.waitForTimeout(2800); // 等上一步的高亮淡出，截图只保留当前定位。
  await page.locator('.kbw__heading', { hasText: '业绩' }).click();
  await page.waitForFunction(() => !!document.querySelector('.kbw__preview [data-heading="业绩"].kbw__hit-flash'), undefined, { timeout: 15000 });
  check('大纲点击定位并高亮标题', true, '业绩');
  await page.waitForTimeout(350);
  await page.screenshot({ path: 'release/kb-outline-jump.png' });
  console.log('SHOT kb-outline-jump');

  // 4) 纯编辑视图下点击命中：自动切回分栏，预览仍能定位高亮。
  await page.getByRole('button', { name: '编辑' }).click();
  await page.waitForTimeout(300);
  const editorOnly = await page.locator('.kbw__editor').count();
  check('已切到纯编辑视图', editorOnly === 1);
  await search.fill('动销');
  await page.locator('.kbw__search-hit').first().waitFor({ state: 'visible', timeout: 15000 });
  await page.locator('.kbw__search-hit', { hasText: '贵州茅台 2025 年报' }).first().click();
  await page.waitForFunction(() => !!document.querySelector('.kbw__preview [data-heading].kbw__hit-flash'), undefined, { timeout: 15000 });
  const hasEditor = await page.locator('.kbw__editor').count();
  const hasPreview = await page.locator('.kbw__preview').count();
  check('编辑视图命中后自动切回分栏', hasEditor === 1 && hasPreview === 1, `editor=${hasEditor} preview=${hasPreview}`);

  await app.close();
  console.log('KB_CITATION_DONE', await realpath('release'));
  console.log('KB_CITATION_FAILURES', fail.length, fail.join(' | '));
  if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
  process.exit(fail.length ? 1 : 0);
} catch (error) {
  console.error('KB_CITATION_ERROR', error);
  try { await app.close(); } catch { /* ignore */ }
  process.exit(1);
}
