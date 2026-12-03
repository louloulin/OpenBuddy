import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const temp = await mkdtemp(join(tmpdir(), 'openbuddy-tabs-'));
const profile = join(temp, 'profile');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(harness, { recursive: true });
await mkdir('release/tour', { recursive: true });
await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'tabs', main: 'bootstrap.cjs' }));
await writeFile(join(harness, 'bootstrap.cjs'), `
const {app}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
Object.defineProperty(app,'isPackaged',{get:()=>true});
import(${JSON.stringify(pathToFileURL(main).href)}).catch(e=>{console.error(e);app.exit(1)});
`);
const server = createServer(async (req, res) => {
  for await (const _ of req) { /* drain */ }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const chunk = (d, f = null) => res.write(`data: ${JSON.stringify({ id: 'fx', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta: d, finish_reason: f }] })}\n\n`);
  chunk({ role: 'assistant' }); chunk({ content: '好的。' }); chunk({}, 'stop');
  res.end('data: [DONE]\n\n');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const app = await electron.launch({
  executablePath: require('electron'), args: [harness],
  env: { ...process.env, OPENBUDDY_SMOKE_TEST: '0', OPENBUDDY_DEFAULT_APPS: 'off' }, timeout: 30000,
});
const page = await app.firstWindow();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.setViewportSize({ width: 1440, height: 960 }).catch(() => {});
const call = (command, payload = {}) => page.evaluate(({ command, payload }) => window.openbuddy.invoke(command, payload), { command, payload });
await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
await call('providers_save_provider', { provider: { id: 'fixture', providerKind: 'custom', label: 'Fixture', baseUrl: `http://127.0.0.1:${port}/v1`, apiBackend: 'chat_completions', authScheme: 'bearer', apiKey: 'fixture-key' } });
await call('providers_save_model', { model: { providerId: 'fixture', modelId: 'fixture', name: 'Fixture', contextWindow: 32000, maxTokens: 1024 } });
await page.reload();
await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
await page.locator('nav, aside').first().getByText('资料库', { exact: false }).first().click();
await page.waitForTimeout(1000);

const out = {};
for (const [tabName, file] of [['我的文件', 'tab-files'], ['知识库', 'tab-kb'], ['记忆', 'tab-memory']]) {
  await page.getByRole('tab', { name: tabName, exact: true }).click();
  await page.waitForTimeout(900);
  const m = await page.evaluate(() => {
    const panel = document.querySelector('.resources-panel');
    const tabs = document.querySelector('.resources-panel__tabs');
    const kids = panel ? [...panel.children].map((el) => { const r = el.getBoundingClientRect(); return { cls: el.className.split(' ')[0], left: Math.round(r.left), right: Math.round(r.right) }; }) : [];
    return { panelPad: panel && getComputedStyle(panel).padding, tabsLeft: tabs && Math.round(tabs.getBoundingClientRect().left), kids };
  });
  out[tabName] = m;
  await page.screenshot({ path: `release/tour/${file}.png` });
}
out.errors = errors;
console.log('TABS', JSON.stringify(out, null, 2));
await app.close();
server.closeAllConnections(); server.close();
process.exit(0);
