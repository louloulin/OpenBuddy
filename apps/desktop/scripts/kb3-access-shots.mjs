import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile, readFile, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

/**
 * 知识访问控制（KB-3）实机验收 + 截图。
 *
 *   node apps/desktop/scripts/kb3-access-shots.mjs
 *
 * 真机 Electron + 隔离 profile，验证：
 *  1) 内置笔记空间自动挂载，owner 可读写、tool 平面默认拒绝（默认拒绝）；
 *  2) 显式把 tool 平面提升为只读后，读放行、写仍拒（读写分级），授予写后读自动包含；
 *  3) 文件夹知识源按源授权：撤销一个源立即拒绝检索，管理列表仍可见，重新添加恢复；
 *  4) 授权落盘到 knowledge-access.json，撤销记录不会被启动恢复逻辑复活；
 *  5) 无痕会话对任何知识零访问，且关闭无痕的管理命令本身不被内容闸门拦截；
 *  6) UI 面板真实展示挂载项与双平面开关（截图）。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'kb3-'));
const profile = join(temp, 'profile');
const harness = join(temp, 'bootstrap');
await mkdir(profile);
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });

await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-kb3-shots', main: 'bootstrap.cjs' }));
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

// ---- 1. 内置空间自动挂载；owner 可读写，tool 默认拒绝 ----
const mounts = await call('knowledge_mounts_list');
const space = mounts.find((m) => m.id === 'space');
check('内置笔记空间自动挂载', !!space, JSON.stringify(mounts.map((m) => m.id)));
check('owner 平面可读可写', space?.owner.read === true && space?.owner.write === true, JSON.stringify(space?.owner));
check('tool 平面默认无权', space?.tool.read === false && space?.tool.write === false, JSON.stringify(space?.tool));

const status0 = await call('knowledge_access_status');
const s0 = status0.mounts.find((m) => m.id === 'space');
check('诊断：owner 读放行', s0?.owner.read.allowed === true, s0?.owner.read.reason);
check('诊断：tool 读拒绝', s0?.tool.read.allowed === false && s0?.tool.read.reason === 'knowledge_read_not_granted', s0?.tool.read.reason);

// 默认拒绝的落点：tool 平面没授权时，模型侧调用应被拒（服务层同一条判定）。
// owner（UI / 命令层）先写一条真实笔记，确认内容命令在默认授权下可用。
await call('knowledge_note_write', {
  id: 'view-600519',
  title: '贵州茅台：渠道库存回落',
  kind: 'view',
  body: '## 渠道\n渠道库存降至 1.5 个月。',
  ticker: '600519.SH',
  stance: 'bullish',
  source: { title: '渠道调研', page: 12 },
});
const ownerHits = await call('knowledge_search', { query: '渠道库存' });
check('owner 平面可写可搜', ownerHits.hits.length === 1, String(ownerHits.hits.length));

// ---- 2. 读写分级：只读 → 读放行写拒绝；授予写 → 读自动包含 ----
await call('knowledge_mount_grant', { id: 'space', plane: 'tool', read: true });
const statusRead = await call('knowledge_access_status');
const sRead = statusRead.mounts.find((m) => m.id === 'space');
check('tool 只读：读放行', sRead?.tool.read.allowed === true, sRead?.tool.read.reason);
check('tool 只读：写仍拒绝', sRead?.tool.write.allowed === false && sRead?.tool.write.reason === 'knowledge_write_not_granted', sRead?.tool.write.reason);

const grantedWrite = await call('knowledge_mount_grant', { id: 'space', plane: 'tool', write: true });
check('授予写蕴含读', grantedWrite.tool.write === true && grantedWrite.tool.read === true, JSON.stringify(grantedWrite.tool));

// 收回 tool 写，留下只读用于截图。
await call('knowledge_mount_grant', { id: 'space', plane: 'tool', write: false });

// ---- 3. 文件夹知识源按源授权 / 撤销 ----
const folder = join(temp, 'kb-notes');
await mkdir(folder, { recursive: true });
await writeFile(join(folder, '茅台渠道.md'), '# 渠道跟踪\n\n经销商渠道库存降至 1.8 个月。', 'utf8');
const canonical = await realpath(folder);
const source = await call('knowledge_sources_add', { path: folder });
check('添加文件夹知识源', source.id === canonical, source.id);

const fileHits = await call('knowledge_sources_search', { query: '渠道库存' });
check('文件夹知识源可检索', fileHits.length >= 1, String(fileHits.length));

const revoked = await call('knowledge_mount_revoke', { id: `folder:${canonical}` });
check('撤销文件夹挂载', revoked === true, String(revoked));
check(
  '撤销后检索被拒（非静默空结果）',
  await rejects('knowledge_sources_search', { query: '渠道库存' }, /knowledge_access_denied/),
);
const visibleAfterRevoke = await call('knowledge_sources_list');
check('撤销后管理列表仍可见（可重新授权）', visibleAfterRevoke.some((s) => s.id === canonical), JSON.stringify(visibleAfterRevoke.map((s) => s.id)));

// 重启恢复逻辑不能复活撤销：直接再列一次（内部会走 restoreSources）。
const visibleAgain = await call('knowledge_sources_list');
const revokedMounts = await call('knowledge_mounts_list');
check(
  '撤销记录持久化：恢复逻辑不复活',
  visibleAgain.some((s) => s.id === canonical) && !revokedMounts.some((m) => m.id === `folder:${canonical}`),
  JSON.stringify(revokedMounts.map((m) => m.id)),
);

// 显式重新添加 = 恢复授权。
await call('knowledge_sources_add', { path: folder });
const restoreHits = await call('knowledge_sources_search', { query: '渠道库存' });
check('重新添加后恢复检索', restoreHits.length >= 1, String(restoreHits.length));

// ---- 4. 授权落盘 ----
const accessRaw = JSON.parse(await readFile(join(profile, 'pi', 'knowledge-access.json'), 'utf8'));
const spaceOnDisk = accessRaw.mounts.find((m) => m.id === 'space');
check('授权落盘：tool 只读已持久化', spaceOnDisk?.tool.read === true && spaceOnDisk?.tool.write === false, JSON.stringify(spaceOnDisk?.tool));
check('授权落盘：撤销记录已清除', !(accessRaw.revokedFolders ?? []).includes(`folder:${canonical}`), JSON.stringify(accessRaw.revokedFolders ?? []));

// ---- 5. 无痕会话零访问，且能关掉 ----
await call('knowledge_session_privacy', { sessionId: 'kb3-session', incognito: true });
check(
  '无痕会话：读知识被拒',
  await rejects('knowledge_notes_list', { sessionId: 'kb3-session' }, /incognito_session_has_no_knowledge_access/),
);
const incognitoStatus = await call('knowledge_access_status', { sessionId: 'kb3-session' });
check('诊断显示无痕', incognitoStatus.incognito === true, String(incognitoStatus.incognito));
check('无痕下所有平面均拒绝', incognitoStatus.mounts.every((m) => m.owner.read.allowed === false && m.tool.read.allowed === false), JSON.stringify(incognitoStatus.mounts.map((m) => [m.id, m.owner.read.allowed, m.tool.read.allowed])));
// 关键：无痕会话仍能关闭无痕（管理命令不受内容闸门限制）。
await call('knowledge_session_privacy', { sessionId: 'kb3-session', incognito: false });
const afterOff = await call('knowledge_notes_list', { sessionId: 'kb3-session' });
check('关闭无痕后恢复访问', afterOff.length === 1, String(afterOff.length));

// ---- 6. UI 面板：挂载项 + 双平面开关 ----
await page.getByRole('button', { name: '更多' }).first().hover();
const menu = page.getByRole('menu').first();
await menu.waitFor({ state: 'visible', timeout: 10000 });
const kbItem = page.getByRole('menuitem', { name: '本地知识库', exact: true });
await kbItem.waitFor({ state: 'visible', timeout: 10000 });
await kbItem.evaluate((el) => el.click());
const panel = page.locator('.kb-panel');
await panel.waitFor({ state: 'visible', timeout: 20000 });
const access = panel.getByRole('region', { name: '知识访问控制' });
await access.waitFor({ state: 'visible', timeout: 10000 });

const labels = await access.locator('.kb-panel__access-label').allInnerTexts();
check('面板显示两个挂载项', labels.includes('知识空间') && labels.length >= 2, JSON.stringify(labels));
const modelRead = access.getByRole('button', { name: '模型读取 知识空间' });
check('面板显示模型只读已开启', (await modelRead.getAttribute('aria-pressed')) === 'true', await modelRead.getAttribute('aria-pressed'));
check('内置空间无撤销按钮', (await access.getByRole('button', { name: '撤销挂载 知识空间' }).count()) === 0);

// 点一下模型写（写蕴含读），确认 UI 真实走到命令层。
const modelWrite = access.getByRole('button', { name: '模型写入 知识空间' });
await modelWrite.click();
await page.waitForTimeout(800);
const statusAfterUi = await call('knowledge_access_status');
const spaceAfterUi = statusAfterUi.mounts.find((m) => m.id === 'space');
check('UI 点击真实授予模型写', spaceAfterUi?.tool.write.allowed === true && spaceAfterUi?.tool.read.allowed === true, JSON.stringify(spaceAfterUi?.tool));

await panel.screenshot({ path: 'release/kb3-access-control.png' });
console.log('SHOT kb3-access-control');

// 无痕开关在无活动会话时禁用（诚实状态，不放假入口）。
const privacy = access.getByRole('checkbox', { name: '本会话无痕（知识零访问）' });
check('无活动会话时无痕开关禁用', await privacy.isDisabled());

await app.close();
console.log('KB3_SHOTS_DONE', await realpath('release'));
console.log('KB3_FAILURES', fail.length, fail.join(' | '));
if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
process.exit(fail.length ? 1 : 0);
