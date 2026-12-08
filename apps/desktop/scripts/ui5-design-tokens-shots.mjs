import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

/**
 * UI-5 设计令牌实机验收 + 截图。
 *
 *   node apps/desktop/scripts/ui5-design-tokens-shots.mjs
 *
 * 验证：
 *  1) WB Motion 令牌与 --ob-* 别名在真实 Electron 里解析出值；
 *  2) 浅色 / 暗色切换后，同一组语义 token 都存在且颜色确实变化；
 *  3) 系统开启「减少动态效果」时，交互元素的 transition 时长降到近零；
 *  4) 截图：浅色 / 暗色同一页面对照。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'ui5-'));
const profile = join(temp, 'profile');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });
await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-ui5-shots', main: 'bootstrap.cjs' }));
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
const openActivity = async () => {
  await page.getByRole('button', { name: '更多' }).first().hover();
  const menu = page.getByRole('menu').first();
  await menu.waitFor({ state: 'visible', timeout: 10000 });
  await menu.getByRole('menuitem', { name: '浏览器活动' }).click();
  await page.getByRole('region', { name: '浏览器活动' }).waitFor({ state: 'visible', timeout: 20000 });
};
const readTokens = () =>
  page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    const names = [
      '--wb-motion-duration-fast',
      '--wb-motion-duration-base',
      '--wb-motion-easing-standard',
      '--ob-dur-fast',
      '--ob-ease',
      '--wb-color-text-primary',
      '--wb-bg-primary',
      '--wb-brand',
    ];
    return Object.fromEntries(names.map((name) => [name, cs.getPropertyValue(name).trim()]));
  });
const transitionDurationOf = (selector) =>
  page.evaluate((sel) => {
    const el = document.querySelector(sel);
    return el ? getComputedStyle(el).transitionDuration : '';
  }, selector);

await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
await openActivity();

// ---- 1. 轻色令牌 ----
const light = await readTokens();
check('WB Motion 令牌在真实环境解析', light['--wb-motion-duration-fast'] === '.12s' && light['--wb-motion-duration-base'] === '.2s', JSON.stringify(light));
check('旧 --ob-* 别名指向 WB Motion', light['--ob-dur-fast'] === '.12s' && light['--ob-ease'].startsWith('cubic-bezier'), JSON.stringify({ fast: light['--ob-dur-fast'], ease: light['--ob-ease'] }));
check('语义颜色令牌存在', !!light['--wb-color-text-primary'] && !!light['--wb-bg-primary'], JSON.stringify(light));
const normalDuration = await transitionDurationOf('.browser-activity__btn');
check('交互元素使用令牌时长', normalDuration !== '' && parseFloat(normalDuration) > 0.01, normalDuration);

await page.screenshot({ path: 'release/ui5-tokens-light.png' });
console.log('SHOT ui5-tokens-light');

// ---- 2. 减少动态效果 ----
await page.emulateMedia({ reducedMotion: 'reduce' });
await page.waitForTimeout(150);
const reducedDuration = await transitionDurationOf('.browser-activity__btn');
const reducedSeconds = (() => {
  const value = reducedDuration.trim();
  if (value.endsWith('ms')) return parseFloat(value) / 1000;
  return parseFloat(value);
})();
check('减少动态时过渡降到近零', reducedSeconds <= 0.001, `${normalDuration} -> ${reducedDuration}`);
await page.emulateMedia({ reducedMotion: 'no-preference' });

// ---- 3. 暗色：同一组令牌仍存在，颜色变化 ----
await page.evaluate(() => localStorage.setItem('openbuddy.theme', 'dark'));
await page.reload();
await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
await openActivity();
const dark = await readTokens();
check('暗色下同一组令牌都存在', Object.values(dark).every((value) => value !== ''), JSON.stringify(dark));
check('暗色下语义颜色确实变化', dark['--wb-color-text-primary'] !== light['--wb-color-text-primary'] || dark['--wb-bg-primary'] !== light['--wb-bg-primary'], JSON.stringify({ light: light['--wb-bg-primary'], dark: dark['--wb-bg-primary'] }));
check('暗色下运动令牌不变', dark['--wb-motion-duration-fast'] === light['--wb-motion-duration-fast'], dark['--wb-motion-duration-fast']);
await page.screenshot({ path: 'release/ui5-tokens-dark.png' });
console.log('SHOT ui5-tokens-dark');
await page.evaluate(() => localStorage.setItem('openbuddy.theme', 'light'));

await app.close();
console.log('UI5_SHOTS_DONE');
console.log('UI5_FAILURES', fail.length, fail.join(' | '));
process.exit(fail.length ? 1 : 0);
