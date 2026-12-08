import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile, readFile, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/**
 * Obsidian 式知识库（KB-6）实机验收 + 截图。
 *
 *   node apps/desktop/scripts/kb6-library-shots.mjs
 *
 * 真机 Electron + 隔离 profile，验证：
 *  1) 选库后笔记就是磁盘上的真实 .md（路径即身份，支持子目录 / 中文名）；
 *  2) 文件树 / 编辑器 / 预览 / 大纲 / 反链 四处都在；
 *  3) 正文里的 [[wikilink]] 生成反链，预览里可点；
 *  4) 外部改动后保存给冲突提示，不静默覆盖；
 *  5) 库内检索命中；旧隐藏库可一键导入；
 *  6) 截图：工作区、预览、冲突、导入。
 */
const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);
const repo = resolve('.');
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'kb6-'));
const profile = join(temp, 'profile');
const vault = join(temp, '我的研究库');
const harness = join(temp, 'bootstrap');
await mkdir(profile, { recursive: true });
await mkdir(join(vault, '研报', '贵州茅台'), { recursive: true });
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });

// 预置一个像样的库：子目录 + 中文文件名 + 双链 + front matter。
await writeFile(join(vault, '渠道纪要.md'), `# 渠道纪要

## 库存

渠道库存降至 **1.5 个月**，批价企稳。见 [[研报/贵州茅台/2025年报]]。

标签：#白酒 #渠道
`, 'utf8');
await writeFile(join(vault, '研报', '贵州茅台', '2025年报.md'), `---
ticker: 600519.SH
aliases: [茅台年报]
---

# 贵州茅台 2025 年报

## 业绩

营收同比 +12%，毛利率 91%。

## 渠道

经销商库存 1.5 个月，动销转正。参见 [[渠道纪要]]。
`, 'utf8');

await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-kb6-shots', main: 'bootstrap.cjs' }));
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
const pageErrors = [];
page.on('pageerror', (e) => { pageErrors.push(String(e)); console.log('PAGEERROR', String(e).slice(0, 200)); });
const call = (command, payload = {}) =>
  page.evaluate(({ command, payload }) => window.openbuddy.invoke(command, payload), { command, payload });
const rejects = async (command, payload, pattern) => {
  try {
    await call(command, payload);
    return false;
  } catch (e) {
    return pattern.test(String(e));
  }
};

const fail = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
  if (!ok) fail.push(name);
};

await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });

// ---- 1. 选库前：引导页 ----
/** 从「更多」菜单打开本地知识库工作区。 */
const openKnowledge = async () => {
  await page.getByRole('button', { name: '更多' }).first().hover();
  const menu = page.getByRole('menu').first();
  await menu.waitFor({ state: 'visible', timeout: 10000 });
  const kbItem = page.getByRole('menuitem', { name: '本地知识库', exact: true });
  await kbItem.waitFor({ state: 'visible', timeout: 10000 });
  await kbItem.evaluate((el) => el.click());
};
await openKnowledge();
const workspace = page.locator('.kbw');
await workspace.waitFor({ state: 'visible', timeout: 20000 });
check('知识库路由打开 Obsidian 式工作区', (await workspace.count()) === 1);
check('未选库时显示引导页', (await page.getByText('选择你的知识库文件夹').count()) === 1);
await page.screenshot({ path: 'release/kb6-empty.png' });
console.log('SHOT kb6-empty');

// ---- 2. 命令层选库 ----
const status = await call('knowledge_library_set_root', { path: vault });
check('选库成功（笔记就是磁盘上的 .md）', status.exists === true && status.notes === 2, JSON.stringify([status.notes, status.name]));
const files = await readFile(join(vault, '研报', '贵州茅台', '2025年报.md'), 'utf8');
check('用户库里的文件没被搬走', files.includes('# 贵州茅台 2025 年报'));

