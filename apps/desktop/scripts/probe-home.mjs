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
await mkdir('release', { recursive: true });
await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'probe', main: 'bootstrap.cjs' }));
await writeFile(join(harness, 'bootstrap.cjs'), `
const {app}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
Object.defineProperty(app,'isPackaged',{get:()=>true});
import(${JSON.stringify(pathToFileURL(main).href)}).catch(e=>{console.error(e);app.exit(1)});
`);

const server = createServer(async (req, res) => {
  for await (const _ of req) { /* drain */ }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'fx', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: 'assistant' });
  chunk({ content: '好的。' });
  chunk({}, 'stop');
  res.end('data: [DONE]\n\n');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const app = await electron.launch({
  executablePath: require('electron'),
  args: [harness],
  env: { ...process.env, OPENBUDDY_SMOKE_TEST: '0', OPENBUDDY_DEFAULT_APPS: 'off' },
  timeout: 30000,
});
const page = await app.firstWindow();
await page.setViewportSize({ width: 1440, height: 960 }).catch(() => {});
const call = (command, payload = {}) => page.evaluate(({ command, payload }) => window.openbuddy.invoke(command, payload), { command, payload });
await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
await call('providers_save_provider', { provider: { id: 'fixture', providerKind: 'custom', label: 'Fixture', baseUrl: `http://127.0.0.1:${port}/v1`, apiBackend: 'chat_completions', authScheme: 'bearer', apiKey: 'fixture-key' } });
await call('providers_save_model', { model: { providerId: 'fixture', modelId: 'fixture', name: 'Fixture', contextWindow: 32000, maxTokens: 1024 } });
await page.reload();
await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
await page.waitForTimeout(800);

const info = await page.evaluate(() => {
  const home = document.querySelector('.home');
  const title = document.querySelector('.home__title');
  const header = document.querySelector('.home__header');
  const scrollParents = [];
  let el = title;
  while (el && el !== document.body) {
    const cs = getComputedStyle(el);
    if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(cs.overflowY)) {
      scrollParents.push({ cls: el.className, scrollTop: el.scrollTop, clientH: el.clientHeight, scrollH: el.scrollHeight });
    }
    el = el.parentElement;
  }
  const r = title?.getBoundingClientRect();
  const hr = header?.getBoundingClientRect();
  const hh = home?.getBoundingClientRect();
  return {
    titleText: title?.textContent,
    titleRect: r && { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height) },
    headerTop: hr && Math.round(hr.top),
    homeTop: hh && Math.round(hh.top),
    homeScrollTop: home?.scrollTop,
    homePadding: home && getComputedStyle(home).padding,
    titleLineHeight: title && getComputedStyle(title).lineHeight,
    titleFontSize: title && getComputedStyle(title).fontSize,
    titleOverflow: title && getComputedStyle(title).overflow,
    scrollParents,
    windowScrollY: window.scrollY,
  };
});
console.log('PROBE_HOME', JSON.stringify(info, null, 2));
await page.screenshot({ path: 'release/probe-home.png' });
await app.close();
server.closeAllConnections();
server.close();
process.exit(0);
