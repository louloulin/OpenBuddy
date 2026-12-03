import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile, readFile, readdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runArtifactFlows } from './lib/artifact-flows.mjs';
import { startFakeGateway } from './lib/fake-gateway.mjs';
import { runAutomationFlows } from './lib/automation-flows.mjs';
import { runSettingsFlows } from './lib/settings-flows.mjs';
import { openSettings, closeSettings } from './lib/settings-window.mjs';
import { runPluginFlows } from './lib/plugin-flows.mjs';
import { runCreatorFlows } from './lib/creator-flows.mjs';
import { assertCompactPermission, assertLibraryAlignment } from './lib/ui-polish-flows.mjs';
import { runAppFlows } from './lib/app-flows.mjs';
import { runWave2Flows } from './lib/wave2-flows.mjs';
import { createUiFixtureServer } from './lib/ui-fixture-server.mjs';
import { runCoreFlows } from './lib/ui-core-flows.mjs';

// Functional automation in a real Electron process importing the exact supplied
// main module. The temporary bootstrap selects an isolated profile and packaged
// file:// mode. This is separate from installation/Gatekeeper/executable smoke.
const require = createRequire(import.meta.url);
const main = resolve(process.argv.find(arg => arg.startsWith('--main='))?.slice(7) ?? 'dist-electron/main.js');
const artifact = main.includes('.asar/') ? `${main.split('.asar/')[0]}.asar` : main;
const artifactSha256 = createHash('sha256').update(await readFile(artifact)).digest('hex');
const temp = await mkdtemp(join(tmpdir(), 'openbuddy-real-ui-'));
const profile = join(temp, 'profile'), harness = join(temp, 'bootstrap');
await mkdir(profile); await mkdir(harness); await mkdir('release', { recursive: true });
await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-ui-check', main: 'bootstrap.cjs' }));
await writeFile(join(harness, 'bootstrap.cjs'), `
const {app,ipcMain}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
Object.defineProperty(app,'isPackaged',{get:()=>true});
globalThis.__ipcAudit=[];
const realHandle=ipcMain.handle.bind(ipcMain);
ipcMain.handle=(channel,listener)=>realHandle(channel,async(event,...args)=>{
  if(channel!=='openbuddy:invoke')return listener(event,...args);
  const record={command:String(args[0]),status:'pending'};globalThis.__ipcAudit.push(record);
  try{const result=await listener(event,...args);record.status='resolved';return result;}
  catch(error){record.status='rejected';throw error;}
});
import(${JSON.stringify(pathToFileURL(main).href)}).catch(e=>{console.error(e);app.exit(1)});
`);
const requests = [], checks = [], consoleErrors = [];
const fixtureServer = createUiFixtureServer(requests);
await fixtureServer.listen();
const port = fixtureServer.port();