// ---- 3. 工作区三栏 ----
await page.reload();
await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
await openKnowledge();
await page.locator('.kbw__toolbar').waitFor({ state: 'visible', timeout: 20000 });
check('工具条显示库名', (await page.locator('.kbw__vault-name').innerText()).includes('我的研究库'));
const treeItems = await page.locator('.kbw__tree-note-title').allInnerTexts();
check('文件树列出两篇笔记', treeItems.length === 2, JSON.stringify(treeItems));
check('文件树显示中文标题', treeItems.some((t) => t.includes('贵州茅台')), JSON.stringify(treeItems));

await page.locator('.kbw__tree-note', { hasText: '贵州茅台' }).first().click();
await page.locator('.kbw__editor').waitFor({ state: 'visible', timeout: 10000 });
check('编辑器显示真实文件内容', (await page.locator('.kbw__editor').inputValue()).includes('# 贵州茅台 2025 年报'));
check('右栏显示大纲', (await page.locator('.kbw__headings li').count()) >= 3, String(await page.locator('.kbw__headings li').count()));
check('右栏显示属性（front matter）', (await page.locator('.kbw__props').innerText()).includes('600519.SH'));
await page.screenshot({ path: 'release/kb6-workspace.png' });
console.log('SHOT kb6-workspace');

// ---- 4. 双链与反链 ----
await page.locator('.kbw__tree-note', { hasText: '渠道纪要' }).first().click();
await page.waitForTimeout(600);
const backlinksText = await page.locator('.kbw__outline').innerText();
check('[[双链]] 生成反链', backlinksText.includes('反向链接 · 1'), backlinksText.slice(0, 160));
check('出链面板显示目标', backlinksText.includes('出链 · 1'));

// 预览里双链可点。
await page.getByRole('button', { name: '预览' }).click();
await page.waitForTimeout(500);
const wikiLink = page.locator('.kbw__preview .kb-wiki-link').first();
check('预览里 wikilink 渲染成链接', (await wikiLink.count()) === 1);
await page.screenshot({ path: 'release/kb6-preview.png' });
console.log('SHOT kb6-preview');
await wikiLink.click();
await page.waitForTimeout(800);
check('点击双链跳到目标笔记', (await page.locator('.kbw__docbar-path').innerText()).includes('2025年报'), await page.locator('.kbw__docbar-path').innerText());

// ---- 5. 外部改动 → 冲突提示 ----
// 先回到「渠道纪要」（上一步点双链跳到了别的笔记）。
await page.locator('.kbw__tree-note', { hasText: '渠道纪要' }).first().click();
await page.waitForTimeout(600);
await page.getByRole('button', { name: '编辑' }).click();
await page.waitForTimeout(300);
const target = join(vault, '渠道纪要.md');
await writeFile(target, `# 渠道纪要\n\n外部（Obsidian）改过了。\n`, 'utf8');
await page.locator('.kbw__editor').fill('# 渠道纪要\n\n我的编辑。\n');
await page.waitForTimeout(1500);
const conflictVisible = await page.locator('.kbw__conflict').count();
check('外部改动后给出冲突提示而不是静默覆盖', conflictVisible === 1, String(conflictVisible));
const onDisk = await readFile(target, 'utf8');
check('磁盘内容未被覆盖', onDisk.includes('外部（Obsidian）改过了'), onDisk.slice(0, 60));
await page.screenshot({ path: 'release/kb6-conflict.png' });
console.log('SHOT kb6-conflict');
// 载入磁盘版本。
await page.getByRole('button', { name: '载入磁盘版本' }).click();
await page.waitForTimeout(400);
check('可载入磁盘版本', (await page.locator('.kbw__editor').inputValue()).includes('外部（Obsidian）改过了'));

// ---- 6. 库内检索 ----
await page.getByRole('searchbox', { name: '搜索库内笔记' }).fill('渠道库存');
await page.waitForTimeout(900);
const hits = await page.locator('.kbw__search-hit-title').allInnerTexts();
check('库内检索命中', hits.length > 0, JSON.stringify(hits));
await page.screenshot({ path: 'release/kb6-search.png' });
console.log('SHOT kb6-search');
await page.getByRole('searchbox', { name: '搜索库内笔记' }).fill('');
await page.waitForTimeout(300);

