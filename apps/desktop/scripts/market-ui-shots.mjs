import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

/**
 * 技能 / 插件市场 UI 截图（视觉核对用）。
 *
 *   node apps/desktop/scripts/market-ui-shots.mjs
 *
 * 真机 Electron + 隔离 profile：拍技能市场（精选/分类/安装筛选/计数/卡片）、
 * 「我安装的」、技能详情、插件市场。内置技能包用符号链接挂到 harness 下，
 * 让 app.getAppPath()/packages/services/builtin-skills 能解析到仓库内目录。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'openbuddy-market-shots-'));
const profile = join(temp, 'profile');
const harness = join(temp, 'bootstrap');
await mkdir(profile);
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });
await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-market-shots', main: 'bootstrap.cjs' }));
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
const call = (command, payload = {}) => page.evaluate(({ command, payload }) => window.openbuddy.invoke(command, payload), { command, payload });
await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });

// 打开 专家·技能·连接器
await page.getByRole('button', { name: /更多.*文件/ }).hover();
await page.getByRole('menuitem', { name: '专家·技能·连接器', exact: true }).click().catch(async () => {
  await page.getByRole('button', { name: '专家·技能·连接器', exact: true }).first().click();
});

// 技能 tab
await page.getByRole('tab', { name: '技能', exact: true }).click();
await page.locator('.um-page').first().waitFor({ timeout: 20000 });
await page.waitForTimeout(1200);
await page.screenshot({ path: 'release/market-skills.png' });
console.log('SHOT skills');

// 精选技能区块（滚到可见）
await page.evaluate(() => document.querySelector('.sk-featured')?.scrollIntoView({ block: 'start' }));
await page.waitForTimeout(400);
await page.screenshot({ path: 'release/market-skills-featured.png' });
console.log('SHOT skills-featured');

// 安装筛选 chip（未安装）
const installable = page.getByRole('button', { name: '未安装', exact: true });
if (await installable.count()) {
  await installable.first().click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'release/market-skills-installable.png' });
  console.log('SHOT skills-installable');
  await page.getByRole('button', { name: '全部技能', exact: true }).first().click().catch(() => {});
}

// 技能详情：点第一张卡片
const firstCard = page.locator('.sk-card').first();
if (await firstCard.count()) {
  await firstCard.click();
  await page.locator('.sk-detail').waitFor({ timeout: 15000 });
  await page.waitForTimeout(800);
  await page.screenshot({ path: 'release/market-skill-detail.png' });
  console.log('SHOT skill-detail');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
}

// 我安装的
await page.getByRole('button', { name: /我安装的/ }).click();
await page.waitForTimeout(1200);
await page.screenshot({ path: 'release/market-skills-installed.png' });
console.log('SHOT skills-installed');
const installedCount = await page.locator('.sk-inst-row').count();
console.log('INSTALLED_ROWS', installedCount);
// 回市场
await page.getByRole('button', { name: /技能市场/ }).click().catch(() => {});
await page.waitForTimeout(500);

// 插件 tab
await page.getByRole('tab', { name: '插件', exact: true }).click();
await page.waitForTimeout(1500);
await page.screenshot({ path: 'release/market-plugins.png' });
console.log('SHOT plugins');

// 插件 · 市场
await page.getByRole('tab', { name: '市场', exact: true }).click().catch(async () => {
  await page.getByRole('button', { name: '市场', exact: true }).first().click();
});
await page.waitForTimeout(1800);
await page.screenshot({ path: 'release/market-plugins-market.png' });
console.log('SHOT plugins-market');

// 连接器 tab（顺带）
await page.getByRole('tab', { name: '连接器', exact: true }).click().catch(() => {});
await page.waitForTimeout(1200);
await page.screenshot({ path: 'release/market-connectors.png' });
console.log('SHOT connectors');

await app.close();
console.log('MARKET_SHOTS_DONE', await realpath('release'));
if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
