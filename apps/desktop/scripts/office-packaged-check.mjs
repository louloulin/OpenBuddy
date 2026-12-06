// OF-6：打包应用离线验收（XLSX 打开 → 编辑 → 保存 → 重开 → 还原 → 外部冲突取消）。
// 复用 electron-ui-check 的隔离 profile + 打包 file:// 引导方式，导入 asar 内的主进程。
import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { startFakeGateway } from './lib/fake-gateway.mjs';

const require = createRequire(import.meta.url);
const main = resolve(process.argv.find((arg) => arg.startsWith('--main='))?.slice(7)
  ?? 'release/mac-arm64/OpenBuddy.app/Contents/Resources/app.asar/dist-electron/main.js');
const fixture = resolve('packages/services/test/fixtures/xlsx-sample.xlsx');
// 浏览器扩展 host.sock 的 unix socket 路径必须 < 104 字节，系统临时目录太长。
const temp = await mkdtemp('/tmp/of6-');
const profile = join(temp, 'profile');
const harness = join(temp, 'bootstrap');
await mkdir(profile);
await mkdir(harness);
await mkdir('release', { recursive: true });
await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-of6', main: 'bootstrap.cjs' }));
await writeFile(join(harness, 'bootstrap.cjs'), `
const {app}=require('electron');
app.setPath('userData',${JSON.stringify(profile)});
Object.defineProperty(app,'isPackaged',{get:()=>true});
import(${JSON.stringify(pathToFileURL(main).href)}).catch(e=>{console.error(e);app.exit(1)});
`);

const gatewayFixture = await startFakeGateway();
const gatewayPort = gatewayFixture.port;
const checks = [];
const checkpoint = (name, evidence) => { checks.push({ name, evidence }); console.log('OF6_CHECK', name, JSON.stringify(evidence)); };

let app, page;
const call = (command, payload = {}) => page.evaluate(({ command, payload }) => window.openbuddy.invoke(command, payload), { command, payload });

async function launch() {
  const startedAt = Date.now();
  app = await electron.launch({
    executablePath: require('electron'),
    args: [harness],
    env: {
      ...process.env,
      OPENBUDDY_SMOKE_TEST: '0',
      OPENBUDDY_DEFAULT_APPS: 'off',
      OPENBUDDY_GATEWAY_URL: `http://127.0.0.1:${gatewayPort}`,
      OPENBUDDY_GATEWAY_ADMIN_TOKEN: 'of6-admin',
      OPENBUDDY_GATEWAY_AGENT_TOKEN: 'of6-agent',
    },
    timeout: 30000,
  });
  page = await app.firstWindow();
  await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
  checkpoint('packaged asar boots and renders the composer', { firstScreenMs: Date.now() - startedAt, main });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile, 'isolated profile');
}

async function setSettingsOpen(open) {
  const trigger = page.getByTestId('composer-settings-trigger');
  if (!(await trigger.isVisible().catch(() => false))) return;
  const expanded = (await trigger.getAttribute('aria-expanded')) === 'true';
  if (open !== expanded) await trigger.click();
}
async function choose(label) {
  await setSettingsOpen(true);
  await page.getByRole('button', { name: /^选择模型：/ }).click();
  await page.getByRole('searchbox', { name: '搜索模型或提供商' }).fill(label);
  await page.getByRole('group', { name: label, exact: true }).getByRole('option').click();
  await setSettingsOpen(false);
}
async function openInWorkbench() {
  const expand = page.getByRole('button', { name: '展开右侧栏' });
  if (await expand.isVisible().catch(() => false)) await expand.click();
  await page.getByRole('tab', { name: '文件' }).click();
  await page.getByText('of6-sample.xlsx', { exact: true }).first().click();
  await page.locator('.bench-viewer__name').first().waitFor({ timeout: 20000 });
  await page.locator('.bench-viewer').getByRole('button', { name: '编辑', exact: true }).click();
  await page.locator('.sheet-editor').waitFor({ timeout: 20000 });
}

async function cellButton(ref) {
  const match = /^([A-Z]+)(\d+)$/.exec(ref);
  const col = match[1].charCodeAt(0) - 65;
  const row = Number(match[2]) - 1;
  return page.locator('.sheet-editor__table tbody tr').nth(row).locator('td').nth(col).locator('button');
}

async function editCell(ref, value) {
  await (await cellButton(ref)).click();
  const input = page.getByRole('textbox', { name: `编辑 ${ref}` });
  await input.waitFor({ timeout: 10000 });
  await input.fill(value);
  await input.press('Enter');
}

