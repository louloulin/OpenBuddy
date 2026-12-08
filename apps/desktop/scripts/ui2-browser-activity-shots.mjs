import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

/**
 * UI-2 浏览器活动时间线实机验收 + 截图。
 *
 *   node apps/desktop/scripts/ui2-browser-activity-shots.mjs
 *
 * 验证：
 *  1) 「更多 → 浏览器活动」入口存在（宿主提供 browser_use_status / browser_use_history）；
 *  2) 没有扩展连接时，页面如实说明「扩展未连接」，不显示示例数据；
 *  3) 宿主命令返回真实空历史（不是前端伪造）；
 *  4) 截图：活动页与「更多」菜单。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'ui2-'));
const profile = join(temp, 'profile');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });
await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-ui2-shots', main: 'bootstrap.cjs' }));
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
const call = (command, payload = {}) =>
  page.evaluate(({ command, payload }) => window.openbuddy.invoke(command, payload), { command, payload });
const fail = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
  if (!ok) fail.push(name);
};
await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });

// 宿主命令真实存在，历史为空。
const status = await call('browser_use_status');
const history = await call('browser_use_history');
check('宿主提供 browser_use_history', Array.isArray(history), JSON.stringify(history));
check('未连接扩展时历史为空（不伪造）', history.length === 0 && status.connected === false, JSON.stringify(status));

// 更多 → 浏览器活动。
await page.getByRole('button', { name: '更多' }).first().hover();
const menu = page.getByRole('menu').first();
await menu.waitFor({ state: 'visible', timeout: 10000 });
check('「更多」里有浏览器活动入口', (await menu.getByRole('menuitem', { name: '浏览器活动' }).count()) === 1);
await page.screenshot({ path: 'release/ui2-more-menu.png' });
console.log('SHOT ui2-more-menu');
await menu.getByRole('menuitem', { name: '浏览器活动' }).click();

const panel = page.getByRole('region', { name: '浏览器活动' });
await panel.waitFor({ state: 'visible', timeout: 20000 });
check('活动页标题可见', (await panel.getByRole('heading', { name: '浏览器活动' }).count()) === 1);
await panel.getByRole('heading', { name: '浏览器扩展未连接' }).waitFor({ state: 'visible', timeout: 10000 });
check('如实显示扩展未连接', (await panel.getByRole('heading', { name: '浏览器扩展未连接' }).count()) === 1);
check('给出下一步引导', (await panel.getByText(/设置 → 设备连接/).count()) === 1);
check('统计条为 0，不造示例步骤', (await panel.locator('.browser-activity__stat-value').allInnerTexts()).join(',') === '0,0,0');
check(
  '不显示示例页面 / 假历史',
  !(await panel.innerText()).includes('example.com'),
);

// ---- UI-1 实时镜像：没有受控标签页时如实说明，不返回假图 ----
const mirror = await call('browser_use_mirror');
check('镜像命令返回真实原因', mirror.available === false && /未连接|没有受控标签页/.test(mirror.reason ?? ''), JSON.stringify(mirror));
check('镜像区显示原因', (await panel.getByText(mirror.reason, { exact: false }).count()) >= 1, mirror.reason);
check('没有假地址栏', (await panel.getByRole('textbox', { name: '当前受控标签页地址' }).count()) === 0);
await page.screenshot({ path: 'release/ui1-browser-mirror.png' });
console.log('SHOT ui1-browser-mirror');

await page.screenshot({ path: 'release/ui2-browser-activity.png' });
console.log('SHOT ui2-browser-activity');

await app.close();
console.log('UI2_SHOTS_DONE');
console.log('UI2_FAILURES', fail.length, fail.join(' | '));
if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
process.exit(fail.length ? 1 : 0);
