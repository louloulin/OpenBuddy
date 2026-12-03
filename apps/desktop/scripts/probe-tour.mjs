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

const server = createServer(async (req, res) => {
  for await (const _ of req) { /* drain */ }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'fx', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: 'assistant' });
  chunk({ content: '好的，我来整理。' });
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
await page.waitForTimeout(600);

const shot = async (name) => { await page.waitForTimeout(400); await page.screenshot({ path: `release/tour/${name}.png` }); console.log('SHOT', name); };

await shot('01-home');

// 打开「更多」菜单
await page.getByRole('button', { name: /更多/ }).hover();
await page.waitForTimeout(300);
await shot('02-more-menu');
await page.keyboard.press('Escape');

// 侧栏：专家·技能·连接器
const openNav = async (label) => {
  await page.locator('nav, aside').first().getByText(label, { exact: false }).first().click().catch(() => {});
  await page.waitForTimeout(900);
};
for (const [label, name] of [['专家·技能·连接器', '03-experts'], ['项目', '04-projects'], ['自动化', '05-automation'], ['资料库', '06-library'], ['发现', '07-discover']]) {
  await openNav(label);
  await shot(name);
}

// 设置窗口
const before = new Set(app.windows());
const homeBtn = page.locator('nav, aside').first();
await page.getByRole('button', { name: '设置', exact: true }).first().click().catch(async () => {
  await page.getByRole('button', { name: /更多/ }).hover();
  await page.getByRole('menuitem', { name: '设置' }).click();
});
let sp = null;
for (let i = 0; i < 40; i++) {
  sp = app.windows().find((w) => !before.has(w) && w.url().includes('#/settings'));
  if (sp) break;
  await new Promise((r) => setTimeout(r, 150));
}
if (sp) {
  await sp.locator('.settings-modal').first().waitFor({ timeout: 20000 });
  await sp.waitForTimeout(700);
  await sp.screenshot({ path: 'release/tour/08-settings.png' });
  const navItems = await sp.locator('.settings-modal nav').innerText().catch(() => '');
  console.log('SETTINGS_NAV', JSON.stringify(navItems.split('\n').filter(Boolean)));
} else {
  console.log('SETTINGS_WINDOW_NOT_FOUND');
}

await app.close();
server.closeAllConnections();
server.close();
process.exit(0);
