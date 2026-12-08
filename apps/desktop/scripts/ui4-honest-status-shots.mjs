import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

/**
 * UI-4 诚实状态实机走查 + 截图。
 *
 *   node apps/desktop/scripts/ui4-honest-status-shots.mjs
 *
 * 验证：
 *  1) 宿主不能服务的入口（离线 / 缺命令）不出现在侧栏与「更多」菜单里，不显示假入口；
 *  2) 能力读取失败时入口自动消失、已打开的功能页给出真实原因（由单测覆盖文案分支）；
 *  3) 截图：更多菜单里只有真实可用入口。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'ui4-'));
const profile = join(temp, 'profile');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
const { symlink } = await import('node:fs/promises');
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });
await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-ui4-shots', main: 'bootstrap.cjs' }));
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
const fail = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
  if (!ok) fail.push(name);
};
await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });

// 侧栏不应出现已下线入口。
const navText = await page.locator('.wb-sidebar, .sidebar, [class*="sidebar"]').first().innerText();
check('侧栏没有下线的「助理」入口', !navText.includes('助理'), navText.slice(0, 120));

// 打开「更多」：只应看到真实可用入口。
await page.getByRole('button', { name: '更多' }).first().hover();
const menu = page.getByRole('menu').first();
await menu.waitFor({ state: 'visible', timeout: 10000 });
const menuText = await menu.innerText();
for (const hidden of ['云存储', '乐享知识库', '腾讯文档']) {
  check(`更多菜单不显示离线入口「${hidden}」`, !menuText.includes(hidden), menuText.replace(/\n/g, ' / '));
}
check('更多菜单保留真实可用入口', menuText.includes('用量统计') && menuText.includes('灵感'), menuText.replace(/\n/g, ' / '));
await page.screenshot({ path: 'release/ui4-more-menu.png' });
console.log('SHOT ui4-more-menu');

// 打开一个真实入口，确认不是占位页。
await menu.getByRole('menuitem', { name: '用量统计' }).click();
await page.waitForTimeout(800);
const mainText = await page.locator('.app__main').innerText();
check('可用入口打开真实面板', !mainText.includes('当前版本不提供这个功能'), mainText.slice(0, 120));
await page.screenshot({ path: 'release/ui4-real-panel.png' });
console.log('SHOT ui4-real-panel');

await app.close();
console.log('UI4_SHOTS_DONE');
console.log('UI4_FAILURES', fail.length, fail.join(' | '));
process.exit(fail.length ? 1 : 0);
