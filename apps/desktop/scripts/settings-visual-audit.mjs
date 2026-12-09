import { _electron as electron } from 'playwright-core';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * 设置弹框视觉取证（20261209）：在真实 Electron 里打开「设置」，逐区块截图。
 *
 *   node apps/desktop/scripts/settings-visual-audit.mjs
 *
 * 输出 release/settings-audit-*.png，用于分析弹框观感（遮罩、导航、分组标题、
 * 搜索框、内容区留白、关闭按钮、滚动条等）。
 */
const require = createRequire(import.meta.url);
const main = resolve('dist-electron/main.js');
const temp = mkdtempSync(join('/tmp', 'ob-sv-'));
const profile = join(temp, 'profile');
const harness = join(temp, 'bootstrap');
mkdirSync(profile, { recursive: true });
mkdirSync(harness, { recursive: true });
mkdir('release');

function mkdir(dir) { mkdirSync(dir, { recursive: true }); }

writeFileSync(join(harness, 'package.json'), JSON.stringify({ name: 'settings-visual', main: 'bootstrap.cjs' }));
writeFileSync(join(harness, 'bootstrap.cjs'), `
const {app}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
Object.defineProperty(app,'isPackaged',{get:()=>true});
import(${JSON.stringify(pathToFileURL(main).href)}).catch(e=>{console.error(e);app.exit(1)});
`);

const app = await electron.launch({
  executablePath: require('electron'),
  args: [harness],
  env: { ...process.env, OPENBUDDY_SMOKE_TEST: '0', OPENBUDDY_DEFAULT_APPS: 'off' },
  timeout: 60000,
});
try {
  const page = await app.firstWindow({ timeout: 120000 });
  await page.waitForSelector('#root > *', { timeout: 60000 });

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
  const modal = settingsPage.locator('.settings-modal').first();
  await modal.waitFor({ timeout: 20000 });

  // 窗口尺寸（判断是否适合截图比例）
  const viewport = await settingsPage.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  console.log('VIEWPORT', JSON.stringify(viewport));

  // 1) 整体（默认落在「模型」）
  await settingsPage.waitForTimeout(600);
  await settingsPage.screenshot({ path: 'release/settings-audit-model.png' });
  console.log('SHOT settings-audit-model');

  // 2) 只截弹框本身
  await modal.screenshot({ path: 'release/settings-audit-modal.png' });
  console.log('SHOT settings-audit-modal');

  // 3) 导航列
  await settingsPage.locator('.settings-modal__nav').first().screenshot({ path: 'release/settings-audit-nav.png' });
  console.log('SHOT settings-audit-nav');

  // 4) 切到「通用」「设备连接」「安全中心」，各截一张
  for (const [label, name] of [['通用', 'general'], ['设备连接', 'device'], ['安全中心', 'security']]) {
    const btn = settingsPage.locator('.settings-modal__nav').getByText(label, { exact: true }).first();
    await btn.click().catch(() => undefined);
    await settingsPage.waitForTimeout(500);
    await settingsPage.screenshot({ path: `release/settings-audit-${name}.png` });
    console.log(`SHOT settings-audit-${name}`);
  }

  // 4b) 深色主题
  await settingsPage.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await settingsPage.locator('.settings-modal__nav').getByText('通用', { exact: true }).first().click();
  await settingsPage.waitForTimeout(500);
  await settingsPage.screenshot({ path: 'release/settings-audit-dark.png' });
  console.log('SHOT settings-audit-dark');
  await settingsPage.evaluate(() => document.documentElement.removeAttribute('data-theme'));

  // 5) 量关键样式（DOM 计算值），便于定位"丑"的具体来源
  const metrics = await settingsPage.evaluate(() => {
    const pick = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
        bg: cs.backgroundColor, radius: cs.borderRadius, border: cs.border, shadow: cs.boxShadow,
        padding: cs.padding, font: cs.font, color: cs.color, backdrop: cs.backdropFilter,
      };
    };
    return {
      overlay: pick('.settings-modal-overlay'),
      modal: pick('.settings-modal'),
      nav: pick('.settings-modal__nav'),
      search: pick('.settings-nav-search'),
      groupTitle: pick('.settings-navigation__group-title'),
      item: pick('.settings-navigation__item'),
      itemActive: pick('.settings-navigation__item--active'),
      content: pick('.settings-modal__content'),
      panel: pick('.settings-modal__panel'),
      close: pick('.settings-modal__close'),
      sectionTitle: pick('.settings-section__title'),
    };
  });
  console.log('METRICS', JSON.stringify(metrics, null, 1));
} finally {
  await app.close().catch(() => undefined);
}
