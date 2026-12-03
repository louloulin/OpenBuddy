import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const temp = await mkdtemp(join(tmpdir(), 'openbuddy-probe-'));
const profile = join(temp, 'profile');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(harness, { recursive: true });
await mkdir('release/tour', { recursive: true });
await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'probe', main: 'bootstrap.cjs' }));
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
await page.setViewportSize({ width: 1440, height: 960 }).catch(() => {});
await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
await page.locator('nav, aside').first().getByText('资料库', { exact: false }).first().click();
await page.waitForTimeout(1200);

const info = await page.evaluate(() => {
  const q = (s) => document.querySelector(s);
  const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), w: Math.round(r.width) }; };
  const panel = q('.resources-panel');
  const cs = panel && getComputedStyle(panel);
  return {
    panel: { rect: rect(panel), padding: cs?.padding, gap: cs?.gap },
    parent: panel?.parentElement && { cls: panel.parentElement.className, rect: rect(panel.parentElement), padding: getComputedStyle(panel.parentElement).padding },
    tabs: rect(q('.resources-panel__tabs')),
    header: { rect: rect(q('.resources-panel__header')), padding: getComputedStyle(q('.resources-panel__header')).padding },
    title: rect(q('.resources-panel__title')),
    search: { rect: rect(q('.resources-panel__search')), width: getComputedStyle(q('.resources-panel__search')).width },
    stats: rect(q('.resources-panel__stats')),
    create: rect(q('.resources-panel__create-btn')),
    empty: rect(q('.resources-panel__empty')),
    list: rect(q('.resources-panel__list')),
  };
});
console.log('PROBE_LIBRARY', JSON.stringify(info, null, 2));
await app.close();
process.exit(0);