const gatewayFixture = await startFakeGateway();
const gatewayPort = gatewayFixture.port;
let app, page;
const call = (command, payload = {}) => page.evaluate(({ command, payload }) => window.openbuddy.invoke(command, payload), { command, payload });
const checkpoint = (name, evidence) => { checks.push({ name, evidence }); console.log('UI_CHECK', name, JSON.stringify(evidence)); };
async function launch() {
  app = await electron.launch({ executablePath: require('electron'), args: [harness], env: {
      ...process.env,
      OPENBUDDY_SMOKE_TEST: '0',
      // 默认应用自动安装会联网克隆 UpUp，走查里显式关掉（保持"未安装"空态断言）。
      OPENBUDDY_DEFAULT_APPS: 'off',
      OPENBUDDY_GATEWAY_URL: `http://127.0.0.1:${gatewayPort}`,
      OPENBUDDY_GATEWAY_ADMIN_TOKEN: 'ui-check-admin',
      OPENBUDDY_GATEWAY_AGENT_TOKEN: 'ui-check-agent',
    }, timeout: 30000 });
  page = await app.firstWindow();
  page.on('pageerror', error => consoleErrors.push(error.message));
  await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
  const actualProfile = await app.evaluate(({ app }) => app.getPath('userData'));
  assert.equal(actualProfile, profile, 'must never use the user profile');
  await page.evaluate(() => { window.__modelStates = []; window.openbuddy.listen('agent://model-state', state => window.__modelStates.push(state)); });
}
// The model list re-renders while it scrolls, so a plain click can hit a detached
// node ("element is not stable"). Retry a few times instead of failing the run.
async function clickStable(locator, attempts = 4) {
  for (let i = 0; i < attempts; i++) {
    try {
      await locator.click({ timeout: 10000 });
      return;
    } catch (error) {
      if (i === attempts - 1) throw error;
    }
  }
}
// §9.1: 模型 / 思考档位 / 权限 / 工作区合并进「会话设置」胶囊，默认收起。
// 需要时先展开胶囊再找里面的控件；用完收起，避免遮住底栏发送键。
async function setSettingsOpen(open) {
  const trigger = page.getByTestId('composer-settings-trigger');
  await trigger.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
  if (!(await trigger.isVisible().catch(() => false))) return;
  const expanded = (await trigger.getAttribute('aria-expanded')) === 'true';
  if (open && !expanded) await clickStable(trigger);
  if (!open && expanded) await clickStable(trigger);
}
async function choose(providerLabel) {
  await setSettingsOpen(true);
  await clickStable(page.getByRole('button', { name: /^选择模型：/ }));
  await page.getByRole('searchbox', { name: '搜索模型或提供商' }).fill(providerLabel);
  await clickStable(page.getByRole('group', { name: providerLabel, exact: true }).getByRole('option'));
  // 切换失败时错误会渲染在模型菜单里（此时菜单不自动关闭），所以这里不收起设置胶囊；
  // 交给 send() 在发送前收起，避免遮住错误提示或底栏按钮。
}
async function send(text) {
  await setSettingsOpen(false);
  const input = page.locator('.wb-composer__input');
  await input.fill(text); await page.getByRole('button', { name: '发送', exact: true }).click();
}
// 菜单悬停在高负载的机器上偶尔会被判为“离开”，重试几次而不是直接失败。
async function hoverUntil(trigger, target, tries = 6) {
  for (let i = 0; i < tries; i += 1) {
    if (await target.isVisible().catch(() => false)) return;
    await trigger.hover();
    await target.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
  }
  await target.waitFor({ state: 'visible', timeout: 10000 });
}
async function waitForRequestCount(count) {
  const deadline = Date.now() + 15000;
  while (requests.length < count) {
    if (Date.now() > deadline) throw new Error('fixture request timed out');
  await new Promise(resolve => setTimeout(resolve, 20));
  }
  // §9.1: 空输入时不再渲染发送键；流式中是停止键。等停止键消失即回合完成。
  await page.waitForFunction(() => !document.querySelector('.wb-composer__send--stop'), undefined, { timeout: 30000 });
}
async function state() {
  // 快速问答 (G1-31) 的一次性会话也会广播模型状态：它不是任务，状态助手要跳过。
  const latest = await page.evaluate(() => window.__modelStates.filter((s) => s.sessionId !== window.__qaExcluded).at(-1));
  assert.ok(latest?.sessionId, 'the UI must receive an actual session model state');
  return call('agent_get_model_state', { sessionId: latest.sessionId });
}
try {
  await launch();
  for (const id of ['a', 'b', 'c']) {
    await call('providers_save_provider', { provider: { id: `fixture-${id}`, providerKind: 'custom', label: `Fixture ${id.toUpperCase()}`, baseUrl: `http://127.0.0.1:${port}/${id}/v1`, apiBackend: 'chat_completions', authScheme: 'bearer', ...(id === 'c' ? {} : { apiKey: 'local-fixture-only' }) } });
    await call('providers_save_model', { model: { providerId: `fixture-${id}`, modelId: 'shared-model', name: 'Shared fixture', reasoning: true, input: ['text', 'image'], contextWindow: 32000, maxTokens: 1024 } });
  }
  // 开发辅助：只跑 wave2 断言（跳过前面的长基线段），用于快速迭代。正式验收不带此环境变量。
  if (process.env.WAVE2_ONLY === '1') {
    await choose('Fixture A');
    await runWave2Flows({ app, page, call, checkpoint, assert, send, waitForRequestCount, requests, releaseHeld: () => fixtureServer.releaseHeld() });
    console.log('WAVE2_ONLY_PASS', checks.length);
    await writeFile('release/electron-ui-check-only.json', JSON.stringify({ checks, consoleErrors }, null, 2));
    await app.close().catch(() => {}); app = undefined;
    fixtureServer.server.closeAllConnections(); await new Promise((resolve) => fixtureServer.server.close(resolve));
    await gatewayFixture.close();
    process.exit(0);
  }
  const { imagePath } = await runCoreFlows({ port, page, app, call, send, choose, state, checkpoint, assert, requests, setSettingsOpen, clickStable, hoverUntil, waitForRequestCount, temp, join, writeFile, fixtureServer });
  if (process.argv.includes('--native-dialogs')) {
    console.log('NATIVE_DIALOG_AWAIT_ASK', JSON.stringify({ pid: app.process().pid }));
    assert.equal(await call('dialog_ask', { message: 'Confirm local fixture validation', title: 'OpenBuddy native fixture' }), true);
    console.log('NATIVE_DIALOG_AWAIT_OPEN', JSON.stringify({ path: imagePath, pid: app.process().pid }));
    const selected = await call('dialog_open', { title: 'OpenBuddy native file fixture', defaultPath: imagePath });
    assert.equal(await realpath(selected), await realpath(imagePath));
    const exportPath = join(temp, 'native-export.txt');
    console.log('NATIVE_DIALOG_AWAIT_SAVE', JSON.stringify({ path: exportPath, pid: app.process().pid }));
    const saved = await call('dialog_save', { title: 'OpenBuddy native save fixture', defaultPath: exportPath });
    assert.equal(typeof saved, 'string');
    await call('export_text_file', { path: saved, content: 'native save grant fixture' });
    assert.equal(await readFile(exportPath, 'utf8'), 'native save grant fixture');
    checkpoint('real native ask/open/save and one-shot export grant', {});
  }
  const persisted = await state();
  await page.screenshot({ path: 'release/electron-ui-check.png', fullPage: true });
  await app.close(); app = undefined;
  await launch();
  await page.getByRole('button', { name: '新建任务', exact: true }).first().click();
  await setSettingsOpen(true);
  await page.getByRole('button', { name: /选择模型：.*Fixture A/ }).waitFor({ timeout: 15000 });
  await setSettingsOpen(false);
  checkpoint('restart restores complete provider-scoped home default', { provider: 'fixture-a', model: 'shared-model' });
  // The selected home default and session identity are tested separately.
  const init = await call('agent_init');
  const sessions = await call('agent_list_sessions', { cwd: init.cwd });
  assert.ok(sessions.some(session => session.id === persisted.sessionId || session.sessionId === persisted.sessionId), 'session persisted');
  // Restore using the existing visible sidebar entry, not direct state injection.
  const session = sessions.find(session => session.id === persisted.sessionId || session.sessionId === persisted.sessionId);
  const title = session.title ?? session.name ?? 'hello from fixture A';
  await page.getByText(title, { exact: true }).first().click();
  await setSettingsOpen(true);
  await page.getByRole('button', { name: /选择模型：.*Fixture B/ }).waitFor({ timeout: 15000 });
  await setSettingsOpen(false);
  const restored = await state(); assert.equal(restored.providerId, 'fixture-b'); assert.equal(restored.thinkingLevel, 'high');
  checkpoint('restart and actual sidebar restore provider and thinking', { provider: restored.providerId, thinkingLevel: restored.thinkingLevel });
  // G1-30: selection mode toggles rows instead of navigating; cancel leaves the list intact.
  await page.getByRole("button", { name: "批量选择任务" }).click();
  const bulkRows = page.locator(".sidebar__conv");
  await bulkRows.first().click(); await bulkRows.nth(1).click();
  await page.getByText("已选 2 项").waitFor();
  await page.screenshot({ path: 'release/ui-batch-select.png' });
  await page.getByRole("region", { name: "批量操作" }).getByRole("button", { name: "取消" }).click();
  await page.getByText("已选 2 项").waitFor({ state: "hidden" });
  checkpoint('sidebar batch selection counts rows without navigating', {});
  // G1-15: a workspace file shows up under + → 引用对话中的文件.
  await writeFile(join(init.cwd, 'ui-reference.md'), '# reference\n');
  await page.getByRole('button', { name: '添加', exact: true }).click();
  const referenceRow = page.locator('.iam-item').filter({ hasText: '引用对话中的文件' });
  await referenceRow.hover();
  await hoverUntil(referenceRow, page.getByText('ui-reference.md', { exact: true }));
  await page.screenshot({ path: 'release/ui-reference-menu.png' });
  await page.keyboard.press('Escape');
  checkpoint('reference menu lists a workspace file', {});
  await runArtifactFlows({ page, app, call, checkpoint, writeFile, join, init, persisted, assert });
  // 后续的「更多」菜单步骤复用同一个触发器。
  const more = page.getByRole('button', { name: /更多.*文件/ });
  await more.hover(); await page.getByRole('menuitem', { name: '策略设置', exact: true }).click();
  await page.getByText('本地策略预览，尚未强制执行', { exact: true }).waitFor();
  checkpoint('policy clearly states local preview without enforcement', {});
  await more.hover(); await page.getByRole('menuitem', { name: '用量统计', exact: true }).click();
  await page.getByText('数据来自本机各任务的真实用量（含缓存读取）。阈值只作提醒，不会阻止发送；费用按模型定价估算。', { exact: true }).waitFor();
  checkpoint('quota clearly states reminder rather than send enforcement', {});
  await more.hover(); await page.getByRole('menuitem', { name: '通知渠道', exact: true }).click();
  await page.getByText('渠道由主进程发送：审批请求、后台任务完成与失败都会推送到已启用的渠道。', { exact: true }).waitFor();
  checkpoint('notification channels state host-side delivery for enabled channels', {});
  // 20261202-buddy：资料库记忆页左基线与三个页签的内边距叠加。
  await assertLibraryAlignment({ page, assert, checkpoint });

  await runAutomationFlows({ page, call, checkpoint, assert, init });

  // G4-3: 外部会话导入向导 —— 扫描真实草稿文件，预览后导入成工作区 Markdown。
  const chatgptExport = join(temp, 'chatgpt-export.json');
  await writeFile(chatgptExport, JSON.stringify([{
    id: 'c1', title: '季度复盘', update_time: 1700000000,
    mapping: {
      a: { message: { author: { role: 'user' }, content: { content_type: 'text', parts: ['帮我看下进度'] } } },
      b: { message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: ['进度如下…'] } } },
    },
  }]));
  // B0-3：设置开在独立窗口（holistic 宿主）；浏览器/旧宿主回退到遮罩。后续断言用返回的 page。
  const importSettings = await openSettings({ app, page, section: '数据管理' });
  const importPage = importSettings.page;
  await importPage.getByText('导入外部会话', { exact: true }).waitFor({ timeout: 15000 });
  await importPage.getByRole('textbox', { name: '会话导出文件路径' }).fill(chatgptExport);
  await importPage.getByRole('button', { name: '读取', exact: true }).click();
  await importPage.getByText('季度复盘', { exact: true }).waitFor({ timeout: 15000 });
  await importPage.getByText('ChatGPT 导出', { exact: true }).waitFor();
  await importPage.screenshot({ path: 'release/ui-import-conversations.png' });
  await importPage.getByRole('button', { name: /导入 1 个会话/ }).click();
  await importPage.getByText(/已导入 1 个会话到工作区/).waitFor({ timeout: 20000 });
  const imported = await readdir(init.cwd).catch(() => []);
  const importedFile = imported.find((name) => name.startsWith('季度复盘') && name.endsWith('.md'));
  assert.ok(importedFile, 'the imported conversation is written as markdown');
  const importedText = await readFile(join(init.cwd, importedFile), 'utf8');
  assert.match(importedText, /## 用户/);
  checkpoint('an external conversation imports as workspace markdown', { file: importedFile, separateWindow: importSettings.separate });
  await closeSettings({ mainPage: page, settingsPage: importPage, separate: importSettings.separate });

  // B0-3：先把主窗口切回一个带输入框的对话视图，否则前置的自动化面板没有 composer，
  // 会让「设置独立窗打开后主窗口输入框仍可见」的断言误判。
  await page.getByRole('button', { name: '新建任务', exact: true }).first().click();
  await page.locator('.wb-composer__input').first().waitFor({ state: 'visible', timeout: 15000 });

  // G2-4: the security centre lists the installed skills and can review them statically.
  const securitySettings = await openSettings({ app, page, section: '安全中心' });
  const settingsPage = securitySettings.page;
  // B0-3 验收：设置独立窗口打开时，主窗口对话仍可见、输入框仍可编辑。
  assert.ok(securitySettings.separate, '设置应在独立窗口打开（B0-3）');
  assert.equal(await page.locator('.wb-composer__input').first().isVisible(), true, '主窗口输入框仍然可见');
  assert.equal(await page.locator('.wb-composer__input').first().isEditable(), true, '主窗口输入框仍可编辑');
  await settingsPage.getByText('受保护路径', { exact: true }).waitFor({ timeout: 15000 });
  await settingsPage.getByRole('tab', { name: '技能审查' }).click();
  await settingsPage.getByText('技能安全审查', { exact: true }).waitFor({ timeout: 15000 });
  // 平台工具策略 (UP-3.2) 在「工具管控」页签里：切回去再断言。
  await settingsPage.locator('.sec-tabs').getByRole('tab').filter({ hasText: '工具管控' }).click();
  const policyCard = settingsPage.getByLabel('平台工具策略');
  await policyCard.waitFor({ timeout: 15000 });
  await policyCard.scrollIntoViewIfNeeded().catch(() => {});
  const policyText = (await policyCard.innerText()).replace(/\s+/g, ' ');
  assert.ok(policyText.includes('真实交易'), 'platform deny is shown in the security centre');
  await settingsPage.screenshot({ path: 'release/ui-tool-policy.png' });
  checkpoint('the security centre shows the platform tool policy (UP-3.2)', { text: policyText.slice(0, 60) });
  await settingsPage.screenshot({ path: 'release/ui-security-skills.png' });
  checkpoint('the security centre shows the tool rules and the skill review card', {});

  await runSettingsFlows({ page: settingsPage, assert, checkpoint });
  // G2-1: five sections, keyboard reachable; the sandbox policy is editable for real.
  // 只看安全中心自己的 tablist（页面上可能还挂着别的页签）。
  const secTabs = settingsPage.locator('.sec-tabs').getByRole('tab');
  const tabNames = await secTabs.allInnerTexts();
  assert.deepEqual(tabNames, ['工具管控', '沙箱与网络', '技能审查', '审计日志', '系统授权']);
  await secTabs.filter({ hasText: '沙箱与网络' }).click();
  await settingsPage.getByText('沙箱与网络策略', { exact: true }).waitFor();
  const fileInput = settingsPage.getByPlaceholder('允许写入的路径片段，例如 /work/output');
  await fileInput.fill('/work/output');
  const fileGroup = settingsPage.locator('.sec-sandbox__group').first();
  await fileGroup.getByRole('button', { name: '添加' }).click();
  await settingsPage.waitForFunction(() => document.body.innerText.includes('/work/output'), undefined, { timeout: 10000 });
  await secTabs.filter({ hasText: '审计日志' }).click();
  await settingsPage.getByText('审计日志', { exact: true }).first().waitFor();
  await settingsPage.screenshot({ path: 'release/ui-security-audit.png' });
  await secTabs.filter({ hasText: '系统授权' }).click();
  await settingsPage.getByText('麦克风', { exact: true }).waitFor();
  checkpoint('the security centre exposes the sandbox policy and the audit log', { tabs: tabNames });
  await closeSettings({ mainPage: page, settingsPage, separate: securitySettings.separate });

  // G1-17: 设计风格 chip sits after the model selector and lands in the prompt as a
  // prefix. This runs last because it opens a new task, which resets the current
  // session's model to the home default.
  await page.getByRole('button', { name: '新建任务', exact: true }).first().click();
  await page.getByRole('tab', { name: '设计创意' }).click();
  // §9.1: 设计样式 chip 现收进「会话设置」胶囊，先展开。
  await setSettingsOpen(true);
  const styleChip = page.getByRole('button', { name: /设计风格：/ });
  await styleChip.waitFor({ timeout: 15000 });
  await styleChip.click();
  await page.getByRole('option', { name: /专业严谨/ }).click();
  await page.getByRole('button', { name: '设计风格：专业严谨' }).waitFor();
  await page.screenshot({ path: 'release/ui-status-chip.png' });
  await setSettingsOpen(false);
  const styleRequest = requests.length + 1;
  await send('check fixture design style');
  await waitForRequestCount(styleRequest);
  const styleContent = requests.at(-1).input.messages.findLast(message => message.role === 'user')?.content;
  const styleText = typeof styleContent === 'string'
    ? styleContent
    : Array.isArray(styleContent)
      ? styleContent.filter(part => part.type === 'text').map(part => part.text).join('\n')
      : '';
  assert.match(styleText, /【风格：专业严谨】/);
  // The chip lives on the home design scene only; the chat composer has no status chip.
  await page.locator('.msg--user').first().waitFor({ timeout: 15000 });
  const bubbleText = await page.locator('.msg--user').first().innerText();
  assert.ok(!bubbleText.includes('【风格：'), 'the style prefix stays out of the user bubble');
  assert.equal(await page.getByRole('button', { name: /设计风格：/ }).count(), 0);
  checkpoint('the design-style chip writes its prefix into the prompt but not the bubble', { prefix: '【风格：专业严谨】', bubble: bubbleText.trim() });

  // WorkBuddy chat input (real app, 1440×900): a 16px hairline card whose main area
  // stays transparent (`.cr-input-box__main{background:0 0}`), a 15px editor, the
  // WorkBuddy placeholder, and a filled round send button with a white arrow.
  const composerSkin = await page.evaluate(() => {
    const card = document.querySelector('.wb-composer');
    const slot = document.querySelector('.wb-composer__main');
    const input = document.querySelector('.wb-composer__input');
    const send = document.querySelector('.wb-composer__send');
    const sendStyle = send ? getComputedStyle(send) : null;
    const inputStyle = input ? getComputedStyle(input) : null;
    return {
      cardRadius: card ? getComputedStyle(card).borderRadius : '',
      cardWidth: card ? Math.round(card.getBoundingClientRect().width) : 0,
      viewport: window.innerWidth,
      slotFill: slot ? getComputedStyle(slot).backgroundColor : '',
      slotGradient: slot ? getComputedStyle(slot).backgroundImage : '',
      sendFill: sendStyle?.backgroundColor ?? '',
      sendSize: sendStyle ? [sendStyle.width, sendStyle.height] : [],
      sendRadius: sendStyle?.borderRadius ?? '',
      inputFont: inputStyle?.fontSize ?? '',
      inputLineHeight: inputStyle?.lineHeight ?? '',
      placeholder: input?.getAttribute('placeholder') ?? '',
      tray: !!document.querySelector('.wb-composer-tray--chat'),
      permissionInCard: !!document.querySelector('.wb-composer__footer .permission-picker'),
      permissionBelow: !!document.querySelector('.wb-composer-meta--permission .permission-picker'),
      modelProviderShown: (() => {
        const provider = document.querySelector('.wb-composer__footer .model-selector__selected-provider');
        return provider ? getComputedStyle(provider).display !== 'none' : false;
      })(),
    };
  });
  // 2026-12-03 对齐新版 WorkBuddy 聊天输入区：灰托盘里的无边框圆角卡，权限行在卡片下方。
  assert.match(composerSkin.cardRadius, /^20px/);
  assert.equal(composerSkin.tray, true, '聊天页输入卡应包在 .wb-composer-tray--chat 托盘里');
  assert.equal(composerSkin.permissionInCard, false, '权限选择器不再挤在卡片底栏');
  assert.equal(composerSkin.permissionBelow, true, '权限选择器应落在卡片下方');
  assert.equal(composerSkin.modelProviderShown, false, '底栏只显示模型名，provider 全名留在菜单里');
  // WorkBuddy's chat card is exactly 800px wide, centred in the content area.
  assert.equal(composerSkin.cardWidth, 800);
  assert.equal(composerSkin.slotFill, 'rgba(0, 0, 0, 0)');
  assert.equal(composerSkin.slotGradient, 'none');
  assert.equal(composerSkin.inputFont, '15px');
  assert.ok(composerSkin.placeholder.startsWith('今天帮你做些什么？'), `placeholder 应以「今天帮你做些什么？」开头，实测「${composerSkin.placeholder}」`);
  // 旧布局：空输入时发送键常驻但禁用（回退 §9.1 的「空态不渲染」）。
  assert.equal(composerSkin.sendSize.length, 2, '空输入也应渲染发送键');
  assert.equal(await page.locator('.wb-composer__send').isDisabled(), true, '空输入发送键应禁用');
  // 有内容后出现 32px 圆形发送键，填充为近黑（#000000e6）。
  await page.locator('.wb-composer__input').fill('对齐检查');
  await page.waitForFunction(() => {
    const send = document.querySelector('.wb-composer__send');
    return !!send && getComputedStyle(send).backgroundColor === 'rgba(0, 0, 0, 0.9)';
  }, undefined, { timeout: 10000 });
  const sendSkin = await page.evaluate(() => {
    const send = document.querySelector('.wb-composer__send');
    const s = send ? getComputedStyle(send) : null;
    return { sendFillReady: s?.backgroundColor ?? '', sendSize: s ? [s.width, s.height] : [], sendRadius: s?.borderRadius ?? '' };
  });
  assert.equal(sendSkin.sendFillReady, 'rgba(0, 0, 0, 0.9)');
  assert.deepEqual(sendSkin.sendSize, ['32px', '32px']);
  assert.equal(sendSkin.sendRadius, '50%');
  await page.screenshot({ path: 'release/ui-composer.png' });
  await page.locator('.wb-composer__input').fill('');
  checkpoint('the chat composer matches the WorkBuddy input skin', { ...composerSkin, ...sendSkin });

  // WorkBuddy home: the gradient input slot lives on the home composer only.
  await page.getByRole('button', { name: '新建任务', exact: true }).first().click();
  await page.locator('.wb-composer--home').waitFor({ timeout: 15000 });
  const homeSkin = await page.evaluate(() => {
    const slot = document.querySelector('.wb-composer--home .wb-composer__main');
    return { gradient: slot ? getComputedStyle(slot).backgroundImage : '' };
  });
  assert.match(homeSkin.gradient, /linear-gradient/);
  // B0-9：侧栏导航项 32px / r8 / 14px；首页输入卡编辑区行高 26px、发送键 32px；中文字体苹方优先。
  const b09 = await page.evaluate(() => {
    const nav = document.querySelector('.sidebar__nav-item');
    const input = document.querySelector('.wb-composer--home .wb-composer__input');
    const send = document.querySelector('.wb-composer--home .wb-composer__send');
    const navStyle = nav ? getComputedStyle(nav) : null;
    const inputStyle = input ? getComputedStyle(input) : null;
    const sendStyle = send ? getComputedStyle(send) : null;
    return {
      navHeight: navStyle?.height ?? '',
      navRadius: navStyle?.borderRadius ?? '',
      navFont: navStyle?.fontSize ?? '',
      inputLineHeight: inputStyle?.lineHeight ?? '',
      sendSize: sendStyle ? [sendStyle.width, sendStyle.height] : [],
      bodyFont: getComputedStyle(document.body).fontFamily,
    };
  });
  assert.equal(b09.navHeight, '32px');
  assert.match(b09.navRadius, /^8px/);
  assert.equal(b09.navFont, '14px');
  assert.equal(b09.inputLineHeight, '26px');
  assert.deepEqual(b09.sendSize, ['32px', '32px']);
  assert.ok(b09.bodyFont.startsWith('"PingFang SC"') || b09.bodyFont.startsWith('PingFang SC'), `中文字体应苹方优先，实测 ${b09.bodyFont}`);
  await page.screenshot({ path: 'release/ui-composer-home.png' });
  checkpoint('B0-9 numbers: nav 32/r8/14, home input line-height 26, send 32, PingFang first', b09);
  // 20261202-buddy C3-1：首页权限模式的紧凑态不能只剩一个孤立图标。
  await assertCompactPermission({ page, assert, checkpoint });
  // 20261128-ui §7.6: a tool row expands in place; the right panel never opens for it.
  {
    const priorMode = await call('permission_mode_get').catch(() => null);
    await call('permission_mode_set', { mode: 'always-approve' });
    await send('__TOOL_FIXTURE__ 列一下目录');
    const trustAgain = page.getByRole('button', { name: '信任', exact: true });
    if (await trustAgain.isVisible().catch(() => false)) await trustAgain.click();
    await page.getByText('fixture tool done', { exact: true }).first().waitFor({ timeout: 20000 });
    // §7.1: a finished turn folds its process into one activity line; let the 600ms
    // auto-collapse settle, then open it manually (manual open is not auto-collapsed).
    const lastTurn = page.locator('.turn').last();
    const collapsedHead = lastTurn.locator('.activityline__head[aria-expanded="false"]').first();
    await collapsedHead.waitFor({ state: 'visible', timeout: 10000 });
    await collapsedHead.click();
    const row = lastTurn.locator('.toolrow__main').first();
    await row.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await row.getAttribute('aria-expanded'), 'false');
    // Opening the fold plays a short reveal (translate); measure once it has settled.
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));
    const topBefore = await row.evaluate((el) => el.getBoundingClientRect().top);
    const scrollBefore = await page.evaluate(() => { const s = document.querySelector('.chatview__scroll'); const r = document.querySelector('.toolrow__main'); const chain = []; for (let e = r; e && !e.classList.contains('chatview__inner'); e = e.parentElement) chain.push(e.className.split(' ')[0] + ':' + Math.round(e.getBoundingClientRect().top) + '/' + Math.round(e.getBoundingClientRect().height)); return { top: s?.scrollTop, h: s?.scrollHeight, chain }; });
    await row.click();
    const detail = page.locator('[data-tool-detail]').first();
    await detail.waitFor({ state: 'visible', timeout: 5000 });
    const topAfter = await row.evaluate((el) => el.getBoundingClientRect().top);
    const inline = await page.evaluate(() => {
      const d = document.querySelector('[data-tool-detail]');
      const r = d?.getBoundingClientRect();
      return { benchOpen: !!document.querySelector('.bench'), height: r ? Math.round(r.height) : 0, maxHeight: d ? getComputedStyle(d).maxHeight : '', insideChat: !!d?.closest('.turn') };
    });
    assert.equal(inline.benchOpen, false, 'expanding a tool must not open the right panel');
    assert.equal(inline.insideChat, true);
    assert.equal(inline.maxHeight, '320px');
    const scrollAfter = await page.evaluate(() => { const s = document.querySelector('.chatview__scroll'); const r = document.querySelector('.toolrow__main'); const chain = []; for (let e = r; e && !e.classList.contains('chatview__inner'); e = e.parentElement) chain.push(e.className.split(' ')[0] + ':' + Math.round(e.getBoundingClientRect().top) + '/' + Math.round(e.getBoundingClientRect().height)); return { top: s?.scrollTop, h: s?.scrollHeight, chain }; });
    assert.ok(Math.abs(topAfter - topBefore) <= 2, `the clicked row must stay put (moved ${topAfter - topBefore}px) ${JSON.stringify({ scrollBefore, scrollAfter })}`);
    assert.equal(await row.getAttribute('aria-expanded'), 'true');
    await page.screenshot({ path: 'release/ui-tool-inline.png' });
    if (typeof priorMode === 'string') await call('permission_mode_set', { mode: priorMode }).catch(() => {});
    checkpoint('a tool row expands its detail in place without opening the right panel (§7.6)', { ...inline, shift: topAfter - topBefore });
  }
  // 20261128-ui §10.3: inline chat HTML runs on ob-preview://inline in an allow-scripts sandbox,
  // reports its height, cannot reach the app and cannot use the network.
  {
    const probe = await page.evaluate(async () => {
      const html = '<!doctype html><html><head><title>p</title></head><body style="margin:0"><div style="height:300px">sandbox</div><script>'
        + 'var r;try{r=parent.document?"leak":"none"}catch(e){r="blocked"}console.error("parent:"+r);'
        + 'fetch("https://example.com/").then(function(){console.error("net:open")},function(){console.error("net:blocked")});</script></body></html>';
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.style.cssText = 'position:fixed;left:-2000px;top:0;width:400px;height:100px';
      const got = { heights: [], texts: [] };
      const done = new Promise((resolve) => {
        const timer = setTimeout(resolve, 8000);
        window.addEventListener('message', (e) => {
          if (e.source !== frame.contentWindow || e.data?.source !== 'ob-sandbox') return;
          if (e.data.type === 'height') got.heights.push(e.data.height);
          if (e.data.type === 'console') got.texts.push(e.data.text);
          if (got.heights.length && got.texts.length >= 2) { clearTimeout(timer); resolve(); }
        });
      });
      frame.src = 'ob-preview://inline/doc?html=' + encodeURIComponent(html);
      document.body.append(frame);
      await done;
      frame.remove();
      return got;
    });
    assert.ok(probe.heights.some((h) => h >= 300), `inline frame must report its height (${probe.heights})`);
    assert.ok(probe.texts.includes('parent:blocked'), `the sandbox must not reach the app (${probe.texts})`);
    assert.ok(probe.texts.includes('net:blocked'), `the sandbox must not reach the network (${probe.texts})`);
    checkpoint('inline HTML runs in the ob-preview sandbox: height reported, app and network blocked (§10.3)', probe);
  }
  // 20261128-ui §10.1: files the turn created are previewed right in the chat.
  {
    const priorMode = await call('permission_mode_get').catch(() => null);
    await call('permission_mode_set', { mode: 'always-approve' });
    // The security-centre step above leaves a /work/output write allowlist; lift it for this turn.
    const priorPolicy = await call('security_policy_get').catch(() => null);
    if (priorPolicy) await call('security_policy_set', { ...priorPolicy, fileWriteAllow: [] });
    await send('__ARTIFACT_FIXTURE__ 写两个文件');
    const trustAgain = page.getByRole('button', { name: '信任', exact: true });
    if (await trustAgain.isVisible().catch(() => false)) await trustAgain.click();
    await page.getByText('fixture artifacts done', { exact: true }).first().waitFor({ timeout: 30000 });
    const mdCard = page.locator('[data-inline-artifact$="ui-inline.md"]').last();
    await mdCard.getByRole('heading', { name: '内联预览' }).waitFor({ timeout: 15000 }).catch(async (error) => {
      await page.locator('.turn__fold').last().click().catch(() => {});
      await page.waitForTimeout(500);
      await page.locator('.turn').last().locator('.toolrow__main').first().click().catch(() => {});
      await page.waitForTimeout(500);
      const dom = await page.evaluate(() => ({
        cards: [...document.querySelectorAll('[data-inline-artifact]')].map((el) => el.getAttribute('data-inline-artifact')),
        rows: [...document.querySelectorAll('.artifact-card__name')].map((el) => el.textContent),
        tools: [...document.querySelectorAll('.toolrow__main')].slice(-3).map((el) => el.textContent),
        last: [...document.querySelectorAll('.turn')].at(-1)?.textContent?.slice(0, 400),
        lastTools: [...([...document.querySelectorAll('.turn')].at(-1)?.querySelectorAll('.toolrow') ?? [])].map((el) => el.textContent),
        detail: document.querySelector('[data-tool-detail]')?.textContent?.slice(0, 600),
        artifactTurn: !![...document.querySelectorAll('.turn')].at(-1)?.querySelector('.artifact-turn, .artifact-cards'),
      }));
      throw new Error(`no inline preview: ${JSON.stringify(dom)} (${error.message})`);
    });
    const htmlCard = page.locator('[data-inline-artifact$="ui-inline.html"]').last();
    const frame = htmlCard.locator('iframe[data-sandbox-frame]');
    await frame.waitFor({ timeout: 15000 });
    await htmlCard.frameLocator('iframe[data-sandbox-frame]').locator('#hi').waitFor({ timeout: 15000 });
    const inline = await page.evaluate(() => {
      const card = [...document.querySelectorAll('[data-inline-artifact]')].filter((el) => el.getAttribute('data-inline-artifact').endsWith('ui-inline.html')).at(-1);
      const f = card?.querySelector('iframe');
      return {
        cards: document.querySelectorAll('[data-inline-artifact]').length,
        sandbox: f?.getAttribute('sandbox'),
        src: f?.getAttribute('src')?.slice(0, 19),
        stage: Math.round(card?.querySelector('.inline-artifact__stage')?.getBoundingClientRect().height ?? 0),
        benchOpen: !!document.querySelector('.bench'),
        insideTurn: !!card?.closest('.turn'),
      };
    });
    assert.ok(inline.cards >= 2, 'both new files get an inline preview card');
    assert.equal(inline.sandbox, 'allow-scripts');
    assert.equal(inline.src, 'ob-preview://local/');
    assert.equal(inline.stage, 360);
    assert.equal(inline.benchOpen, false, 'inline previews must not open the right panel');
    assert.equal(inline.insideTurn, true);
    await htmlCard.scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'release/ui-inline-artifact.png' });
    // 代码视图就地切换。
    await htmlCard.getByRole('tab', { name: '代码' }).click();
    await frame.waitFor({ state: 'detached', timeout: 5000 });
    await htmlCard.getByText('内联 HTML').first().waitFor({ timeout: 5000 });
    await htmlCard.getByRole('tab', { name: '预览' }).click();
    if (typeof priorMode === 'string') await call('permission_mode_set', { mode: priorMode }).catch(() => {});
    if (priorPolicy) await call('security_policy_set', priorPolicy).catch(() => {});
    checkpoint('new files of a turn are previewed inline; html runs in the sandbox (§10.1)', inline);
  }
  // 应用平台 (UP-7.1)：本地 fixture 应用 → 应用卡/场景 → 数据卡 + 推荐卡 → 不用了 → 治理提醒。
  await runAppFlows({ page, call, checkpoint, assert, profile });
  // 20261128-ui wave2：§7.1/7.2/7.3/7.4/7.5/7.7、§8、§9.1/9.2、§10.1/10.2/10.5/10.6、§11/12 专项走查。
  // 加一个总时限，避免某个卡死的渲染进程把整轮走查拖住（超时即失败并落 failed.json）。
  await Promise.race([
    runWave2Flows({ app, page, call, checkpoint, assert, send, waitForRequestCount, requests, releaseHeld: () => fixtureServer.releaseHeld() }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('wave2 flows timed out after 480s')), 480000)),
  ]);
  await runPluginFlows({ page, assert, checkpoint });
  await runCreatorFlows({ page, assert, checkpoint });
  const ipcAudit = await app.evaluate(() => globalThis.__ipcAudit);
  assert.deepEqual(consoleErrors, []);
  await writeFile('release/electron-ui-check.json', JSON.stringify({ mode: 'Electron bootstrap imports supplied main in isolated profile; not installation verification', main, artifact, artifactSha256, profile, checks, ipcAudit, requestSummary: requests.map(({ provider, model, input }) => ({ provider, model, reasoningEffort: input.reasoning_effort, imageCount: input.messages.flatMap(message => Array.isArray(message.content) ? message.content : []).filter(part => part.type === 'image_url').length })), screenshot: 'release/electron-ui-check.png', consoleErrors }, null, 2));
  console.log('ELECTRON_UI_PASS', checks.length, 'release/electron-ui-check.json');
} catch (error) {
  if (page) { await page.screenshot({ path: 'release/electron-ui-check-failed.png' }).catch(() => {}); console.error('UI_BODY', await page.locator('body').innerText().catch(() => 'unavailable')); }
  await writeFile('release/electron-ui-check-failed.json', JSON.stringify({ main, profile, checks, message: String(error), consoleErrors }, null, 2));
  throw error;
} finally {
  await app?.close().catch(() => {});
  fixtureServer.server.closeAllConnections(); await new Promise(resolve => fixtureServer.server.close(resolve));
  await gatewayFixture.close();
}