// ---- 7. 旧隐藏库导入 ----
await call('knowledge_note_write', {
  id: 'view-legacy-1',
  title: '旧库笔记',
  kind: 'view',
  body: '旧知识空间的笔记。',
  source: { title: '旧研报', page: 3 },
});
const imported = await call('knowledge_library_import_legacy', {});
check('旧隐藏库可一键导入', imported.imported.length === 1, JSON.stringify(imported));
check('导入落在库内子目录', (await readFile(join(vault, 'OpenBuddy 导入', 'view-legacy-1.md'), 'utf8')).includes('旧知识空间'));

// ---- 7.5 抽屉（资料舱 + 访问控制）与目录选择器 ----
await page.getByRole('button', { name: '资料与权限' }).click();
await page.waitForTimeout(700);
check('抽屉打开后显示访问控制', (await page.locator('.kb-panel__access').count()) === 1);
check('抽屉显示资料舱', (await page.locator('.kvault').count()) === 1);
await page.screenshot({ path: 'release/kb6-drawer.png' });
console.log('SHOT kb6-drawer');
await page.getByRole('button', { name: '资料与权限' }).click();
await page.waitForTimeout(300);
await page.locator('.kbw__vault').click();
await page.waitForTimeout(400);
check('目录选择器显示库路径', (await page.locator('.kbw__picker-path').innerText()).includes('我的研究库'));
await page.screenshot({ path: 'release/kb6-picker.png' });
console.log('SHOT kb6-picker');
await page.locator('.kbw__vault').click();
await page.waitForTimeout(200);

// ---- 8. 访问控制：模型侧默认无权 ----
const mounts = await call('knowledge_mounts_list');
const libStatus = await call('knowledge_library_status');
const vaultMount = mounts.find((m) => m.path === libStatus.root);
check('库目录已挂载为 owner 可读写', vaultMount && vaultMount.owner.read && vaultMount.owner.write, JSON.stringify(vaultMount?.owner));
check('模型侧默认无权（需显式授权）', vaultMount && !vaultMount.tool.read, JSON.stringify(vaultMount?.tool));

// ---- 9. 模型工具：检索 / 读取 / 提案都指向用户库（真实 KnowledgeToolService） ----
const libRoot = (await call('knowledge_library_status')).root;
// 把渠道纪要恢复成原始内容（前面冲突用例改过它），再让模型工具改写一次。
await writeFile(join(vault, '渠道纪要.md'), `# 渠道纪要\n\n## 库存\n\n渠道库存降至 **1.5 个月**，批价企稳。见 [[研报/贵州茅台/2025年报]]。\n\n标签：#白酒 #渠道\n`, 'utf8');
const driverTs = join(temp, 'driver.ts');
const driverMjs = join(temp, 'driver.mjs');
const p = (rel) => JSON.stringify(resolve(repo, rel));
await writeFile(
  driverTs,
  `
import { KnowledgeAccess } from ${p('packages/services/src/knowledge/access.ts')};
import { KnowledgeLibrary } from ${p('packages/services/src/knowledge/library.ts')};
import { KnowledgeToolService } from ${p('packages/services/src/knowledge/tool.ts')};

const settings = { dir: process.env.KB_SETTINGS_DIR };
const sessionId = "kb6-shots";
const library = new KnowledgeLibrary(settings);
const root = library.root();
if (!root) { console.log(JSON.stringify({ error: "no_root" })); process.exit(1); }
// 用户显式给模型读写授权（KB-3 tool 平面），授权对象就是这个库目录。
const access = KnowledgeAccess.sharedFor(settings.dir);
access.mountFolder(root, "知识库");
access.grant("folder:" + root, "tool", { read: true, write: true });

const tool = new KnowledgeToolService(settings);
const search = await tool.execute({ action: "search", query: "渠道库存", limit: 5 }, { sessionId });
const read = await tool.execute({ action: "read", noteId: "渠道纪要" }, { sessionId });
const edit = await tool.execute(
  { action: "edit", noteId: "渠道纪要", find: "渠道库存降至", replace: "渠道库存已降至", expectedHash: library.read("渠道纪要")?.hash, source: { title: "渠道调研", page: 12 } },
  { sessionId },
);
console.log(JSON.stringify({
  root,
  search: search.content?.[0]?.text ?? "",
  read: read.content?.[0]?.text ?? "",
  edit: edit.content?.[0]?.text ?? "",
  editIsError: edit.isError === true,
}));
`,
);
const { build } = await import(pathToFileURL(resolve(repo, 'node_modules/esbuild/lib/main.js')).href);
await build({
  entryPoints: [driverTs],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: driverMjs,
  tsconfig: resolve(repo, 'tsconfig.json'),
  logLevel: 'warning',
});
const { stdout } = await execFileAsync(process.execPath, [driverMjs], {
  env: { ...process.env, KB_SETTINGS_DIR: join(profile, 'pi') },
});
const driver = JSON.parse(stdout.trim().split('\n').pop());
check('模型工具指向用户库（不是隐藏笔记库）', driver.root === libRoot, `${driver.root} vs ${libRoot}`);
check('模型检索命中用户库笔记', driver.search.includes('渠道纪要'), driver.search.slice(0, 120));
check('模型读取的是用户库笔记', driver.read.includes('渠道纪要'), driver.read.slice(0, 80));
check('模型改写只产待审提案', !driver.editIsError && driver.edit.includes('pending'), driver.edit.slice(0, 120));
const proposals = await call('knowledge_proposals_list', { status: 'pending' });
check('提案进入待审队列（尚未落盘）', proposals.length === 1, String(proposals.length));
const vaultAfterProposal = await readFile(join(vault, '渠道纪要.md'), 'utf8');
check('批准前用户库文件未被动', !vaultAfterProposal.includes('已降至'), vaultAfterProposal.slice(0, 60));

