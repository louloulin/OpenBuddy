import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { openSettings, closeSettings } from './lib/settings-window.mjs';

/**
 * 20261202-buddy UI 截图：首页定时任务卡 + 聊天内技能推荐条。
 *
 *   node apps/desktop/scripts/ui-feature-shots.mjs
 *
 * 产物：
 *   release/ui-home-schedule.png
 *   release/ui-skill-recommend.png
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const temp = await mkdtemp(join(tmpdir(), 'openbuddy-ui-shots-'));
const profile = join(temp, 'profile');
const harness = join(temp, 'bootstrap');
const skillDir = join(temp, 'skills', 'weekly-report');
const appDir = join(temp, 'apps', 'research-app');
const exportFile = join(temp, 'chatgpt-export.json');
await mkdir(profile, { recursive: true });
await mkdir(harness, { recursive: true });
await mkdir(skillDir, { recursive: true });
await mkdir(appDir, { recursive: true });
await mkdir('release', { recursive: true });
await writeFile(join(skillDir, 'SKILL.md'), `---\nname: weekly-report\ndescription: 写周报，整理一周的工作并生成周报\n---\n\n# 写周报\n\n整理本周工作并生成周报。\n`);
await writeFile(join(appDir, 'package.json'), JSON.stringify({
  name: 'research-app', version: '1.0.0',
  pi: { app: { kind: 'app', tagline: '行业研究助手', category: 'research', scenes: './scenes.json', toolPolicy: { readonly: ['market_data_quote', 'web_search'], deny: ['place_trade_order'] } } },
}));
await writeFile(join(appDir, 'scenes.json'), JSON.stringify([{ id: 'industry', name: '行业速览', prompt: '帮我快速梳理这个行业的关键公司' }]));
// 导入向导 fixture：两个同名会话 + 一个超大会话，用来展示冲突 / 风险提示。
const bigMessages = Array.from({ length: 205 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `第 ${i + 1} 条消息：整理本周的行业数据与结论。` }));
await writeFile(exportFile, JSON.stringify([
  { id: 'c1', title: '季度复盘', messages: bigMessages },
  { id: 'c2', title: '季度复盘', messages: [{ role: 'user', content: '帮我把复盘的结论压缩成三条' }, { role: 'assistant', content: '好的。' }] },
  { id: 'c3', title: '行业速览', messages: [{ role: 'user', content: '这个行业的关键公司有哪些？' }, { role: 'assistant', content: '主要有三家。' }] },
]));
await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-ui-shots', main: 'bootstrap.cjs' }));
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
  chunk({ content: '好的，我来帮你整理这周的周报。' });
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
const errors = [];
const page = await app.firstWindow();
page.on('pageerror', (error) => errors.push(String(error)));
await page.setViewportSize({ width: 1440, height: 960 }).catch(() => {});
const call = (command, payload = {}) => page.evaluate(({ command, payload }) => window.openbuddy.invoke(command, payload), { command, payload });
await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });

await call('providers_save_provider', { provider: { id: 'fixture', providerKind: 'custom', label: 'Fixture', baseUrl: `http://127.0.0.1:${port}/v1`, apiBackend: 'chat_completions', authScheme: 'bearer', apiKey: 'fixture-key' } });
await call('providers_save_model', { model: { providerId: 'fixture', modelId: 'fixture', name: 'Fixture', contextWindow: 32000, maxTokens: 1024 } });

// 1) 首页定时任务卡
const init = await call('agent_init');
await call('automations_save', {
  automation: {
    name: '每日早报',
    prompt: '整理今天的行业新闻，输出三条要点',
    cwds: init.cwd,
    status: 'ACTIVE',
    skills: [],
    connectorIds: [],
    permissionMode: 'default',
    scheduleType: 'recurring',
    schedule: { freq: 'DAILY', interval: 1, byday: [], bymonthday: [], bymonth: [], byhour: 9, byminute: 0, intervalHours: 24 },
  },
});
await call('agent_extensions_install_package', { source: appDir });
await call('agent_extensions_set_enabled', { enabled: true });
await page.reload();
await page.locator('.home__schedule').waitFor({ state: 'visible', timeout: 30000 });
await page.screenshot({ path: 'release/ui-home-schedule.png' });
console.log('SHOT_HOME_SCHEDULE', JSON.stringify((await page.locator('.home__schedule').innerText()).split('\n').slice(0, 10)));

// 2) 聊天内技能推荐条
await call('skills_add', { path: skillDir });
await page.getByRole('button', { name: /^选择模型：/ }).click();
await page.getByRole('searchbox', { name: '搜索模型或提供商' }).fill('Fixture');
await page.getByRole('group', { name: 'Fixture', exact: true }).getByRole('option').first().click();
const input = page.locator('.wb-composer__input');
await input.fill('帮我写个周报');
await page.getByRole('button', { name: '发送', exact: true }).click();
await page.getByText('好的，我来帮你整理这周的周报。').first().waitFor({ timeout: 60000 });
const bar = page.getByLabel('推荐技能', { exact: true });
await bar.waitFor({ state: 'visible', timeout: 30000 });
await page.screenshot({ path: 'release/ui-skill-recommend.png' });
console.log('SHOT_SKILL_RECOMMEND', JSON.stringify((await bar.innerText()).split('\n')));

// 3) 设置 · 智能体：并行子代理上限
const settings = await openSettings({ app, page, section: '智能体' });
const parallelRow = settings.page.getByText('并行子代理', { exact: true }).first();
await parallelRow.waitFor({ timeout: 20000 });
await parallelRow.scrollIntoViewIfNeeded();
await settings.page.waitForTimeout(300);
await settings.page.screenshot({ path: 'release/ui-agent-parallel.png' });
console.log('SHOT_AGENT_PARALLEL', JSON.stringify((await settings.page.getByText('并行子代理', { exact: true }).first().innerText()).split('\n')));
await closeSettings({ mainPage: page, settingsPage: settings.page, separate: settings.separate });

// 4) 应用页：已启用统计 + 工具权限摘要
await page.getByRole('button', { name: /更多.*文件/ }).hover();
await page.getByRole('menuitem', { name: '应用', exact: true }).click();
await page.getByText('research-app', { exact: true }).first().waitFor({ timeout: 20000 });
await page.screenshot({ path: 'release/ui-app-permissions.png' });
console.log('SHOT_APP_PERMISSIONS', JSON.stringify((await page.getByText('research-app', { exact: true }).first().locator('xpath=ancestor::article').innerText()).split('\n').slice(0, 8)));

// 5) 设置 · 资源监控（C5-11）：真实进程内存 / 负载 / 磁盘
const monitor = await openSettings({ app, page, section: '资源监控' });
await monitor.page.getByText('进程内存', { exact: true }).first().waitFor({ timeout: 30000 });
await monitor.page.getByRole('button', { name: /刷新/ }).click();
await monitor.page.waitForTimeout(500);
await monitor.page.screenshot({ path: 'release/ui-resource-monitor.png' });
console.log('SHOT_RESOURCE_MONITOR', JSON.stringify((await monitor.page.locator('.resource-grid').innerText()).split('\n').slice(0, 12)));
await closeSettings({ mainPage: page, settingsPage: monitor.page, separate: monitor.separate });

// 6) 设置 · 数据管理 → 导入向导审阅步骤（C5-10）
const data = await openSettings({ app, page, section: '数据管理' });
const pathInput = data.page.getByRole('textbox', { name: '会话导出文件路径' });
await pathInput.waitFor({ timeout: 30000 });
await pathInput.fill(exportFile);
await data.page.getByRole('button', { name: '读取', exact: true }).click();
await data.page.getByRole('list', { name: '待导入会话' }).waitFor({ timeout: 20000 });
await data.page.screenshot({ path: 'release/ui-import-wizard.png' });
console.log('SHOT_IMPORT_WIZARD', JSON.stringify((await data.page.getByRole('list', { name: '待导入会话' }).innerText()).split('\n').slice(0, 12)));
await closeSettings({ mainPage: page, settingsPage: data.page, separate: data.separate });

// 7) 设置 · 实验室（C5-11）：真实可回滚的实验开关
const lab = await openSettings({ app, page, section: '实验室' });
await lab.page.getByText('关于实验特性', { exact: true }).first().waitFor({ timeout: 30000 });
await lab.page.screenshot({ path: 'release/ui-laboratory.png' });
console.log('SHOT_LABORATORY', JSON.stringify((await lab.page.locator('.settings-section__body').innerText()).split('\n').slice(0, 12)));
// 打开「首页资源快照卡」实验，回到首页看效果。
await lab.page.getByRole('switch', { name: '首页资源快照卡' }).check({ force: true });
await closeSettings({ mainPage: page, settingsPage: lab.page, separate: lab.separate });
await page.getByRole('button', { name: '新建任务', exact: true }).first().click();
await page.locator('.home-resource').waitFor({ state: 'visible', timeout: 30000 });
await page.waitForTimeout(600);
await page.screenshot({ path: 'release/ui-home-resource.png' });
console.log('SHOT_HOME_RESOURCE', JSON.stringify((await page.locator('.home-resource').innerText()).split('\n').slice(0, 10)));

// 8) 设置 · 设备连接（C5-8）：本机 + 手机 + 浏览器操控状态
// 先写入一个 Playwright MCP，让浏览器操控卡展示真实「已启用」状态。
await call('mcp_config_save', {
  content: JSON.stringify({ mcpServers: { playwright: { command: 'npx', args: ['@playwright/mcp'] } } }, null, 2),
}).catch(() => {});
const devices = await openSettings({ app, page, section: '设备连接' });
await devices.page.getByText('浏览器操控', { exact: true }).first().waitFor({ timeout: 30000 });
await devices.page.waitForTimeout(400);
await devices.page.screenshot({ path: 'release/ui-device-connections.png' });
console.log('SHOT_DEVICE_CONNECTIONS', JSON.stringify((await devices.page.locator('.settings-section__body').innerText()).split('\n').slice(0, 16)));
await closeSettings({ mainPage: page, settingsPage: devices.page, separate: devices.separate });

console.log('UI_FEATURE_SHOTS_DONE', JSON.stringify({ errors }));
await app.close();
server.closeAllConnections();
server.close();
process.exit(errors.length ? 1 : 0);
