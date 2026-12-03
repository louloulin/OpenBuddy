import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const temp = await mkdtemp(join(tmpdir(), 'openbuddy-verify-'));
const profile = join(temp, 'profile');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(harness, { recursive: true });
await mkdir('docs/screenshots', { recursive: true });
await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'verify', main: 'bootstrap.cjs' }));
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
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.setViewportSize({ width: 1440, height: 960 }).catch(() => {});
const call = (command, payload = {}) => page.evaluate(({ command, payload }) => window.openbuddy.invoke(command, payload), { command, payload });
await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
await call('providers_save_provider', { provider: { id: 'fixture', providerKind: 'custom', label: 'Fixture', baseUrl: `http://127.0.0.1:${port}/v1`, apiBackend: 'chat_completions', authScheme: 'bearer', apiKey: 'fixture-key' } });
await call('providers_save_model', { model: { providerId: 'fixture', modelId: 'fixture', name: 'Fixture', contextWindow: 32000, maxTokens: 1024 } });
// 写两条记忆，让资料库有内容可看。
await call('memory_save', { scope: 'global', path: 'prefs.md', content: '# 偏好\n\n- 回复简洁，先结论后细节\n- 周报用中文\n' }).catch((e) => console.log('MEM_SAVE_ERR', String(e).slice(0, 120)));
await call('memory_save', { scope: 'global', path: 'tech-stack.md', content: '# 技术栈\n\n- 桌面端 Electron + React\n- 引擎 Pi\n' }).catch(() => {});
await page.reload();
await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
await page.waitForTimeout(700);

const results = {};

// ① 首页紧凑权限：可见短标签「审批」，并有完整可访问名。
const perm = page.locator('.wb-composer-meta [aria-label^="权限模式"]').first();
await perm.waitFor({ timeout: 15000 });
results.permission = {
  visibleText: (await perm.innerText()).trim(),
  ariaLabel: await perm.getAttribute('aria-label'),
  title: await perm.getAttribute('title'),
  compact: (await perm.getAttribute('class')).includes('permission-picker__trigger--compact'),
};
await page.locator('.wb-composer-meta').first().screenshot({ path: '/tmp/verify-perm.png' }).catch(() => {});
await page.screenshot({ path: 'docs/screenshots/ui-permission-compact.png' });

// ② 资料库对齐：标题 / 工具条 / 列表同一左基线，搜索框自适应。
await page.locator('nav, aside').first().getByText('资料库', { exact: false }).first().click();
await page.waitForTimeout(1200);
results.library = await page.evaluate(() => {
  const rect = (s) => { const el = document.querySelector(s); if (!el) return null; const r = el.getBoundingClientRect(); return { left: Math.round(r.left), w: Math.round(r.width) }; };
  return {
    title: rect('.resources-panel__title'),
    toolbar: rect('.resources-panel__toolbar'),
    search: rect('.resources-panel__search'),
    list: rect('.resources-panel__list'),
    stats: rect('.resources-panel__stats'),
    create: rect('.resources-panel__create-btn'),
  };
});
await page.screenshot({ path: 'docs/screenshots/ui-library-aligned.png' });

// ③ 设置导航分组：「常用」而非与标题重复的「设置」。
const before = new Set(app.windows());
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
  await sp.waitForTimeout(600);
  const navText = await sp.locator('.settings-modal nav').innerText().catch(() => '');
  results.settingsNav = navText.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 12);
  await sp.locator('.settings-modal').screenshot({ path: 'docs/screenshots/ui-settings-nav-groups.png' }).catch(() => {});
  await sp.screenshot({ path: 'docs/screenshots/ui-settings-nav-groups.png' }).catch(() => {});
}
results.errors = errors;
console.log('VERIFY', JSON.stringify(results, null, 2));
await app.close();
server.closeAllConnections();
server.close();
process.exit(errors.length ? 1 : 0);
