import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';

/**
 * §5.4 #7 Pages 实机验收 + 截图。
 *
 *   node apps/desktop/scripts/pages-search-shots.mjs
 *
 * 真机 Electron + 隔离 profile + 假模型：
 *  1) 造两个真实产物（HTML 交互页 + Markdown 报告），走 artifact_save 落盘并进检查点；
 *  2) 我的文件 → 任务成果：筛选器开关（页面 / 全部）真的收窄列表；
 *  3) 点 HTML 产物 → 就地沙箱交互页；勾选页面内筛选器，未命中行被隐藏（真交互）；
 *  4) Ctrl/Cmd+K 全局检索：跨任务产物出现在「产物」分组；
 *  5) 截图两张。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'pages-search-'));
const profile = join(temp, 'profile');
const cwd = join(profile, 'pi', 'inbox');
const harness = join(temp, 'bootstrap');
await mkdir(cwd, { recursive: true });
// macOS 的 /var → /private/var：引擎按 realpath 校验工作区，产物路径必须一致。
const inbox = await realpath(cwd);
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });

const server = createServer(async (req, res) => {
  for await (const _chunk of req) { /* drain */ }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const chunk = (delta, finish = null) =>
    res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: 'assistant' });
  chunk({ content: '好的。' });
  chunk({}, 'stop');
  res.end('data: [DONE]\n\n');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-pages-search-shots', main: 'bootstrap.cjs' }));
await writeFile(join(harness, 'bootstrap.cjs'), `
const {app}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
Object.defineProperty(app,'isPackaged',{get:()=>true});
import(${JSON.stringify(pathToFileURL(main).href)}).catch(e=>{console.error(e);app.exit(1)});
`);

