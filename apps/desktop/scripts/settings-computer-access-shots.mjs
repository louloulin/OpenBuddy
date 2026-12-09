import { _electron as electron } from 'playwright-core';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * 设置页 · 电脑操控授权行实机截图（20261209）。
 *
 * 在缺少 agent-desktop 的开发布局下打开「设置 → 设备连接」，确认：
 *  - 「电脑操控」行如实说明缺件与 `需要系统权限` 徽标；
 *  - 「系统权限」行给出缺件原因，「打开授权向导」按钮禁用；
 *  - 截图 release/settings-computer-access.png。
 */
const require = createRequire(import.meta.url);
const main = resolve('dist-electron/main.js');
// macOS 的 Unix socket 路径上限约 104 字节；短前缀避免与 profile 子路径叠加越界。
const temp = mkdtempSync(join('/tmp', 'ob-sa-'));
const profile = join(temp, 'profile');
const harness = join(temp, 'bootstrap');
mkdirSync(profile, { recursive: true });
mkdirSync(harness, { recursive: true });
await mkdir('release', { recursive: true });
writeFileSync(join(harness, 'package.json'), JSON.stringify({ name: 'settings-access', main: 'bootstrap.cjs' }));
writeFileSync(join(harness, 'bootstrap.cjs'), `
const {app}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
Object.defineProperty(app,'isPackaged',{get:()=>true});
import(${JSON.stringify(pathToFileURL(main).href)}).catch(e=>{console.error(e);app.exit(1)});
`);

const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
  if (!ok) failures.push(name);
};

const app = await electron.launch({
  executablePath: require('electron'),
  args: [harness],
  env: { ...process.env, OPENBUDDY_SMOKE_TEST: '0', OPENBUDDY_DEFAULT_APPS: 'off' },
  timeout: 60000,
});
try {
  const page = await app.firstWindow({ timeout: 120000 });
  await page.waitForSelector('#root > *', { timeout: 60000 });
  const call = (command, payload = {}) => page.evaluate(([name, input]) => window.openbuddy.invoke(name, input), [command, payload]);
  // 先启用电脑操控，让「系统权限 / 授权应用」两行出现。
  await call('computer_use_set_enabled', { enabled: true });

  // 打开设置并切到「设备连接」（设置可能在新窗口打开，按 URL 识别）。
  const before = new Set(app.windows());
  await page.getByRole('button', { name: '设置', exact: true }).first().click();
  let settingsPage = null;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    settingsPage = app.windows().find((w) => !before.has(w) && w.url().includes('#/settings')) ?? null;
    if (settingsPage) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  settingsPage ??= page;
  const settings = settingsPage.locator('.settings-modal').first();
  await settings.waitFor({ timeout: 20000 });
  await settings.locator('nav').getByText('设备连接', { exact: true }).first().click();

  const group = settings.locator('section.setting-group-wrap').filter({ hasText: '电脑操控' }).first();
  await group.waitFor({ timeout: 20000 });
  const text = await group.innerText();
  check('电脑操控行说明缺少 agent-desktop', text.includes('agent-desktop'), text.slice(0, 120).replace(/\n/g, ' | '));
  check('显示「需要系统权限」徽标', text.includes('需要系统权限'));
  const wizard = group.getByRole('button', { name: '打开授权向导' });
  await wizard.waitFor({ timeout: 10000 });
  check('组件缺失时授权向导按钮禁用', await wizard.isDisabled());
  const systemRow = group.locator('.setting-row').filter({ has: settingsPage.getByText('系统权限', { exact: true }) }).first();
  const systemText = await systemRow.innerText();
  check('系统权限行说明缺件、不再静默', systemText.includes('本机组件 agent-desktop 缺失'), systemText.replace(/\n/g, ' | '));

  await settingsPage.screenshot({ path: 'release/settings-computer-access.png' });
  console.log('SHOT settings-computer-access');
  // 再把「电脑操控 / 系统权限 / 授权应用」三行单独截一张，作为细节证据。
  await group.scrollIntoViewIfNeeded();
  await group.screenshot({ path: 'release/settings-computer-access-rows.png' });
  console.log('SHOT settings-computer-access-rows');
} finally {
  await app.close().catch(() => undefined);
}
console.log('SETTINGS_ACCESS_FAILURES', failures.length, failures.join(' | '));
process.exit(failures.length ? 1 : 0);
