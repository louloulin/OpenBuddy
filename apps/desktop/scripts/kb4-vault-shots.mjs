import { _electron as electron } from 'playwright-core';
import { mkdtemp, mkdir, writeFile, readFile, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

/**
 * 资料舱与编译提案（KB-4）实机验收 + 截图。
 *
 *   node apps/desktop/scripts/kb4-vault-shots.mjs
 *
 * 真机 Electron + 隔离 profile，验证：
 *  1) 原始资料进资料舱并版本化（内容不变不产新版本，文件刷新产 v2 并可 diff）；
 *  2) 原始资料与笔记物理隔离（批准前 notes/ 为空）；
 *  3) 缺来源页码的提案被拒；提案预览能看到将写入的笔记；
 *  4) 批准后才写 `.md`，落盘笔记带来源页码，无来源结论比例保持 0；
 *  5) 同名笔记默认拒绝覆盖，显式覆盖才写入；拒绝提案不写笔记；
 *  6) UI 资料舱真实展示资料、版本与待审提案（截图）。
 */
const require = createRequire(import.meta.url);
const main = resolve(process.env.OPENBUDDY_MAIN ?? 'dist-electron/main.js');
const builtinSkills = resolve('packages/services/builtin-skills');
const temp = await mkdtemp(join(tmpdir(), 'kb4-'));
const profile = join(temp, 'profile');
const harness = join(temp, 'bootstrap');
await mkdir(profile);
await mkdir(join(harness, 'packages/services'), { recursive: true });
await symlink(builtinSkills, join(harness, 'packages/services/builtin-skills'));
await mkdir('release', { recursive: true });

await writeFile(join(harness, 'package.json'), JSON.stringify({ name: 'openbuddy-kb4-shots', main: 'bootstrap.cjs' }));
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

// ---- 1. 资料舱：导入 / 去重 / 版本 ----
const textImport = await call('knowledge_vault_import', {
  title: '渠道调研纪要',
  content: '渠道库存降至 1.5 个月，批价企稳。\n动销同比转正。',
});
check('导入文本资料 v1', textImport.created === true && textImport.version === 1, JSON.stringify(textImport));
const dup = await call('knowledge_vault_import', {
  title: '渠道调研纪要',
  content: '渠道库存降至 1.5 个月，批价企稳。\n动销同比转正。',
});
check('内容未变不制造空版本', dup.created === false && dup.version === 1, JSON.stringify(dup));

const file = join(temp, 'report.md');
await writeFile(file, '# 白酒月报\n\n渠道库存 2.0 个月。\n批价承压。', 'utf8');
const fileImport = await call('knowledge_vault_import', { path: file });
check('导入文件资料', fileImport.source.origin.kind === 'file' && fileImport.version === 1, JSON.stringify(fileImport.source.origin));
await writeFile(file, '# 白酒月报\n\n渠道库存 1.5 个月。\n批价企稳。', 'utf8');
const refreshed = await call('knowledge_vault_refresh', { id: fileImport.source.id });
check('文件刷新产生 v2', refreshed.created === true && refreshed.version === 2, JSON.stringify(refreshed));
const diff = await call('knowledge_vault_diff', { id: fileImport.source.id });
check('版本 diff 能看到前后行', diff.diff.includes('-渠道库存 2.0 个月。') && diff.diff.includes('+渠道库存 1.5 个月。'), diff.diff.slice(0, 120));

const vaultRaw = await readFile(join(profile, 'pi', 'knowledge', 'vault', fileImport.source.id, 'v2.txt'), 'utf8');
check('原始资料按版本落盘', vaultRaw.includes('渠道库存 1.5 个月'), vaultRaw.slice(0, 40));
check('批准前没有任何笔记', (await call('knowledge_notes_list', {})).length === 0);

// ---- 2. 提案：缺来源被拒 / 批准前不写 ----
const unsourced = await rejects(
  'knowledge_proposal_create',
  { draft: { id: 'view-bad', title: '无源结论', kind: 'view', body: '看多。', source: { title: '某研报' }, tags: [], entities: [], links: [] } },
  /knowledge_proposal_missing_source/,
);
check('缺来源页码的提案被拒', unsourced);

const draft = {
  id: 'view-600519',
  title: '贵州茅台：渠道库存回落',
  kind: 'view',
  body: '## 渠道\n\n渠道库存降至 1.5 个月，批价企稳。',
  ticker: '600519.SH',
  stance: 'bullish',
  asOf: '2026-12-01',
  tags: ['白酒'],
  entities: [{ kind: 'instrument', id: '600519.SH' }],
  links: [],
  source: { title: '渠道调研纪要', page: 12 },
};
const proposal = await call('knowledge_proposal_create', {
  draft,
  sourceId: textImport.source.id,
  sourceVersion: textImport.source.latestVersion,
});
check('创建待审提案', proposal.status === 'pending', proposal.status);
check('批准前笔记仍为空', (await call('knowledge_notes_list', {})).length === 0);
const preview = await call('knowledge_proposal_preview', { id: proposal.id });
check('预览显示目标笔记与是否覆盖', preview.noteId === 'view-600519' && preview.exists === false, `${preview.noteId}/${preview.exists}`);
check('预览内容带来源页码', preview.content.includes('"page":12'), preview.content.split('\n').slice(0, 4).join(' | '));
check('预览带来源片段', String(preview.sourceExcerpt).includes('渠道库存'), String(preview.sourceExcerpt).slice(0, 40));

const approved = await call('knowledge_proposal_approve', { id: proposal.id });
check('批准后提案为 approved', approved.status === 'approved' && approved.noteId === 'view-600519', JSON.stringify(approved.status));
const notes = await call('knowledge_notes_list');
check('批准后笔记真实落盘且带页码', notes.length === 1 && notes[0].source?.page === 12, JSON.stringify(notes.map((n) => [n.id, n.source?.page])));
const noteRaw = await readFile(join(profile, 'pi', 'knowledge', 'notes', 'view-600519.md'), 'utf8');
check('笔记文件 front matter 含来源', noteRaw.includes('"page":12') && noteRaw.includes('渠道库存降至'), noteRaw.slice(0, 120));
const hit = await call('knowledge_search', { query: '渠道库存' });
check('批准后的笔记可被检索', hit.hits.length === 1 && hit.hits[0].noteId === 'view-600519', String(hit.hits.length));

// ---- 3. 覆盖保护 / 拒绝 ----
const proposal2 = await call('knowledge_proposal_create', { draft: { ...draft, body: '## 渠道\n\n库存继续回落。' } });
check('同名笔记存在时默认拒绝覆盖', await rejects('knowledge_proposal_approve', { id: proposal2.id }, /knowledge_proposal_note_exists/));
const overwritten = await call('knowledge_proposal_approve', { id: proposal2.id, overwrite: true });
check('显式 overwrite 才写入', overwritten.status === 'approved');
check('覆盖后笔记是提案新内容', String((await call('knowledge_note_read', { id: 'view-600519' })).body).includes('库存继续回落'));

const proposal3 = await call('knowledge_proposal_create', { draft: { ...draft, id: 'view-reject', title: '待拒绝观点' } });
const rejected = await call('knowledge_proposal_reject', { id: proposal3.id, note: '证据不足' });
check('拒绝提案只改状态', rejected.status === 'rejected' && rejected.decisionNote === '证据不足');
check('拒绝后没有新增笔记', !(await call('knowledge_notes_list')).some((n) => n.id === 'view-reject'));

// ---- 4. 统计与质量指标 ----
const stats = await call('knowledge_vault_stats');
check('资料舱统计正确', stats.sources === 2 && stats.versions === 3, JSON.stringify([stats.sources, stats.versions]));
check('提案计数正确', stats.pendingProposals === 0 && stats.approvedProposals === 2 && stats.rejectedProposals === 1, JSON.stringify(stats));
check('无来源结论比例为 0', stats.unsourcedRatio === 0, String(stats.unsourcedRatio));

// ---- 5. UI：资料舱展示资料与待审提案 ----
// 留一条待审提案给 UI 展示。
const uiProposal = await call('knowledge_proposal_create', {
  draft: { ...draft, id: 'view-ui', title: '界面上的待审提案（渠道）' },
});
await page.getByRole('button', { name: '更多' }).first().hover();
const menu = page.getByRole('menu').first();
await menu.waitFor({ state: 'visible', timeout: 10000 });
const kbItem = page.getByRole('menuitem', { name: '本地知识库', exact: true });
await kbItem.waitFor({ state: 'visible', timeout: 10000 });
await kbItem.evaluate((el) => el.click());
const panel = page.locator('.kb-panel');
await panel.waitFor({ state: 'visible', timeout: 20000 });
const vault = panel.getByRole('region', { name: '资料舱' });
await vault.waitFor({ state: 'visible', timeout: 10000 });

check('面板显示资料舱', (await vault.count()) === 1);
const titles = await vault.locator('.kvault__row-title').allInnerTexts();
check('面板列出两份资料', titles.includes('渠道调研纪要') && titles.includes('report.md'), JSON.stringify(titles));
check('面板展示待审提案', titles.some((t) => t.includes('界面上的待审提案')), JSON.stringify(titles));
check(
  '面板显示质量指标',
  (await vault.locator('.kvault__stats').innerText()).includes('无来源结论 0%'),
  await vault.locator('.kvault__stats').innerText(),
);

// 预览 + 批准走真实 UI。
await vault.getByRole('button', { name: '预览提案 界面上的待审提案（渠道）' }).click();
await page.waitForTimeout(600);
const previewText = await vault.locator('.kvault__preview').innerText();
check('UI 预览展示将写入的笔记', previewText.includes('将写入 notes/view-ui.md') && previewText.includes('"page":12'), previewText.slice(0, 80));
await panel.screenshot({ path: 'release/kb4-vault-proposals.png' });
console.log('SHOT kb4-vault-proposals');

await vault.getByRole('button', { name: '批准提案 界面上的待审提案（渠道）' }).click();
await page.waitForTimeout(1000);
const afterUi = await call('knowledge_notes_list');
check('UI 批准后笔记落盘', afterUi.some((n) => n.id === 'view-ui'), JSON.stringify(afterUi.map((n) => n.id)));
const pendingAfterUi = await call('knowledge_proposals_list', { status: 'pending' });
check('UI 批准后提案离开待审队列', pendingAfterUi.length === 0, String(pendingAfterUi.length));

await app.close();
console.log('KB4_SHOTS_DONE', await realpath('release'));
console.log('KB4_FAILURES', fail.length, fail.join(' | '));
if (pageErrors.length) console.log('PAGEERRORS', pageErrors.length);
process.exit(fail.length ? 1 : 0);
