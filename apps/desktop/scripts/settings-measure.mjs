import { _electron as electron } from 'playwright-core';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** 设置弹框细节测量（20261209）：字体继承、图标对齐、间距、对比度。 */
const require = createRequire(import.meta.url);
const main = resolve('dist-electron/main.js');
const temp = mkdtempSync(join('/tmp', 'ob-sm-'));
const profile = join(temp, 'profile');
const harness = join(temp, 'bootstrap');
mkdirSync(profile, { recursive: true });
mkdirSync(harness, { recursive: true });
writeFileSync(join(harness, 'package.json'), JSON.stringify({ name: 'settings-measure', main: 'bootstrap.cjs' }));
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
  let sp = null;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    sp = app.windows().find((w) => !before.has(w) && w.url().includes('#/settings')) ?? null;
    if (sp) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  sp ??= page;
  await sp.locator('.settings-modal').first().waitFor({ timeout: 20000 });
  await sp.locator('.settings-modal__nav').getByText('通用', { exact: true }).first().click();
  await sp.waitForTimeout(400);

  const data = await sp.evaluate(() => {
    const cs = (el) => el ? getComputedStyle(el) : null;
    const box = (el) => el ? { x: Math.round(el.getBoundingClientRect().x), y: Math.round(el.getBoundingClientRect().y), w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) } : null;
    const navItem = document.querySelector('.settings-navigation__item--active');
    const groupTitle = document.querySelector('.settings-navigation__group-title');
    const search = document.querySelector('.settings-nav-search');
    const searchInput = document.querySelector('.settings-nav-search input');
    const section = document.querySelector('.settings-section');
    const title = document.querySelector('.settings-section__title');
    const desc = document.querySelector('.settings-section__desc');
    const rows = [...document.querySelectorAll('.pref-row')].slice(0, 8).map((row) => {
      const icon = row.querySelector('.setting-row__icon');
      const label = row.querySelector('.setting-row__title');
      const control = row.querySelector('.setting-row__control');
      return {
        title: label?.textContent?.trim().slice(0, 12),
        icon: icon ? { present: true, text: icon.textContent?.trim(), box: box(icon) } : { present: false },
        labelBox: box(label), controlBox: box(control),
        rowBox: box(row),
        padding: cs(row)?.padding,
        borderTop: cs(row)?.borderTop,
      };
    });
    return {
      fonts: {
        navItem: { family: cs(navItem)?.fontFamily, size: cs(navItem)?.fontSize, weight: cs(navItem)?.fontWeight },
        groupTitle: { family: cs(groupTitle)?.fontFamily, size: cs(groupTitle)?.fontSize, color: cs(groupTitle)?.color, weight: cs(groupTitle)?.fontWeight },
        searchInput: { family: cs(searchInput)?.fontFamily, size: cs(searchInput)?.fontSize, color: cs(searchInput)?.color },
        title: { family: cs(title)?.fontFamily, size: cs(title)?.fontSize, weight: cs(title)?.fontWeight },
        desc: { family: cs(desc)?.fontFamily, size: cs(desc)?.fontSize, color: cs(desc)?.color },
      },
      searchBox: { box: box(search), bg: cs(search)?.backgroundColor, border: cs(search)?.border, radius: cs(search)?.borderRadius },
      navActive: { bg: cs(navItem)?.backgroundColor, radius: cs(navItem)?.borderRadius, box: box(navItem) },
      section: { box: box(section), gap: cs(section)?.gap, padding: cs(section)?.padding },
      titleBox: box(title), descBox: box(desc),
      rows,
    };
  });
  console.log(JSON.stringify(data, null, 1));

  await sp.locator('.settings-modal__content').first().screenshot({ path: 'release/settings-audit-general-content.png' });
  console.log('SHOT settings-audit-general-content');
} finally {
  await app.close().catch(() => undefined);
}