// ---- 9.5 授权撤销后拒绝（KB-7）----
const libNow = await call('knowledge_library_status');
await call('knowledge_mount_revoke', { id: libNow.mounted });
check('撤销库挂载后库读取被拒', await rejects('knowledge_library_read', { path: '渠道纪要' }, /knowledge_access_denied/));
check('撤销库挂载后库写入被拒', await rejects('knowledge_library_write', { path: '渠道纪要', content: '# x' }, /knowledge_access_denied/));
check('撤销库挂载后提案批准被拒', await rejects('knowledge_proposal_approve', { id: proposals[0].id }, /knowledge_access_denied/));
const afterRevoke = await readFile(join(vault, '渠道纪要.md'), 'utf8');
check('撤销后用户库文件未变', !afterRevoke.includes('已降至'), afterRevoke.slice(0, 60));
// 重新选择同一个库 = 重新授权。
await call('knowledge_library_set_root', { path: vault });
const approvedAfterRevoke = await call('knowledge_proposal_approve', { id: proposals[0].id });
check('恢复授权后提案可批准', approvedAfterRevoke.status === 'approved', approvedAfterRevoke.status);
const afterApprove = await readFile(join(vault, '渠道纪要.md'), 'utf8');
check('批准后用户库文件更新', afterApprove.includes('已降至'), afterApprove.slice(0, 80));

// ---- 10. 深色主题下的工作区 ----
await page.evaluate(() => localStorage.setItem('openbuddy.theme', 'dark'));
await page.reload();
await page.locator('.wb-composer__input').waitFor({ state: 'visible', timeout: 30000 });
await openKnowledge();
await page.locator('.kbw__toolbar').waitFor({ state: 'visible', timeout: 20000 });
await page.locator('.kbw__tree-note', { hasText: '贵州茅台' }).first().click();
await page.locator('.kbw__editor').waitFor({ state: 'visible', timeout: 10000 });
check('深色主题下工作区可用', (await page.locator('html[data-theme="dark"]').count()) === 1);
await page.screenshot({ path: 'release/kb6-dark.png' });
console.log('SHOT kb6-dark');
await page.evaluate(() => localStorage.setItem('openbuddy.theme', 'light'));

await app.close();
console.log('KB6_SHOTS_DONE', await realpath('release'));
console.log('KB6_FAILURES', fail.length, fail.join(' | '));
if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
process.exit(fail.length ? 1 : 0);