const fail = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
  if (!ok) fail.push(name);
};
const app = await electron.launch({
  executablePath: require('electron'),
  args: [harness],
  env: { ...process.env, OPENBUDDY_SMOKE_TEST: '0', OPENBUDDY_DEFAULT_APPS: 'off' },
  timeout: 30000,
});
const pageErrors = [];
try {
  const page = await app.firstWindow();
  page.on('pageerror', (e) => { pageErrors.push(String(e)); console.log('PAGEERROR', String(e).slice(0, 200)); });
  const call = (command, payload = {}) =>
    page.evaluate(({ command, payload }) => window.openbuddy.invoke(command, payload), { command, payload });
  await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
  await call('agent_init', { cwd: inbox });
  await call('providers_save_provider', {
    provider: {
      id: 'pages-fixture',
      providerKind: 'custom',
      label: 'Pages Fixture',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiBackend: 'chat_completions',
      authScheme: 'bearer',
      apiKey: 'pages-fixture-key',
    },
  });
  await call('providers_save_model', { model: { modelId: 'fixture', providerId: 'pages-fixture', displayName: 'fixture' } });

  const sessionId = await call('agent_new_session', { cwd: inbox, modelId: 'fixture' });
  await call('agent_rename_session', { sessionId, title: '季度复盘' });
  // 会话文件首轮对话才落盘；任务成果按磁盘会话汇总，先跑一轮。
  await call('agent_send', { sessionId, text: '生成季度看板' }).catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.wb-composer__send--stop'), undefined, { timeout: 45000 }).catch(() => {});

  const pagePath = join(inbox, 'quarter-dashboard.html');
  const reportPath = join(inbox, 'quarter-report.md');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>季度看板</title>
<style>body{font-family:system-ui;padding:16px}li{margin:4px 0}label{display:inline-flex;gap:6px;align-items:center;margin-bottom:10px}</style></head>
<body><h1>季度看板</h1>
<label><input type="checkbox" id="upOnly"> 只看上涨</label>
<ul id="rows"><li data-up="1">A 标的 +3.2%</li><li data-up="0">B 标的 -1.1%</li><li data-up="1">C 标的 +0.8%</li></ul>
<script>document.getElementById('upOnly').addEventListener('change',(e)=>{document.querySelectorAll('#rows li').forEach(li=>{li.style.display=(!e.target.checked||li.dataset.up==='1')?'':'none';});});</script>
</body></html>`;
  await call('artifact_save', { sessionId, path: pagePath, content: html });
  await call('artifact_save', { sessionId, path: reportPath, content: '# 季度复盘\n\n- 事实：本季营收同比增长 12%。\n- 假设：下季增速持平。\n' });
  await new Promise((r) => setTimeout(r, 600));

  // 我的文件 → 任务成果
  await page.locator('.sidebar').getByText('更多', { exact: true }).hover();
  await page.getByText('我的文件', { exact: true }).click();
  await page.getByRole('button', { name: '任务成果' }).click();
  await page.getByText('quarter-dashboard.html').waitFor({ state: 'visible', timeout: 15000 });
  await page.getByText('quarter-report.md').waitFor({ state: 'visible', timeout: 15000 });

  // 1) 筛选器开关
  const chips = page.getByRole('group', { name: '产物筛选' });
  await chips.waitFor({ state: 'visible', timeout: 10000 });
  const chipLabels = await chips.getByRole('button').allInnerTexts();
  check('任务成果有筛选器开关', chipLabels.includes('页面') && chipLabels.includes('全部'), JSON.stringify(chipLabels));
  await chips.getByRole('button', { name: '页面' }).click();
  await page.waitForFunction(() => !document.body.innerText.includes('quarter-report.md'), undefined, { timeout: 5000 });
  check('切到「页面」后 Markdown 被过滤', (await page.getByText('quarter-dashboard.html').count()) === 1 && (await page.getByText('quarter-report.md').count()) === 0);
  await chips.getByRole('button', { name: '全部' }).click();
  await page.getByText('quarter-report.md').waitFor({ state: 'visible', timeout: 5000 });

  // 2) 就地交互页 + 页面内筛选器真实生效
  await page.getByRole('button', { name: 'quarter-dashboard.html' }).click();
  const frameEl = page.locator('iframe[title="页面预览：quarter-dashboard.html"]');
  await frameEl.waitFor({ state: 'visible', timeout: 15000 });
  check('HTML 产物就地渲染沙箱页', (await frameEl.getAttribute('sandbox')) === 'allow-scripts');
  const frame = page.frameLocator('iframe[title="页面预览：quarter-dashboard.html"]');
  await frame.getByText('A 标的 +3.2%').waitFor({ state: 'visible', timeout: 10000 });
  await frame.locator('#upOnly').check();
  let hidden = false;
  for (let i = 0; i < 20 && !hidden; i += 1) {
    hidden = await frame.locator('#rows li[data-up="0"]').isHidden().catch(() => false);
    if (!hidden) await new Promise((r) => setTimeout(r, 150));
  }
  check('页面内筛选器可交互（隐藏未命中行）', hidden);
  // 页面宽度开关（桌面 / 平板 / 手机）也可切换。
  await page.getByRole('group', { name: '页面宽度' }).getByRole('button', { name: '平板' }).click();
  const pressed = await page.getByRole('group', { name: '页面宽度' }).getByRole('button', { name: '平板' }).getAttribute('aria-pressed');
  check('交互页宽度可切换', pressed === 'true', String(pressed));
  await page.screenshot({ path: 'release/pages-interactive.png' });
  console.log('SHOT pages-interactive');

  // 3) Ctrl/Cmd+K 全局产物检索
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  const palette = page.getByRole('dialog', { name: '命令面板' });
  await palette.waitFor({ state: 'visible', timeout: 10000 });
  await page.getByRole('combobox').fill('quarter-dashboard');
  await page.waitForFunction(() => document.body.innerText.includes('产物'), undefined, { timeout: 5000 }).catch(() => {});
  const artSection = await page.getByText('产物', { exact: true }).count();
  const artRow = await page.getByText('quarter-dashboard.html', { exact: true }).count();
  check('Cmd+K 全局检索命中跨任务产物', artSection > 0 && artRow > 0, `section=${artSection} row=${artRow}`);
  await page.screenshot({ path: 'release/pages-global-search.png' });
  console.log('SHOT pages-global-search');

  await app.close();
  console.log('PAGES_SEARCH_DONE', await realpath('release'));
  console.log('PAGES_SEARCH_FAILURES', fail.length, fail.join(' | '));
  if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
  process.exit(fail.length ? 1 : 0);
} catch (error) {
  console.error('PAGES_SEARCH_ERROR', error);
  try { await app.close(); } catch { /* ignore */ }
  process.exit(1);
} finally {
  server.closeAllConnections?.();
  await new Promise((r) => server.close(() => r()));
}