async function reloadViewer() {
  await page.getByRole('button', { name: '收起右侧栏' }).click().catch(() => {});
  await openInWorkbench();
}

try {
  await launch();
  // 建一个真实会话（走 UI 发送），后续产物编辑需要 sessionId。
  await call('providers_save_provider', { provider: { id: 'fixture-a', providerKind: 'custom', label: 'Fixture A', baseUrl: `http://127.0.0.1:${gatewayPort}/a/v1`, apiBackend: 'chat_completions', authScheme: 'bearer', apiKey: 'local-fixture-only' } });
  await call('providers_save_model', { model: { providerId: 'fixture-a', modelId: 'shared-model', name: 'Shared fixture', reasoning: true, input: ['text', 'image'], contextWindow: 32000, maxTokens: 1024 } });
  await choose('Fixture A');
  await page.locator('.wb-composer__input').fill('hello');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.wb-composer__send--stop'), undefined, { timeout: 45000 });

  const init = await call('agent_init');
  const target = join(init.cwd, 'of6-sample.xlsx');
  await copyFile(fixture, target);

  // 1) 打开：真实 workbench 文件页签 → SheetEditor。
  await openInWorkbench();
  assert.equal(await (await cellButton('A2')).innerText(), '10', 'fixture A2 初始为 10');
  checkpoint('xlsx opens in the workbench editor', { path: target });

  // 2) 编辑并保存（带 expectedHash，走 artifact_edit_cells）。
  await editCell('A2', '15');
  await page.getByText('未保存 1 处').waitFor();
  await page.locator('.sheet-editor').getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText('已保存到表格').waitFor({ timeout: 20000 });
  await page.screenshot({ path: 'release/of6-xlsx-saved.png' });
  await copyFile(target, 'release/of6-edited.xlsx');
  checkpoint('cell edit saves through the packaged host', { cell: 'A2', value: '15' });

  // 3) 重开：折叠/展开侧栏重新读取，A2 应为 15。
  await reloadViewer();
  assert.equal(await (await cellButton('A2')).innerText(), '15', '重开后读到已保存值');
  await page.locator('.sheet-editor').getByRole('button', { name: '关闭', exact: true }).click();

  // 4) 版本历史还原（回滚）：还原到这次「你的编辑」之前，A2 回到 10。
  await page.getByRole('button', { name: '更多操作' }).last().click();
  await page.getByRole('menuitem', { name: '版本历史', exact: true }).click();
  const record = page.locator('.bench-version').filter({ hasText: '你的编辑' }).first();
  await record.waitFor({ timeout: 15000 });
  await record.getByRole('button', { name: '还原到此前' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '还原', exact: true }).click();
  await page.getByText('已还原').waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: '← 返回预览' }).click();
  await page.locator('.bench-viewer').getByRole('button', { name: '编辑', exact: true }).click();
  await page.locator('.sheet-editor').waitFor({ timeout: 15000 });
  assert.equal(await (await cellButton('A2')).innerText(), '10', '还原后回到 10');
  checkpoint('version history restores the pre-edit content', { cell: 'A2', value: '10' });

  // 5) 外部冲突：磁盘被别处改成 15，界面里再改 99 保存 → stale_file，草稿不落地。
  await copyFile('release/of6-edited.xlsx', target);
  await editCell('A2', '99');
  await page.locator('.sheet-editor').getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText(/已被外部修改/).waitFor({ timeout: 15000 });
  await page.screenshot({ path: 'release/of6-stale-file.png' });
  checkpoint('external modification refuses the stale save', {});

  // 6) 取消后重开：看到外部内容 15，99 没有被写入。
  await reloadViewer();
  assert.equal(await (await cellButton('A2')).innerText(), '15', '冲突后重开显示外部内容');
  const reread = await call('read_file_base64', { path: target, maxBytes: 16 * 1024 * 1024 });
  await writeFile('release/of6-after-conflict.xlsx', Buffer.from(reread, 'base64'));
  await page.screenshot({ path: 'release/of6-reopened.png' });
  checkpoint('stale draft is discarded and external content is shown', { cell: 'A2', value: '15' });

  await writeFile('release/of6-check.json', JSON.stringify({ checks, main, profile }, null, 2));
  console.log('OF6_PASS', checks.length);
  await app.close().catch(() => {});
} catch (error) {
  await writeFile('release/of6-check-failed.json', JSON.stringify({ checks, message: String(error), stack: error?.stack }, null, 2)).catch(() => {});
  console.error(error);
  await app?.close().catch(() => {});
  process.exitCode = 1;
} finally {
  await gatewayFixture.close();
}
